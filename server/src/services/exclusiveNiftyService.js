import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { calculateGannSquareOf9 } from './gannSq9Service.js';
import { fetchHistoricalCandles } from './growwClient.js';
import { createNonDropTick, getIstClock, isNseMarketOpen } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import { getOptionChainForInstrument } from './optionChainService.js';
import {
  DEFAULT_EXCLUSIVE_AUDIT_FILE,
  DEFAULT_EXCLUSIVE_OOS_FILE,
  advanceExclusiveViewCursor,
  clearOosDatabase,
  deleteExclusiveAuditLog,
  evaluateOosCalibration,
  readExclusiveAuditStore,
  recordOosMarketObservation,
} from './exclusiveOosService.js';
import {
  DEFAULT_TIPS_REPORT_FILE,
  readTrackerStore,
  recordAndFollowExclusiveTips,
} from './tipsTrackerService.js';
import {
  dedupeAndSortCandles,
  fetchGrowwFnoLiveQuote,
  fetchIndiaVix,
  fetchPublicMarketChart,
  fetchTradingViewTickers,
  searchGrowwNearFuture,
} from './publicMarketFeed.js';
import {
  calcAdxSeries,
  calcAtrSeries,
  calcCprFromCandles,
  calcEmaSeries,
  calcIntradayVwap,
  calcRsi,
  calcSupertrend,
  evaluateNifty10Indicators,
} from './technicalIndicators.js';

export const DEFAULT_EXCLUSIVE_NIFTY_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'exclusive-nifty.json'
);

export const EXCLUSIVE_OPTION_MIN_PREMIUM = 70;
export const EXCLUSIVE_OPTION_MAX_PREMIUM = 120;
export const DEFAULT_1H_GANN_TOLERANCE_PCT = 0.002;
export const DEFAULT_BAND_MODE = 'ATR';
export const MIN_OI_WALL_CLEARANCE_PTS = 40;
export const MIN_1H_WICK_REJECTION_PCT = 15;
export const MIN_OPTION_OI = 10_000;
export const MIN_OPTION_VOLUME = 500;
export const MAX_CONCURRENT_PRO_TIPS = 1;
export const DAILY_LOSS_CAP_R = -2.0;
export const REGULATORY_DISCLOSURE_TEXT =
  'Quantitative research & educational desk — not SEBI-registered personalized investment advice. Verify execution & suitability independently.';
const EXCLUSIVE_CACHE_TTL_MS = 15_000;
const NEAR_FUTURE_TTL_MS = 15 * 60_000;

export function evaluateSessionWindowFilter({ nowIso = new Date().toISOString(), expiry = '' } = {}) {
  const dateObj = new Date(nowIso);
  const clock = getIstClock(Number.isNaN(dateObj.getTime()) ? new Date() : dateObj);
  const mins = clock.hour * 60 + clock.minute;
  const expiryIso = /^\d{4}-\d{2}-\d{2}$/.test(String(expiry || '').trim())
    ? String(expiry).trim()
    : '';
  const isExpiryDay = Boolean(expiryIso && expiryIso === clock.dateKey);

  if (!clock.isWeekday || mins < 9 * 60 + 15 || mins > 15 * 60 + 30) {
    return {
      status: 'MARKET_CLOSED',
      label: 'Post-Market / Weekend Audit Window',
      primeEntryAllowed: true,
      blocksEntry: false,
      penaltyPts: 0,
      isExpiryDay,
      timeIst: `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} IST`,
    };
  }
  if (mins < 9 * 60 + 30) {
    return {
      status: 'OPEN_STABILIZING',
      label: '09:15–09:29 Opening Stabilization (Wait Until 09:30 IST)',
      primeEntryAllowed: false,
      blocksEntry: true,
      penaltyPts: 25,
      isExpiryDay,
      timeIst: `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} IST`,
    };
  }
  if (isExpiryDay && mins >= 14 * 60 + 15) {
    return {
      status: 'EXPIRY_THETA_TRAP',
      label: 'Expiry Day After 14:15 IST (Gamma/Theta Trap Blocked)',
      primeEntryAllowed: false,
      blocksEntry: true,
      penaltyPts: 30,
      isExpiryDay,
      timeIst: `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} IST`,
    };
  }
  if (mins >= 12 * 60 && mins < 13 * 60 + 25) {
    return {
      status: 'MIDDAY_CHOP',
      label: '12:00–13:25 IST Midday Theta Chop (Requires Dual-Lock)',
      primeEntryAllowed: false,
      blocksEntry: false,
      penaltyPts: 12,
      isExpiryDay,
      timeIst: `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} IST`,
    };
  }
  return {
    status: 'PRIME_WINDOW',
    label: mins < 12 * 60 ? 'Morning Momentum Window (09:30–11:59 IST)' : 'Afternoon Trend Window (13:25–15:15 IST)',
    primeEntryAllowed: true,
    blocksEntry: false,
    penaltyPts: 0,
    isExpiryDay,
    timeIst: `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} IST`,
  };
}

const IST_CLOCK_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const IST_SHORT_LABEL_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const IST_TIME_ONLY_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

function formatIstTimestampLabel(isoOrMs) {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '—';
  return `${IST_SHORT_LABEL_FMT.format(d)} IST`;
}

function formatHourlyBatchLabel(candleTsSec) {
  const ts = Number(candleTsSec);
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const ist = getIstPartsFromSec(ts);
  const minOfDay = ist.hour * 60 + ist.minute;
  const durationMin = minOfDay >= 15 * 60 + 15 && minOfDay < 15 * 60 + 30 ? 15 : 60;
  const startLabel = IST_TIME_ONLY_FMT.format(new Date(ts * 1000));
  const endLabel = IST_TIME_ONLY_FMT.format(new Date((ts + durationMin * 60) * 1000));
  return `${startLabel} – ${endLabel} IST`;
}

let lastExclusiveCache = { key: '', timestamp: 0, payload: null };
let cachedNiftyNearFuture = { expiresAt: 0, contract: null };
const inFlightScans = new Map();

function round2(val) {
  return Number.isFinite(Number(val)) ? Number(Number(val).toFixed(2)) : 0;
}

function round4(val) {
  return Number.isFinite(Number(val)) ? Number(Number(val).toFixed(4)) : 0;
}

function getIstPartsFromSec(tsSec) {
  const d = new Date(Number(tsSec) * 1000);
  if (Number.isNaN(d.getTime())) {
    return { dateKey: '', hour: 0, minute: 0, label: '—' };
  }
  const parts = IST_CLOCK_FMT.formatToParts(d);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    hour: Number(map.hour ?? 0),
    minute: Number(map.minute ?? 0),
    label: `${IST_SHORT_LABEL_FMT.format(d)} IST`,
  };
}

/**
 * Normalizes OHLCV rows and collapses any off-slot intraday ticks inside an NSE 1-hour window
 * (`09:15`, `10:15`, `11:15`, `12:15`, `13:15`, `14:15`, `15:15` IST) into canonical 1H bars.
 */
export function normalizeHourlyCandles(rawCandles = []) {
  const byBucket = new Map();

  for (const row of rawCandles || []) {
    if (!Array.isArray(row) || row.length < 5) continue;
    let ts = Number(row[0]);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    if (ts > 1e12) ts = Math.floor(ts / 1000);

    const o = Number(row[1]);
    const h = Number(row[2]);
    const l = Number(row[3]);
    const c = Number(row[4]);
    const v = Number(row[5] ?? 0);
    if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) {
      continue;
    }

    const ist = getIstPartsFromSec(ts);
    const minuteOfDay = ist.hour * 60 + ist.minute;
    let bucketTs = ts;

    // Align any intra-hour tick into NSE's standard HH:15 hourly candle boundary
    if (minuteOfDay >= 9 * 60 + 15 && minuteOfDay <= 15 * 60 + 30) {
      const offsetFromOpenMin = minuteOfDay - (9 * 60 + 15);
      const slotIdx = Math.min(6, Math.floor(offsetFromOpenMin / 60));
      const slotStartMin = 9 * 60 + 15 + slotIdx * 60;
      const diffSec = (minuteOfDay - slotStartMin) * 60 + (ts % 60);
      bucketTs = ts - diffSec;
    }

    const existing = byBucket.get(bucketTs);
    if (!existing) {
      byBucket.set(bucketTs, [bucketTs, round2(o), round2(h), round2(l), round2(c), v]);
    } else {
      byBucket.set(bucketTs, [
        bucketTs,
        existing[1],
        round2(Math.max(existing[2], h)),
        round2(Math.min(existing[3], l)),
        round2(c),
        Math.max(existing[5], v),
      ]);
    }
  }

  return Array.from(byBucket.values()).sort((a, b) => a[0] - b[0]);
}

/**
 * Extracts Groww / Yahoo compatible Resistance (`R0..R4`) & Support (`S0..S4`) Gann recommendation levels
 * for a given previous 1-hour candle Close price.
 */
export function buildGannRecLevels(prevClose) {
  const gann = calculateGannSquareOf9(prevClose, { includeGrid: false });
  return {
    gann,
    resLevels: [
      { id: 'R0', name: 'Rec Buy Above (R0)', price: gann.buyEntry },
      { id: 'R1', name: 'Rec Buy T1 (R1)', price: gann.buyTargets[0] },
      { id: 'R2', name: 'Rec Buy T2 (R2)', price: gann.buyTargets[1] },
      { id: 'R3', name: 'Rec Buy T3 (R3)', price: gann.buyTargets[2] },
      { id: 'R4', name: 'Rec Buy T4 (R4)', price: gann.buyTargets[3] },
    ],
    supLevels: [
      { id: 'S0', name: 'Rec Sell Below (S0)', price: gann.sellEntry },
      { id: 'S1', name: 'Rec Sell T1 (S1)', price: gann.sellTargets[0] },
      { id: 'S2', name: 'Rec Sell T2 (S2)', price: gann.sellTargets[1] },
      { id: 'S3', name: 'Rec Sell T3 (S3)', price: gann.sellTargets[2] },
      { id: 'S4', name: 'Rec Sell T4 (S4)', price: gann.sellTargets[3] },
    ],
  };
}

export function findBestLevelForExtreme(extremePrice, levels = [], { allowedIds = null } = {}) {
  let best = null;
  for (const lvl of levels) {
    if (allowedIds && !allowedIds.has(lvl.id)) continue;
    if (!(lvl.price > 0) || !(extremePrice > 0)) continue;
    const diff = Math.abs(extremePrice - lvl.price);
    const errPct = (diff / lvl.price) * 100;
    if (!best || diff < best.diff) {
      best = {
        ...lvl,
        extremePrice: round2(extremePrice),
        diff: round2(diff),
        errPct: round4(errPct),
      };
    }
  }
  return best;
}

/**
 * Scans consecutive 1-hour candles for an instrument (`NIFTY` Spot or `NIFTY FUT`):
 * - Supports ATR-scaled tolerance bands (`bandMode = 'ATR'`) or strict % tolerance (`bandMode = 'PCT'`)
 * - Separates completed closed-hour bars (`isCandleClosed`) from currently forming intra-hour bars
 * - Anchors Gann invalidation strictly on the matched extreme + volatility buffer
 */
export function scanHourlyGannTransitions({
  instrument = 'NIFTY',
  displayName = 'NIFTY 50 Index',
  contractSymbol = 'NIFTY',
  candles = [],
  liveLtp = 0,
  tolerancePct = DEFAULT_1H_GANN_TOLERANCE_PCT,
  bandMode = 'PCT',
  atr1hOverride = null,
  isTrendRegime = false,
  maxLookbackPairs = 40,
  nowIso = new Date().toISOString(),
} = {}) {
  const normalized = normalizeHourlyCandles(candles);
  if (normalized.length < 2) {
    return {
      instrument,
      displayName,
      contractSymbol,
      candleCount: normalized.length,
      atr14_1h: null,
      bandMode,
      activeBandPts: null,
      latestSetup: null,
      transitions: [],
      notedHits: [],
    };
  }

  const nowMs = Date.parse(nowIso);
  const nowSec = Number.isFinite(nowMs) ? Math.floor(nowMs / 1000) : Math.floor(Date.now() / 1000);
  const atrSeries = calcAtrSeries(
    normalized.map((c) => [c[0], c[1], c[2], c[3], c[4]]),
    Math.min(14, Math.max(3, normalized.length - 2))
  );
  const rawAtr = normalized.length >= 4 && atrSeries.length ? Number(atrSeries[atrSeries.length - 1]) : null;
  const computedAtr1h = atr1hOverride ?? (rawAtr > 0 ? round2(rawAtr) : null);
  const useAtrBand = String(bandMode || '').toUpperCase() === 'ATR';
  const atrBandPts = computedAtr1h != null ? round2(Math.max(8, 0.25 * computedAtr1h)) : 12;
  const primaryLevelIds = new Set(['R0', 'R1', 'R2', 'S0', 'S1', 'S2']);

  const startIdx = Math.max(1, normalized.length - maxLookbackPairs);
  const transitions = [];
  const notedHits = [];

  for (let i = startIdx; i < normalized.length; i += 1) {
    const prev = normalized[i - 1];
    const next = normalized[i];
    const prevIst = getIstPartsFromSec(prev[0]);
    const nextIst = getIstPartsFromSec(next[0]);
    const nextMinOfDay = nextIst.hour * 60 + nextIst.minute;
    const slotDurationSec = nextMinOfDay >= 15 * 60 + 15 && nextMinOfDay < 15 * 60 + 30 ? 900 : 3600;
    const candleEndTs = next[0] + slotDurationSec;
    const isCandleClosed = candleEndTs <= nowSec;

    const prevClose = round2(prev[4]);
    const nextOpen = round2(next[1]);
    const nextHigh = round2(next[2]);
    const nextLow = round2(next[3]);
    const nextClose = round2(next[4]);
    const candleRange = Math.max(0.01, nextHigh - nextLow);
    const upperWickPts = round2(Math.max(0, nextHigh - Math.max(nextOpen, nextClose)));
    const lowerWickPts = round2(Math.max(0, Math.min(nextOpen, nextClose) - nextLow));
    const upperWickPct = round2((upperWickPts / candleRange) * 100);
    const lowerWickPct = round2((lowerWickPts / candleRange) * 100);

    const { gann, resLevels, supLevels } = buildGannRecLevels(prevClose);
    const filterOpts = useAtrBand ? { allowedIds: primaryLevelIds } : {};
    const bestHighMatch = findBestLevelForExtreme(nextHigh, resLevels, filterOpts);
    const bestLowMatch = findBestLevelForExtreme(nextLow, supLevels, filterOpts);

    // Check subsequent price action after `nextCandle` to determine HOLD vs BROKEN status
    const afterCandles = normalized.slice(i + 1);
    const maxAfterHigh = afterCandles.length
      ? Math.max(...afterCandles.map((c) => Number(c[2])), Number(liveLtp || 0))
      : Number(liveLtp || nextClose);
    const minAfterLow = afterCandles.length
      ? Math.min(
          ...afterCandles.map((c) => Number(c[3])),
          Number(liveLtp > 0 ? liveLtp : nextClose)
        )
      : Number(liveLtp > 0 ? liveLtp : nextClose);

    const isLatestPair = i === normalized.length - 1;
    const highAccurate = useAtrBand
      ? Boolean(bestHighMatch && bestHighMatch.diff <= atrBandPts + 1e-9)
      : Boolean(bestHighMatch && bestHighMatch.errPct <= tolerancePct + 1e-9);
    const lowAccurate = useAtrBand
      ? Boolean(bestLowMatch && bestLowMatch.diff <= atrBandPts + 1e-9)
      : Boolean(bestLowMatch && bestLowMatch.errPct <= tolerancePct + 1e-9);

    const baseTransition = {
      instrument,
      displayName,
      contractSymbol,
      prevCandleTs: prev[0],
      prevCandleTimeIst: prevIst.label,
      prevDateKey: prevIst.dateKey,
      prevClose,
      nextCandleTs: next[0],
      candleEndTs,
      isCandleClosed,
      nextCandleTimeIst: nextIst.label,
      nextDateKey: nextIst.dateKey,
      candleBatchLabel: formatHourlyBatchLabel(next[0]),
      nextOpen,
      nextHigh,
      nextLow,
      nextClose,
      isCurrentCandle: isLatestPair,
      bandMode: useAtrBand ? 'ATR' : 'PCT',
      matchedBandPts: useAtrBand ? atrBandPts : null,
      gannRecommendation: gann.recommendation,
      bestHighMatch,
      bestLowMatch,
      highAccurate,
      lowAccurate,
      upperWickPct,
      lowerWickPct,
    };
    transitions.push(baseTransition);

    if (highAccurate && bestHighMatch) {
      const isBreakoutCont = Boolean(useAtrBand && isTrendRegime && nextClose > bestHighMatch.price);
      const contInvalidLevel = round2(bestHighMatch.price - Math.max(8, 0.35 * (computedAtr1h || 20)));
      const keptBroken = isBreakoutCont
        ? minAfterLow < contInvalidLevel
        : maxAfterHigh > nextHigh;
      const closeRejected = nextClose <= bestHighMatch.price;
      const wickRejectionConfirmed = isBreakoutCont
        ? true
        : closeRejected && upperWickPct >= MIN_1H_WICK_REJECTION_PCT;
      const targets = isBreakoutCont ? gann.buyTargets : gann.sellTargets;
      const targetsHit = [];
      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        if (isBreakoutCont ? maxAfterHigh >= targets[tIdx] : minAfterLow <= targets[tIdx]) {
          targetsHit.push(`T${tIdx + 1}`);
        }
      }
      const status = keptBroken
        ? 'KEPT_HIGH_BROKEN'
        : targetsHit.includes('T2')
          ? 'TARGET_2_HIT'
          : targetsHit.includes('T1')
            ? 'TARGET_1_HIT'
            : 'ACTIVE';

      notedHits.push({
        id: `${nextIst.dateKey}|${instrument}|${next[0]}|HIGH|${bestHighMatch.id}`,
        instrument,
        displayName,
        contractSymbol,
        dateKey: nextIst.dateKey,
        matchType: 'HIGH_AT_RESISTANCE',
        suggestedSide: 'PE',
        signalLabel: 'HIGH TAKEN → PUT (PE)',
        candleBatchLabel: formatHourlyBatchLabel(next[0]),
        isCandleClosed,
        candleEndTs,
        prevCandleTs: prev[0],
        prevCandleTimeIst: prevIst.label,
        prevClose,
        nextCandleTs: next[0],
        nextCandleTimeIst: nextIst.label,
        candleOpen: nextOpen,
        candleHigh: nextHigh,
        candleLow: nextLow,
        candleClose: nextClose,
        wickPct: upperWickPct,
        closeRejected,
        wickRejectionConfirmed,
        matchedLevelId: bestHighMatch.id,
        matchedLevelName: bestHighMatch.name,
        matchedLevelPrice: bestHighMatch.price,
        levelPriority: primaryLevelIds.has(bestHighMatch.id) ? 'PRIMARY' : 'OUTER',
        actualExtremePrice: nextHigh,
        diffPts: bestHighMatch.diff,
        errPct: bestHighMatch.errPct,
        matchedBandPts: useAtrBand ? atrBandPts : null,
        setupModeHint: isBreakoutCont ? 'CONTINUATION' : 'REVERSAL',
        suggestedSide: isBreakoutCont ? 'CE' : 'PE',
        signalLabel: isBreakoutCont ? 'BREAKOUT > RESISTANCE → CALL (CE)' : 'HIGH TAKEN → PUT (PE)',
        gannStopLoss: isBreakoutCont
          ? contInvalidLevel
          : round2(nextHigh + Math.max(3, (computedAtr1h || 16) * 0.2)),
        gannTargets: targets,
        keptExtreme: isBreakoutCont ? contInvalidLevel : nextHigh,
        keptBroken,
        brokenByPrice: keptBroken ? round2(isBreakoutCont ? minAfterLow : maxAfterHigh) : null,
        targetsHit,
        status,
        noteReason: `${instrument} 1H (${nextIst.label}) High ${nextHigh.toFixed(
          2
        )} matched ${bestHighMatch.name} ${bestHighMatch.price.toFixed(2)} (from prior 1H Close ${prevClose.toFixed(
          2
        )}, Diff ${bestHighMatch.diff.toFixed(2)} pts / Err ${bestHighMatch.errPct.toFixed(4)}%)`,
      });
    }

    if (lowAccurate && bestLowMatch) {
      const isBreakdownCont = Boolean(useAtrBand && isTrendRegime && nextClose < bestLowMatch.price);
      const contInvalidLevel = round2(bestLowMatch.price + Math.max(8, 0.35 * (computedAtr1h || 20)));
      const keptBroken = isBreakdownCont
        ? maxAfterHigh > contInvalidLevel
        : minAfterLow < nextLow;
      const closeRejected = nextClose >= bestLowMatch.price;
      const wickRejectionConfirmed = isBreakdownCont
        ? true
        : closeRejected && lowerWickPct >= MIN_1H_WICK_REJECTION_PCT;
      const targets = isBreakdownCont ? gann.sellTargets : gann.buyTargets;
      const targetsHit = [];
      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        if (isBreakdownCont ? minAfterLow <= targets[tIdx] : maxAfterHigh >= targets[tIdx]) {
          targetsHit.push(`T${tIdx + 1}`);
        }
      }
      const status = keptBroken
        ? 'KEPT_LOW_BROKEN'
        : targetsHit.includes('T2')
          ? 'TARGET_2_HIT'
          : targetsHit.includes('T1')
            ? 'TARGET_1_HIT'
            : 'ACTIVE';

      notedHits.push({
        id: `${nextIst.dateKey}|${instrument}|${next[0]}|LOW|${bestLowMatch.id}`,
        instrument,
        displayName,
        contractSymbol,
        dateKey: nextIst.dateKey,
        matchType: 'LOW_AT_SUPPORT',
        suggestedSide: 'CE',
        signalLabel: 'LOW TAKEN → CALL (CE)',
        candleBatchLabel: formatHourlyBatchLabel(next[0]),
        isCandleClosed,
        candleEndTs,
        prevCandleTs: prev[0],
        prevCandleTimeIst: prevIst.label,
        prevClose,
        nextCandleTs: next[0],
        nextCandleTimeIst: nextIst.label,
        candleOpen: nextOpen,
        candleHigh: nextHigh,
        candleLow: nextLow,
        candleClose: nextClose,
        wickPct: lowerWickPct,
        closeRejected,
        wickRejectionConfirmed,
        matchedLevelId: bestLowMatch.id,
        matchedLevelName: bestLowMatch.name,
        matchedLevelPrice: bestLowMatch.price,
        levelPriority: primaryLevelIds.has(bestLowMatch.id) ? 'PRIMARY' : 'OUTER',
        actualExtremePrice: nextLow,
        diffPts: bestLowMatch.diff,
        errPct: bestLowMatch.errPct,
        matchedBandPts: useAtrBand ? atrBandPts : null,
        setupModeHint: isBreakdownCont ? 'CONTINUATION' : 'REVERSAL',
        suggestedSide: isBreakdownCont ? 'PE' : 'CE',
        signalLabel: isBreakdownCont ? 'BREAKDOWN < SUPPORT → PUT (PE)' : 'LOW TAKEN → CALL (CE)',
        gannStopLoss: isBreakdownCont
          ? contInvalidLevel
          : round2(nextLow - Math.max(3, (computedAtr1h || 16) * 0.2)),
        gannTargets: targets,
        keptExtreme: isBreakdownCont ? contInvalidLevel : nextLow,
        keptBroken,
        brokenByPrice: keptBroken ? round2(isBreakdownCont ? maxAfterHigh : minAfterLow) : null,
        targetsHit,
        status,
        noteReason: `${instrument} 1H (${nextIst.label}) Low ${nextLow.toFixed(
          2
        )} matched ${bestLowMatch.name} ${bestLowMatch.price.toFixed(2)} (from prior 1H Close ${prevClose.toFixed(
          2
        )}, Diff ${bestLowMatch.diff.toFixed(2)} pts / Err ${bestLowMatch.errPct.toFixed(4)}%)`,
      });
    }
  }

  const latestTransition = transitions[transitions.length - 1] || null;
  const currentBar = normalized[normalized.length - 1];
  const currentBarIst = getIstPartsFromSec(currentBar[0]);
  const liveAnchor = round2(liveLtp > 0 ? liveLtp : currentBar[4]);

  return {
    instrument,
    displayName,
    contractSymbol,
    candleCount: normalized.length,
    atr14_1h: computedAtr1h,
    bandMode: useAtrBand ? 'ATR' : 'PCT',
    activeBandPts: useAtrBand ? atrBandPts : null,
    livePrice: liveAnchor,
    latestCandleTs: currentBar[0],
    latestCandleDateKey: currentBarIst.dateKey,
    activeCandleBatchLabel: formatHourlyBatchLabel(currentBar[0]),
    latestSetup: latestTransition,
    liveCandleGannPreview: {
      candleTimeIst: currentBarIst.label,
      closeRef: round2(currentBar[4]),
      ...buildGannRecLevels(currentBar[4]).gann.recommendation,
    },
    transitions: [...transitions].reverse(),
    notedHits: [...notedHits].sort((a, b) => Number(b.nextCandleTs) - Number(a.nextCandleTs)),
  };
}

function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

export function estimateOptionDelta({ spot, strike, dteDays = 2, ivPct = 14, optionType = 'CE' }) {
  if (!(spot > 0) || !(strike > 0)) return optionType === 'CE' ? 0.5 : -0.5;
  const T = Math.max(0.25 / 365, dteDays / 365);
  const sigma = Math.max(0.06, Math.min(1.5, Number(ivPct || 14) / 100));
  const r = 0.065;
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T));
  const callDelta = normCdf(d1);
  return optionType === 'CE' ? Number(callDelta.toFixed(3)) : Number((callDelta - 1).toFixed(3));
}

function computeDteDaysIst(expiryStr = '', nowIso = new Date().toISOString()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expiryStr || '').trim())) return null;
  const expEndMs = Date.parse(`${expiryStr.trim()}T10:00:00Z`);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(expEndMs) || !Number.isFinite(nowMs)) return null;
  return Number(Math.max(0, (expEndMs - nowMs) / 86_400_000).toFixed(2));
}

/**
 * Selects eligible NIFTY current-week option contracts combining delta/DTE awareness,
 * liquidity gates, ATM proximity, instrument lot size (`optionChain.lotSize`), and ₹70–₹120 band.
 */
export function selectExclusiveNiftyOptions(
  optionChain,
  {
    minPremium = EXCLUSIVE_OPTION_MIN_PREMIUM,
    maxPremium = EXCLUSIVE_OPTION_MAX_PREMIUM,
    useDeltaBandOnly = false,
    minDeltaAbs = 0.22,
    maxDeltaAbs = 0.72,
    vixValue = 14.5,
    nowIso = new Date().toISOString(),
  } = {}
) {
  const spotPrice = Number(optionChain?.spotPrice || 0);
  const rawLot = Number(
    optionChain?.lotSize || optionChain?.allStrikes?.[0]?.ceMarketLot || 0
  );
  const lotSize = rawLot > 0 ? rawLot : 0;
  const expiry = optionChain?.expiry || 'Current Week';
  const dteDays = computeDteDaysIst(expiry, nowIso);
  const recommendNextWeeklyExpiry = dteDays != null && dteDays <= 0.25;
  const allStrikes = Array.isArray(optionChain?.allStrikes)
    ? optionChain.allStrikes
    : Array.isArray(optionChain?.nearStrikes)
      ? optionChain.nearStrikes
      : [];

  const targetSweetSpot = (minPremium + maxPremium) / 2;

  const buildOptionEntry = (row, side) => {
    const ltp = round2(side === 'CE' ? row.ceLtp : row.peLtp);
    if (!Number.isFinite(ltp) || ltp <= 0) return null;
    if (!useDeltaBandOnly && (ltp < minPremium || ltp > maxPremium)) {
      return null;
    }

    const oi = Number((side === 'CE' ? row.ceOi : row.peOi) ?? 0);
    const prevOi = Number((side === 'CE' ? row.cePrevOi : row.pePrevOi) ?? oi);
    const volume = Number((side === 'CE' ? row.ceVol : row.peVol) ?? 0);
    const buyQty = Number((side === 'CE' ? row.ceBuyQty : row.peBuyQty) ?? 0);
    const sellQty = Number((side === 'CE' ? row.ceSellQty : row.peSellQty) ?? 0);
    const bid = Number((side === 'CE' ? row.ceBid : row.peBid) ?? 0);
    const ask = Number((side === 'CE' ? row.ceAsk : row.peAsk) ?? 0);
    const iv = Number((side === 'CE' ? row.ceIv : row.peIv) ?? optionChain?.impliedVolPct ?? vixValue) || null;
    const rawDelta =
      (side === 'CE' ? row.ceDelta : row.peDelta) ??
      estimateOptionDelta({
        spot: spotPrice,
        strike: Number(row.strike),
        dteDays: dteDays != null ? Math.max(0.25, dteDays) : 2,
        ivPct: iv || vixValue || 14.5,
        optionType: side,
      });
    const absDelta = Math.abs(Number(rawDelta));
    const distFromSweetSpot = Math.abs(ltp - targetSweetSpot);
    const atmDist = spotPrice > 0 ? Math.abs(Number(row.strike) - spotPrice) : 0;

    const spreadPct =
      bid > 0 && ask >= bid ? round2(((ask - bid) / ((ask + bid) / 2)) * 100) : null;
    const liquidityOk = Boolean(oi >= MIN_OPTION_OI && (volume >= MIN_OPTION_VOLUME || buyQty + sellQty >= 500 || oi >= 50_000));
    const atmProximityOk = spotPrice > 0 ? atmDist <= 350 : true;
    const deltaOk = absDelta >= minDeltaAbs && absDelta <= maxDeltaAbs;
    const spreadOk = spreadPct == null || spreadPct <= 2.0;

    if (!atmProximityOk || !spreadOk) return null;

    return {
      symbol: `NIFTY ${row.strike} ${side}`,
      contractSymbol: (side === 'CE' ? row.ceContractSymbol : row.peContractSymbol) || null,
      underlying: 'NIFTY',
      expiry,
      dteDays,
      strike: Number(row.strike),
      optionType: side,
      ltp,
      bid: bid > 0 ? round2(bid) : null,
      ask: ask > 0 ? round2(ask) : null,
      spreadPct,
      delta: round2(rawDelta),
      absDelta: round2(absDelta),
      deltaSource: (side === 'CE' ? row.ceDelta : row.peDelta) != null ? 'groww_greeks' : 'black_scholes_vix',
      oi,
      oiChange: oi - prevOi,
      volume,
      orderbookQty: buyQty + sellQty,
      iv,
      lotSize: lotSize || 0,
      capitalPerLot: lotSize > 0 ? round2(ltp * lotSize) : null,
      distFromSweetSpot: round2(distFromSweetSpot),
      atmDist: round2(atmDist),
      liquidityOk,
      deltaOk,
      atmProximityOk,
    };
  };

  const sortPool = (a, b) => {
    if (a.liquidityOk !== b.liquidityOk) return a.liquidityOk ? -1 : 1;
    if (a.deltaOk !== b.deltaOk) return a.deltaOk ? -1 : 1;
    if (Math.abs(a.distFromSweetSpot - b.distFromSweetSpot) > 5) {
      return a.distFromSweetSpot - b.distFromSweetSpot;
    }
    if (b.volume !== a.volume) return b.volume - a.volume;
    return a.atmDist - b.atmDist;
  };

  const cePool = allStrikes
    .map((r) => buildOptionEntry(r, 'CE'))
    .filter(Boolean)
    .sort(sortPool);
  const pePool = allStrikes
    .map((r) => buildOptionEntry(r, 'PE'))
    .filter(Boolean)
    .sort(sortPool);

  return {
    expiry,
    dteDays,
    recommendNextWeeklyExpiry,
    expiryDates: Array.isArray(optionChain?.expiryDates) ? optionChain.expiryDates : [expiry],
    lotSize,
    missingLotSize: !(lotSize > 0),
    spotPrice,
    minPremium,
    maxPremium,
    useDeltaBandOnly,
    cePool,
    pePool,
    recommendedCe: cePool[0] || null,
    recommendedPe: pePool[0] || null,
  };
}

/**
 * Derives Option Stop Loss, T1 (50% partial book + trail to cost), T2, Time Stop & Anti-Chase Cap
 * directly from the Index-level Gann invalidation translated through option delta.
 */
export function buildOptionTipPlan(
  contract,
  {
    minPremium = 70,
    maxPremium = 120,
    useDeltaBandOnly = false,
    spotLtp = 0,
    underlyingStopLoss = null,
    target1Spot = null,
    target2Spot = null,
    atr15m = 20,
  } = {}
) {
  if (!contract || !(contract.ltp > 0)) return null;
  if (!useDeltaBandOnly && (contract.ltp < minPremium || contract.ltp > maxPremium)) {
    return null;
  }
  const entryPrice = round2(contract.ask > 0 ? contract.ask : contract.ltp);
  const absDelta = Math.max(0.25, Math.min(0.85, Math.abs(Number(contract.delta || 0.5))));
  const hasIndexStop = spotLtp > 0 && Number.isFinite(Number(underlyingStopLoss)) && Number(underlyingStopLoss) > 0;
  const spotRisk = hasIndexStop ? Math.max(10, Math.abs(spotLtp - Number(underlyingStopLoss))) : 35;

  const rawDeltaRisk = round2(spotRisk * absDelta * 1.05);
  const boundedRisk = Math.max(entryPrice * 0.12, Math.min(entryPrice * 0.35, rawDeltaRisk));
  const risk = Math.max(3, boundedRisk);

  const stopLoss = round2(Math.max(10, entryPrice - risk));
  const spotT1Dist = spotLtp > 0 && target1Spot > 0 ? Math.abs(Number(target1Spot) - spotLtp) : spotRisk * 1.2;
  const spotT2Dist = spotLtp > 0 && target2Spot > 0 ? Math.abs(Number(target2Spot) - spotLtp) : spotRisk * 2.2;
  const target1 = round2(entryPrice + Math.max(risk * 1.15, spotT1Dist * absDelta * 0.92));
  const target2 = round2(entryPrice + Math.max(risk * 2.15, spotT2Dist * absDelta * 0.90));

  const chaseBuffer = Math.min(8, Math.max(2, round2(0.25 * Math.max(10, atr15m) * absDelta)));
  const maxChaseOptionPrice = round2(
    useDeltaBandOnly ? entryPrice + chaseBuffer : Math.min(maxPremium, entryPrice + chaseBuffer)
  );
  const entryLow = round2(useDeltaBandOnly ? entryPrice * 0.97 : Math.max(minPremium, entryPrice * 0.97));
  const entryHigh = maxChaseOptionPrice;

  return {
    ...contract,
    entryPrice,
    entryLow,
    entryHigh,
    maxChaseOptionPrice,
    entryZone: `₹${entryLow.toFixed(2)} – ₹${entryHigh.toFixed(2)}`,
    stopLoss,
    target1,
    target2,
    partialBookAtT1Pct: 50,
    timeStopMinutes: 120,
    spotRiskPts: round2(spotRisk),
    invalidationSpot: hasIndexStop ? round2(underlyingStopLoss) : null,
    riskReward: `1 : ${round2((target2 - entryPrice) / risk)}`,
    breakevenTrailTrigger: target1,
    underlyingStopLoss: hasIndexStop ? round2(underlyingStopLoss) : null,
    trailRule: `Book 50% at T1 ₹${target1.toFixed(2)} & Trail SL to Cost ₹${entryPrice.toFixed(2)}; don't chase > ₹${maxChaseOptionPrice.toFixed(2)}; 120m time stop or exit if index invalidates ${hasIndexStop ? round2(underlyingStopLoss) : 'Gann SL'}`,
  };
}

function summarizeFuturesIndicators(futCandles = [], livePrice = 0) {
  if (futCandles.length < 15) {
    return { available: false, rsi14: null, ema20: null, supertrend: null, vwap: null, bias: 'NEUTRAL' };
  }
  const closes = futCandles.map((c) => Number(c[4]));
  const price = Number(livePrice || closes[closes.length - 1]);
  const rsi14 = calcRsi(closes, 14);
  const ema20Arr = calcEmaSeries(closes, 20);
  const ema20 = ema20Arr[ema20Arr.length - 1];
  const st = calcSupertrend(futCandles, 10, 3);
  const vwap = calcIntradayVwap(futCandles);

  let bull = 0;
  let bear = 0;
  if (rsi14 != null) {
    if (rsi14 > 52) bull += 1;
    else if (rsi14 < 48) bear += 1;
  }
  if (ema20 != null) {
    if (price > ema20) bull += 1;
    else if (price < ema20) bear += 1;
  }
  if (st) {
    if (st.trend === 1) bull += 1;
    else bear += 1;
  }
  if (vwap?.value != null) {
    if (price > vwap.value) bull += 1;
    else if (price < vwap.value) bear += 1;
  }

  return {
    available: true,
    livePrice: round2(price),
    rsi14: rsi14 != null ? round2(rsi14) : null,
    ema20: ema20 != null ? round2(ema20) : null,
    supertrend: st?.value != null ? { value: round2(st.value), trend: st.trend === 1 ? 'BUY' : 'SELL' } : null,
    vwap: vwap?.value != null ? round2(vwap.value) : null,
    bullSignals: bull,
    bearSignals: bear,
    bias: bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : 'NEUTRAL',
  };
}

export function checkSystemSafetyGuards({
  spot15mCandles = [],
  spotDailyCandles = [],
  spotLivePrice = 0,
  optionChainFetchedAt = '',
  dailyRealizedR = 0,
  eventCalendarDates = [],
  nowIso = new Date().toISOString(),
  isMarketOpen = false,
} = {}) {
  const blocks = [];
  const warnings = [];
  const nowDate = new Date(nowIso);
  const nowMs = Number.isNaN(nowDate.getTime()) ? Date.now() : nowDate.getTime();
  const clock = getIstClock(new Date(nowMs));

  if (Array.isArray(eventCalendarDates) && eventCalendarDates.includes(clock.dateKey)) {
    blocks.push(`EVENT_DAY_FILTER:${clock.dateKey}`);
  }

  // Overnight shock gap check (> 1.8% gap vs prior completed daily close)
  if (Array.isArray(spotDailyCandles) && spotDailyCandles.length >= 2 && spotLivePrice > 0) {
    const priorClose = Number(spotDailyCandles[spotDailyCandles.length - 2]?.[4] || 0);
    if (priorClose > 0) {
      const gapPct = (Math.abs(spotLivePrice - priorClose) / priorClose) * 100;
      if (gapPct >= 1.8) {
        blocks.push(`SHOCK_GAP_FILTER:${gapPct.toFixed(2)}%`);
      }
    }
  }

  if (isMarketOpen) {
    const lastTsRaw = Number(spot15mCandles?.[spot15mCandles.length - 1]?.[0] || 0);
    const lastTsSec = lastTsRaw > 1e12 ? Math.floor(lastTsRaw / 1000) : lastTsRaw;
    const candleAgeSec = lastTsSec > 0 ? Math.floor(nowMs / 1000) - lastTsSec : Infinity;
    const ocParsed = optionChainFetchedAt ? Date.parse(optionChainFetchedAt) : NaN;
    const ocAgeSec = Number.isFinite(ocParsed) ? Math.floor((nowMs - ocParsed) / 1000) : 0;

    if (candleAgeSec > 25 * 60) {
      blocks.push(`STALE_15M_CANDLES:${candleAgeSec}s`);
    }
    if (ocAgeSec > 180) {
      blocks.push(`STALE_OPTION_CHAIN:${ocAgeSec}s`);
    }
  }

  if (Number(dailyRealizedR) <= DAILY_LOSS_CAP_R) {
    blocks.push(`DAILY_LOSS_CAP_REACHED:${Number(dailyRealizedR).toFixed(2)}R`);
  }

  return {
    ok: blocks.length === 0,
    blocks,
    warnings,
    maxConcurrentTips: MAX_CONCURRENT_PRO_TIPS,
    dailyLossCapR: DAILY_LOSS_CAP_R,
    dailyRealizedR: round2(dailyRealizedR),
  };
}

/**
 * Combines 1H/15m Regime, ATR-scaled Gann Hits, Option Chain Delta/Liquidity, and Safety Kill Switches
 * into deduplicated, risk-bounded Exclusive Nifty Option Tips.
 */
export function buildExclusiveNiftyAnalysis({
  spotCandles1h = [],
  spotCandles15m = [],
  spotCandlesDaily = [],
  spotLivePrice = 0,
  futCandles1h = [],
  futContractSymbol = 'NIFTY FUT',
  futExpiry = '',
  futLivePrice = 0,
  futOpenInterest = null,
  futPrevOpenInterest = null,
  futDayChange = null,
  vix = null,
  optionChain = null,
  tolerancePct = DEFAULT_1H_GANN_TOLERANCE_PCT,
  bandMode = 'PCT',
  useDeltaBandOnly = false,
  storedLedger = [],
  deletedHitIds = [],
  deletedBeforeSec = null,
  dailyRealizedR = 0,
  eventCalendarDates = [],
  marketOpen = false,
  viewCursorIso = null,
  oosCalibration = null,
  nowIso = new Date().toISOString(),
} = {}) {
  const nowClock = getIstClock(new Date(nowIso));
  const todayDateKey = nowClock.dateKey;
  const nowSec = Math.floor((Date.parse(nowIso) || Date.now()) / 1000);

  const spotEffectivePrice = round2(
    spotLivePrice || (spotCandles1h.length ? spotCandles1h[spotCandles1h.length - 1][4] : 0)
  );
  const futEffectivePrice = round2(
    futLivePrice || (futCandles1h.length ? futCandles1h[futCandles1h.length - 1][4] : 0)
  );

  const spotNormalized1h = normalizeHourlyCandles(spotCandles1h);
  const futNormalized1h = normalizeHourlyCandles(futCandles1h);
  const sorted15m = dedupeAndSortCandles(spotCandles15m);

  // Regime context on 15m + Daily
  const atr15mSeries = calcAtrSeries(sorted15m, 14);
  const atr14_15m = atr15mSeries.length ? round2(atr15mSeries[atr15mSeries.length - 1]) : 20;
  const adx15mRes = calcAdxSeries(sorted15m, 14);
  const adx15m = adx15mRes?.adx ?? null;
  const cprObj = calcCprFromCandles(spotCandlesDaily, sorted15m);
  const cprWidthPct =
    cprObj && cprObj.pivot > 0 ? round2(((cprObj.top - cprObj.bottom) / cprObj.pivot) * 100) : null;
  const isTrendRegime = Boolean(
    adx15m != null && adx15m >= 22 && cprWidthPct != null && cprWidthPct < 0.25
  );

  // 1) Scan both NIFTY Index & NIFTY Future across every 1-hour candle
  const spotScan = scanHourlyGannTransitions({
    instrument: 'NIFTY',
    displayName: 'NIFTY 50 Index',
    contractSymbol: 'NIFTY',
    candles: spotNormalized1h,
    liveLtp: spotEffectivePrice,
    tolerancePct,
    bandMode,
    isTrendRegime,
    nowIso,
  });

  const futScan = scanHourlyGannTransitions({
    instrument: 'NIFTY FUT',
    displayName: 'NIFTY Near Future',
    contractSymbol: futContractSymbol,
    candles: futNormalized1h,
    liveLtp: futEffectivePrice,
    tolerancePct,
    bandMode,
    isTrendRegime,
    nowIso,
  });

  // Merge freshly computed 1H hits with persisted ledger (reconciling breaks cleanly without phantom intra-bar exits)
  const deletedSet = new Set(Array.isArray(deletedHitIds) ? deletedHitIds.map(String) : []);
  const deletedCutoffSec = Number(deletedBeforeSec || 0) > 0 ? Number(deletedBeforeSec) : 0;
  const isHitDeleted = (hit) =>
    !hit?.id ||
    deletedSet.has(String(hit.id)) ||
    (deletedCutoffSec > 0 && Number(hit.nextCandleTs || 0) <= deletedCutoffSec);

  if (deletedCutoffSec > 0) {
    spotScan.transitions = (spotScan.transitions || []).filter(
      (tr) => Number(tr?.nextCandleTs || 0) > deletedCutoffSec
    );
    futScan.transitions = (futScan.transitions || []).filter(
      (tr) => Number(tr?.nextCandleTs || 0) > deletedCutoffSec
    );
  }

  const freshById = new Map();
  for (const fresh of [...spotScan.notedHits, ...futScan.notedHits]) {
    if (!isHitDeleted(fresh)) {
      freshById.set(fresh.id, fresh);
    }
  }
  const mergedById = new Map();
  for (const prev of Array.isArray(storedLedger) ? storedLedger : []) {
    if (isHitDeleted(prev)) continue;
    const copy = { ...prev };
    if (!freshById.has(copy.id) && !copy.keptBroken) {
      const candlesForInst = copy.instrument === 'NIFTY FUT' ? futNormalized1h : spotNormalized1h;
      const liveForInst = copy.instrument === 'NIFTY FUT' ? futEffectivePrice : spotEffectivePrice;
      const relevantBars = candlesForInst.filter((c) => Number(c[0]) >= Number(copy.nextCandleTs || 0));
      const keptExtreme = Number(copy.keptExtreme || 0);
      const canReconcileBreak = Boolean(copy.lastProvidedTip || copy.isCandleClosed !== false);
      if (canReconcileBreak && copy.matchType === 'HIGH_AT_RESISTANCE' && keptExtreme > 0) {
        const maxHighSeen = Math.max(
          ...relevantBars.map((c) => Number(c[2])),
          Number(liveForInst || 0)
        );
        if (maxHighSeen > keptExtreme) {
          copy.keptBroken = true;
          copy.status = 'KEPT_HIGH_BROKEN';
          copy.brokenAt = copy.brokenAt || nowIso;
          copy.brokenTimeIst = copy.brokenTimeIst || formatIstTimestampLabel(nowIso);
          copy.brokenByPrice = round2(maxHighSeen);
        }
      } else if (canReconcileBreak && copy.matchType === 'LOW_AT_SUPPORT' && keptExtreme > 0) {
        const lowCandidates = relevantBars.map((c) => Number(c[3]));
        if (liveForInst > 0) lowCandidates.push(Number(liveForInst));
        const minLowSeen = lowCandidates.length ? Math.min(...lowCandidates) : keptExtreme;
        if (minLowSeen < keptExtreme) {
          copy.keptBroken = true;
          copy.status = 'KEPT_LOW_BROKEN';
          copy.brokenAt = copy.brokenAt || nowIso;
          copy.brokenTimeIst = copy.brokenTimeIst || formatIstTimestampLabel(nowIso);
          copy.brokenByPrice = round2(minLowSeen);
        }
      }
    }
    if (copy.keptBroken && !copy.brokenAt) {
      copy.brokenAt = nowIso;
      copy.brokenTimeIst = formatIstTimestampLabel(nowIso);
    }
    if (!copy.candleBatchLabel && copy.nextCandleTs) {
      copy.candleBatchLabel = formatHourlyBatchLabel(copy.nextCandleTs);
    }
    if (!copy.generatedTimeIst) {
      copy.generatedTimeIst = formatIstTimestampLabel(copy.generatedAt || copy.notedAt || nowIso);
    }
    mergedById.set(copy.id, copy);
  }
  for (const fresh of freshById.values()) {
    const existing = mergedById.get(fresh.id);
    const firstNotedAt = existing?.generatedAt || existing?.notedAt || nowIso;
    const isNowBroken = Boolean(fresh.keptBroken || existing?.keptBroken);
    const firstBrokenAt = isNowBroken ? existing?.brokenAt || nowIso : null;
    mergedById.set(fresh.id, {
      ...(existing || {}),
      ...fresh,
      keptBroken: isNowBroken,
      status: isNowBroken
        ? fresh.matchType === 'HIGH_AT_RESISTANCE'
          ? 'KEPT_HIGH_BROKEN'
          : 'KEPT_LOW_BROKEN'
        : fresh.status,
      brokenAt: firstBrokenAt,
      brokenTimeIst: firstBrokenAt
        ? existing?.brokenTimeIst || formatIstTimestampLabel(firstBrokenAt)
        : null,
      brokenByPrice: isNowBroken
        ? fresh.brokenByPrice ?? existing?.brokenByPrice ?? null
        : null,
      notedAt: firstNotedAt,
      generatedAt: firstNotedAt,
      generatedTimeIst: existing?.generatedTimeIst || formatIstTimestampLabel(firstNotedAt),
      candleBatchLabel: fresh.candleBatchLabel || formatHourlyBatchLabel(fresh.nextCandleTs),
      lastUpdatedAt: nowIso,
    });
  }
  const allNotedHits = Array.from(mergedById.values())
    .filter((hit) =>
      String(bandMode).toUpperCase() === 'ATR'
        ? true
        : Number(hit?.errPct ?? Infinity) <= tolerancePct + 1e-9
    )
    .sort((a, b) => Number(b.nextCandleTs || 0) - Number(a.nextCandleTs || 0))
    .slice(0, 60);

  // 2) Technical Indicators on 1H & 15m NIFTY Spot + Futures + Option Chain OI
  const indicators1h = evaluateNifty10Indicators({
    intradayCandles: normalizeHourlyCandles(spotCandles1h),
    dailyCandles: spotCandlesDaily,
    livePrice: spotEffectivePrice,
    vix,
    timeframeLabel: '1H',
  });

  const indicators15m = evaluateNifty10Indicators({
    intradayCandles: sorted15m,
    dailyCandles: spotCandlesDaily,
    hourlyCandles: spotNormalized1h,
    livePrice: spotEffectivePrice,
    vix,
    timeframeLabel: '15m',
    nowIso,
  });
  const vwap15mVal = calcIntradayVwap(sorted15m)?.value ?? null;
  const m15Last = sorted15m.at(-1) || null;
  const m15Prev = sorted15m.at(-2) || null;
  const m15BullTriggerOk =
    (vwap15mVal == null || spotEffectivePrice >= vwap15mVal) &&
    (m15Last ? m15Last[4] >= m15Last[1] || (m15Prev && m15Last[4] > m15Prev[2]) : true);
  const m15BearTriggerOk =
    (vwap15mVal == null || spotEffectivePrice <= vwap15mVal) &&
    (m15Last ? m15Last[4] <= m15Last[1] || (m15Prev && m15Last[4] < m15Prev[3]) : true);

  const futIndicators1h = summarizeFuturesIndicators(
    normalizeHourlyCandles(futCandles1h),
    futEffectivePrice
  );

  let futOiBuildup = 'LIVE STRUCTURE FLOW';
  const fOiCurr = Number(futOpenInterest ?? 0);
  const fOiPrev = Number(futPrevOpenInterest ?? 0);
  if (fOiCurr > 0 && fOiPrev > 0) {
    const oiDiff = fOiCurr - fOiPrev;
    const priceDelta = Number(
      futDayChange ??
        (futCandles1h.length >= 2 ? futEffectivePrice - futCandles1h[0][1] : 0)
    );
    if (priceDelta >= 0 && oiDiff >= 0) futOiBuildup = 'LONG BUILDUP';
    else if (priceDelta < 0 && oiDiff >= 0) futOiBuildup = 'SHORT BUILDUP';
    else if (priceDelta >= 0 && oiDiff < 0) futOiBuildup = 'SHORT COVERING';
    else futOiBuildup = 'LONG UNWINDING';
  }

  const bullVotes =
    indicators1h.buyCount +
    indicators15m.buyCount +
    (optionChain?.oiSentiment === 'BULLISH' ? 2 : 0) +
    (futIndicators1h.bias === 'BULLISH' ? 2 : 0);
  const bearVotes =
    indicators1h.sellCount +
    indicators15m.sellCount +
    (optionChain?.oiSentiment === 'BEARISH' ? 2 : 0) +
    (futIndicators1h.bias === 'BEARISH' ? 2 : 0);

  const technicalDirection =
    bullVotes > bearVotes + 1 ? 'BULLISH' : bearVotes > bullVotes + 1 ? 'BEARISH' : 'NEUTRAL';

  // 3) Current-Week NIFTY Option Selection (Delta + Liquidity + DTE + ₹70–₹120 / Delta Band) & Safety Kill Switches
  const optionsPool = selectExclusiveNiftyOptions(optionChain, {
    useDeltaBandOnly,
    vixValue: Number(vix?.value || 14.5),
    nowIso,
  });
  const sessionWindow = evaluateSessionWindowFilter({ nowIso, expiry: optionsPool.expiry });
  const safetyGuards = checkSystemSafetyGuards({
    spot15mCandles: sorted15m,
    spotDailyCandles: spotCandlesDaily,
    spotLivePrice: spotEffectivePrice,
    optionChainFetchedAt: optionChain?.fetchedAt || '',
    dailyRealizedR,
    eventCalendarDates,
    nowIso,
    isMarketOpen: marketOpen,
  });

  const callWall = Number(optionChain?.levels?.resistance ?? 0);
  const putWall = Number(optionChain?.levels?.support ?? 0);

  // 4) Strict Gate + Deduplicate Simultaneous Same-Direction Spot & Futures Gann Hits
  const latestCandleDateKey =
    [spotScan.latestCandleDateKey, futScan.latestCandleDateKey].filter(Boolean).sort().pop() || '';
  const activeSessionDateKey = nowClock.isWeekday ? todayDateKey : latestCandleDateKey || todayDateKey;
  const todayNoted = allNotedHits.filter((h) => h.dateKey === activeSessionDateKey);
  const rawActiveTodayHits = todayNoted
    .filter((h) => !h.keptBroken && !String(h.status || '').includes('BROKEN'));

  const dedupedActiveHits = [];
  for (const cand of rawActiveTodayHits) {
    const sameSideIdx = dedupedActiveHits.findIndex(
      (existing) =>
        existing.suggestedSide === cand.suggestedSide &&
        Math.abs(Number(existing.nextCandleTs || 0) - Number(cand.nextCandleTs || 0)) <= 7200
    );
    if (sameSideIdx >= 0) {
      const existing = dedupedActiveHits[sameSideIdx];
      const preferCand =
        (cand.setupModeHint === 'CONTINUATION' && existing.setupModeHint !== 'CONTINUATION') ||
        (cand.instrument === 'NIFTY' && existing.instrument !== 'NIFTY' && existing.setupModeHint !== 'CONTINUATION');
      if (preferCand) {
        cand.peerDeduplicatedCount = (existing.peerDeduplicatedCount || 1) + 1;
        dedupedActiveHits[sameSideIdx] = cand;
      } else {
        existing.peerDeduplicatedCount = (existing.peerDeduplicatedCount || 1) + 1;
      }
      continue;
    }
    cand.peerDeduplicatedCount = 1;
    dedupedActiveHits.push(cand);
  }
  const activeTodayHits = dedupedActiveHits.slice(0, 6);
  const todayBrokenCount = todayNoted.filter(
    (h) => h.keptBroken || String(h.status || '').includes('BROKEN')
  ).length;

  let confirmedIssuedCount = 0;
  const tips = activeTodayHits.map((hit) => {
    // Support Breakout Continuation when Trend regime + close through level in ATR mode
    let setupMode = hit.setupModeHint === 'CONTINUATION' ? 'CONTINUATION' : 'REVERSAL';
    let effectiveSide = hit.suggestedSide;
    let invalidationSpot = hit.gannStopLoss;
    let t1Spot = hit.gannTargets?.[0] ?? null;
    let t2Spot = hit.gannTargets?.[1] ?? null;

    if (
      String(bandMode).toUpperCase() === 'ATR' &&
      isTrendRegime &&
      hit.matchType === 'HIGH_AT_RESISTANCE' &&
      Number(hit.candleClose) > Number(hit.matchedLevelPrice)
    ) {
      setupMode = 'CONTINUATION';
      effectiveSide = 'CE';
      invalidationSpot = round2(Number(hit.matchedLevelPrice) - Math.max(8, 0.35 * atr14_15m));
      const rPts = Math.max(10, Math.abs(spotEffectivePrice - invalidationSpot));
      t1Spot = round2(spotEffectivePrice + 1.2 * rPts);
      t2Spot = round2(spotEffectivePrice + 2.2 * rPts);
    } else if (
      String(bandMode).toUpperCase() === 'ATR' &&
      isTrendRegime &&
      hit.matchType === 'LOW_AT_SUPPORT' &&
      Number(hit.candleClose) < Number(hit.matchedLevelPrice)
    ) {
      setupMode = 'CONTINUATION';
      effectiveSide = 'PE';
      invalidationSpot = round2(Number(hit.matchedLevelPrice) + Math.max(8, 0.35 * atr14_15m));
      const rPts = Math.max(10, Math.abs(invalidationSpot - spotEffectivePrice));
      t1Spot = round2(spotEffectivePrice - 1.2 * rPts);
      t2Spot = round2(spotEffectivePrice - 2.2 * rPts);
    }

    const isBullish = effectiveSide === 'CE';
    const rawPoolPick = isBullish ? optionsPool.recommendedCe : optionsPool.recommendedPe;
    const optionPlan = rawPoolPick
      ? buildOptionTipPlan(rawPoolPick, {
          useDeltaBandOnly,
          spotLtp: spotEffectivePrice,
          underlyingStopLoss: invalidationSpot,
          target1Spot: t1Spot,
          target2Spot: t2Spot,
          atr15m: atr14_15m,
        })
      : null;

    const indicatorAligned =
      (isBullish && technicalDirection === 'BULLISH') ||
      (!isBullish && technicalDirection === 'BEARISH');
    const confluenceScore = isBullish
      ? Math.round(((indicators1h.buyCount + indicators15m.buyCount) / 20) * 100)
      : Math.round(((indicators1h.sellCount + indicators15m.sellCount) / 20) * 100);

    // Volatility-scaled wick check (at least MIN_1H_WICK_REJECTION_PCT) & continuation retest ok
    let wickConfirmed = setupMode === 'CONTINUATION' ? true : hit.wickRejectionConfirmed;
    let closeRejected = hit.closeRejected;
    if (setupMode === 'REVERSAL' && wickConfirmed == null) {
      const range = Math.max(0.01, Number(hit.candleHigh || 0) - Number(hit.candleLow || 0));
      const openRef = Number(hit.candleOpen ?? hit.prevClose ?? hit.candleClose ?? 0);
      const closeRef = Number(hit.candleClose ?? 0);
      const wickPctVal = isBullish
        ? ((Math.min(openRef, closeRef) - Number(hit.candleLow || 0)) / range) * 100
        : ((Number(hit.candleHigh || 0) - Math.max(openRef, closeRef)) / range) * 100;
      closeRejected = isBullish
        ? closeRef >= Number(hit.matchedLevelPrice || 0)
        : closeRef <= Number(hit.matchedLevelPrice || 0);
      wickConfirmed = Boolean(closeRejected && wickPctVal >= MIN_1H_WICK_REJECTION_PCT);
    }

    const peerHits = hit.instrument === 'NIFTY' ? futScan.notedHits : spotScan.notedHits;
    const peerSameDirHit =
      hit.peerDeduplicatedCount > 1 ||
      peerHits.some(
        (ph) =>
          ph.suggestedSide === effectiveSide &&
          !ph.keptBroken &&
          Math.abs(Number(ph.nextCandleTs || 0) - Number(hit.nextCandleTs || 0)) <= 7200
      );
    const peerOppositeActive = peerHits.some(
      (ph) =>
        ph.suggestedSide !== effectiveSide &&
        !ph.keptBroken &&
        Number(ph.nextCandleTs || 0) >= Number(hit.nextCandleTs || 0)
    );
    const futSupportsDir = isBullish
      ? futIndicators1h.bias === 'BULLISH' ||
        futOiBuildup === 'LONG BUILDUP' ||
        futOiBuildup === 'SHORT COVERING'
      : futIndicators1h.bias === 'BEARISH' ||
        futOiBuildup === 'SHORT BUILDUP' ||
        futOiBuildup === 'LONG UNWINDING';
    const dualLockAligned = Boolean((peerSameDirHit || futSupportsDir) && !peerOppositeActive);

    const m15TriggerOk = isBullish ? m15BullTriggerOk : m15BearTriggerOk;

    // Volatility-scaled OI Wall buffer: max(40, 1.0 * atr14_15m)
    const requiredOiBuffer = Math.max(MIN_OI_WALL_CLEARANCE_PTS, round2(atr14_15m));
    let oiWallBufferPts = null;
    let oiWallClear = true;
    if (isBullish && callWall > spotEffectivePrice) {
      oiWallBufferPts = round2(callWall - spotEffectivePrice);
      oiWallClear = oiWallBufferPts >= requiredOiBuffer;
    } else if (!isBullish && putWall > 0 && putWall < spotEffectivePrice) {
      oiWallBufferPts = round2(spotEffectivePrice - putWall);
      oiWallClear = oiWallBufferPts >= requiredOiBuffer;
    }

    const sessionWindowOk =
      !sessionWindow.blocksEntry && (sessionWindow.status !== 'MIDDAY_CHOP' || dualLockAligned);
    const optionLiquidityOk = Boolean(optionPlan && optionPlan.liquidityOk !== false);

    // Anti-chase & Signal Expiry TTL guard (only enforced strictly in live ATR mode when price already bolted)
    const chaseDriftPts =
      spotEffectivePrice > 0 && hit.matchedLevelPrice > 0
        ? round2(Math.abs(spotEffectivePrice - Number(hit.matchedLevelPrice)))
        : 0;
    const spotRiskPts = optionPlan?.spotRiskPts || Math.max(18, atr14_15m);
    const chaseBlocked =
      String(bandMode).toUpperCase() === 'ATR' && chaseDriftPts > Math.max(25, 0.9 * spotRiskPts);
    const touchAgeMin = hit.candleEndTs ? Math.round((nowSec - Number(hit.candleEndTs)) / 60) : 0;
    const ttlExpired = String(bandMode).toUpperCase() === 'ATR' && touchAgeMin > 75;

    const regimeScorePts = Math.max(
      0,
      Math.min(
        100,
        (wickConfirmed ? 25 : closeRejected ? 12 : 0) +
          (indicatorAligned ? 20 : 0) +
          (m15TriggerOk ? 15 : 0) +
          (oiWallClear ? 15 : 0) +
          (dualLockAligned ? 15 : 0) +
          (sessionWindowOk ? 10 : 0)
      )
    );

    const isInvalidated = hit.keptBroken || hit.status.includes('BROKEN');
    const allCriticalPass = Boolean(
      safetyGuards.ok &&
        optionPlan &&
        !isInvalidated &&
        !chaseBlocked &&
        !ttlExpired &&
        indicatorAligned &&
        wickConfirmed &&
        m15TriggerOk &&
        oiWallClear &&
        sessionWindowOk
    );

    const concurrentCapped = allCriticalPass && confirmedIssuedCount >= MAX_CONCURRENT_PRO_TIPS;
    if (allCriticalPass && !concurrentCapped) {
      confirmedIssuedCount += 1;
    }

    const setupGrade =
      !optionPlan || isInvalidated
        ? 'FILTERED_OUT'
        : allCriticalPass && dualLockAligned && regimeScorePts >= 85
          ? 'A+ DUAL LOCK'
          : allCriticalPass
            ? 'A CONFIRMED'
            : wickConfirmed && oiWallClear
              ? 'B WATCH'
              : 'FILTERED_OUT';

    const eligibilityStatus = !safetyGuards.ok
      ? 'RISK_GUARD_BLOCKED'
      : !optionPlan
        ? useDeltaBandOnly
          ? 'NO_DELTA_LIQUID_OPTION'
          : 'NO_OPTION_IN_70_120_RANGE'
        : isInvalidated
          ? 'GANN_KEPT_BROKEN'
          : chaseBlocked || ttlExpired
            ? 'EXPIRED_OR_TOO_FAR_TO_CHASE'
            : sessionWindow.blocksEntry
              ? 'SESSION_WINDOW_BLOCKED'
              : !oiWallClear
                ? 'OI_WALL_BLOCKED'
                : concurrentCapped
                  ? 'MAX_CONCURRENT_CAP_WATCH'
                  : allCriticalPass
                    ? 'CONFIRMED_PRO_TIP'
                    : 'GANN_ENTRY_WATCH';

    const generatedAt = hit.generatedAt || hit.notedAt || nowIso;
    const generatedTimeIst = hit.generatedTimeIst || formatIstTimestampLabel(generatedAt);
    const validUntilIso = new Date((Date.parse(generatedAt) || Date.now()) + 20 * 60_000).toISOString();
    const candleBatchLabel = hit.candleBatchLabel || formatHourlyBatchLabel(hit.nextCandleTs);

    // Match empirical OOS calibration bucket if available (never claim uncalibrated probabilities)
    const tierKey = setupGrade.startsWith('A+') ? 'TIER_1' : setupGrade.startsWith('A') ? 'TIER_2' : 'TIER_3';
    const calibratedStats = oosCalibration?.byTier?.[tierKey] || null;

    if (optionPlan) {
      const tipSnapshot = {
        symbol: optionPlan.symbol,
        optionType: effectiveSide,
        setupMode,
        entryPrice: optionPlan.entryPrice,
        entryZone: optionPlan.entryZone,
        stopLoss: optionPlan.stopLoss,
        target1: optionPlan.target1,
        target2: optionPlan.target2,
        expiry: optionPlan.expiry,
        lotSize: optionPlan.lotSize,
        delta: optionPlan.delta,
        invalidationSpot: optionPlan.invalidationSpot,
        setupGrade,
        accuracyScorePct: regimeScorePts,
        providedAt: hit.lastProvidedTip?.providedAt || generatedAt,
        providedTimeIst: hit.lastProvidedTip?.providedTimeIst || generatedTimeIst,
      };
      hit.lastProvidedTip = tipSnapshot;
      const storedHitRef = mergedById.get(hit.id);
      if (storedHitRef) storedHitRef.lastProvidedTip = tipSnapshot;
    }

    return {
      id: `tip|${hit.id}`,
      hitId: hit.id,
      sourceType: 'GANN_1H_CONCEPT_V2',
      instrument: hit.instrument,
      peerDeduplicatedCount: hit.peerDeduplicatedCount || 1,
      dateKey: hit.dateKey,
      setupMode,
      touchTimeIst: hit.nextCandleTimeIst,
      generatedAt,
      generatedTimeIst,
      validUntilIso,
      validUntilTimeIst: formatIstTimestampLabel(validUntilIso),
      candleBatchLabel,
      triggerDirectionRule:
        setupMode === 'CONTINUATION'
          ? isBullish
            ? 'BREAKOUT > RESISTANCE → CALL (CE)'
            : 'BREAKDOWN < SUPPORT → PUT (PE)'
          : isBullish
            ? 'LOW TAKEN → CALL (CE)'
            : 'HIGH TAKEN → PUT (PE)',
      gannLevelSatisfied: true,
      gannLevelKept: true,
      direction: isBullish ? 'BUY' : 'SELL',
      optionType: effectiveSide,
      optionContract: optionPlan,
      setupGrade,
      accuracyScorePct: regimeScorePts,
      calibratedBucket: calibratedStats
        ? {
            tier: tierKey,
            sampleSize: calibratedStats.count,
            realizedWinRatePct: calibratedStats.count >= 15 ? calibratedStats.winRatePct : null,
            expectancyR: calibratedStats.count >= 15 ? calibratedStats.netExpectancyR : null,
            note:
              calibratedStats.count >= 15
                ? `Empirical ${tierKey} (n=${calibratedStats.count}): ${calibratedStats.winRatePct}% win, ${calibratedStats.netExpectancyR}R net`
                : `Collecting OOS baseline (${calibratedStats.count}/15 closed trades in ${tierKey})`,
          }
        : null,
      accuracyGates: {
        wickRejectionConfirmed: Boolean(wickConfirmed),
        closeRejected: Boolean(closeRejected),
        wickPct: hit.wickPct ?? null,
        dualLockAligned,
        futOiBuildup,
        m15TriggerOk,
        vwap15m: vwap15mVal != null ? round2(vwap15mVal) : null,
        oiWallClear,
        oiWallBufferPts,
        requiredOiBuffer,
        sessionWindowOk,
        sessionWindowStatus: sessionWindow.status,
        optionLiquidityOk,
        chaseBlocked,
        chaseDriftPts,
        ttlExpired,
        safetyGuardsOk: safetyGuards.ok,
      },
      underlyingTrigger: {
        matchedLevelId: hit.matchedLevelId,
        matchedLevelName: hit.matchedLevelName,
        matchedLevelPrice: hit.matchedLevelPrice,
        prevCandleTimeIst: hit.prevCandleTimeIst,
        prevClose: hit.prevClose,
        nextCandleTs: hit.nextCandleTs,
        nextCandleTimeIst: hit.nextCandleTimeIst,
        candleBatchLabel,
        actualExtremePrice: hit.actualExtremePrice,
        diffPts: hit.diffPts,
        errPct: hit.errPct,
        gannStopLoss: invalidationSpot,
        gannTargets: hit.gannTargets,
        status: hit.status,
      },
      indicatorConfluence: {
        technicalDirection,
        alignedWithGann: indicatorAligned,
        confluenceScorePct: confluenceScore,
        adx15m,
        atr14_15m,
        cprWidthPct,
        regime: isTrendRegime ? 'TREND' : 'RANGE',
        h1Buy: indicators1h.buyCount,
        h1Sell: indicators1h.sellCount,
        m15Buy: indicators15m.buyCount,
        m15Sell: indicators15m.sellCount,
        oiSentiment: optionChain?.oiSentiment || 'NEUTRAL',
        pcr: optionChain?.pcr ?? null,
      },
      eligibilityStatus,
      summary: optionPlan
        ? `[${setupMode} · ${setupGrade}] ${
            isBullish ? 'CALL (CE)' : 'PUT (PE)'
          } | ${hit.instrument} ${candleBatchLabel} @ ${hit.matchedLevelName} (${
            hit.matchedLevelPrice
          }) -> BUY ${optionPlan.symbol} (Delta ${optionPlan.delta}) @ ₹${optionPlan.entryPrice} (SL ₹${
            optionPlan.stopLoss
          }, T1 ₹${optionPlan.target1}, T2 ₹${optionPlan.target2} · Index Inv ${
            optionPlan.invalidationSpot ?? invalidationSpot
          }) · Valid till ${formatIstTimestampLabel(validUntilIso)}`
        : `${hit.instrument} 1H Gann ${
            isBullish ? 'CE' : 'PE'
          } trigger noted (${hit.matchedLevelName} · ${candleBatchLabel}), awaiting eligible NIFTY option strike.`,
    };
  });

  // Build IMMEDIATE EXIT alerts for any of today's generated tips whose kept Gann level broke afterwards
  const liveOptionLookup = new Map();
  for (const row of optionChain?.allStrikes || optionChain?.nearStrikes || []) {
    if (Number(row.ceLtp) > 0) liveOptionLookup.set(`NIFTY ${row.strike} CE`, round2(row.ceLtp));
    if (Number(row.peLtp) > 0) liveOptionLookup.set(`NIFTY ${row.strike} PE`, round2(row.peLtp));
  }
  const todayBrokenHits = todayNoted.filter(
    (h) => h.keptBroken || String(h.status || '').includes('BROKEN')
  );
  const exitedTips = todayBrokenHits.map((hit) => {
    const isBullish = hit.suggestedSide === 'CE';
    const generatedAt = hit.generatedAt || hit.notedAt || nowIso;
    const generatedTimeIst = hit.generatedTimeIst || formatIstTimestampLabel(generatedAt);
    const candleBatchLabel = hit.candleBatchLabel || formatHourlyBatchLabel(hit.nextCandleTs);
    const exitAt = hit.brokenAt || nowIso;
    const exitTimeIst = hit.brokenTimeIst || formatIstTimestampLabel(exitAt);
    const keptExtreme = round2(hit.keptExtreme ?? hit.matchedLevelPrice ?? 0);
    const instLive = hit.instrument === 'NIFTY FUT' ? futEffectivePrice : spotEffectivePrice;
    const brokenByPrice = round2(
      hit.brokenByPrice ?? (instLive > 0 ? instLive : hit.actualExtremePrice ?? keptExtreme)
    );
    const prevContract = hit.lastProvidedTip || null;
    const liveExitLtp = prevContract?.symbol ? liveOptionLookup.get(prevContract.symbol) ?? null : null;
    const pnlPts =
      prevContract?.entryPrice && liveExitLtp != null
        ? round2(liveExitLtp - prevContract.entryPrice)
        : null;
    const pnlPct =
      prevContract?.entryPrice && pnlPts != null
        ? round2((pnlPts / prevContract.entryPrice) * 100)
        : null;

    const exitReason = `IMMEDIATE EXIT: ${hit.instrument} ${
      isBullish ? 'broke below kept Gann Low' : 'broke above kept Gann High'
    } ₹${keptExtreme.toFixed(2)} (reached ₹${brokenByPrice.toFixed(2)}) after ${
      hit.suggestedSide
    } setup was generated at ${generatedTimeIst}. Exit provided tip immediately!`;

    return {
      id: `exit|${hit.id}`,
      hitId: hit.id,
      instrument: hit.instrument,
      dateKey: hit.dateKey,
      optionType: hit.suggestedSide,
      triggerDirectionRule: isBullish ? 'LOW TAKEN → CALL (CE)' : 'HIGH TAKEN → PUT (PE)',
      generatedAt,
      generatedTimeIst,
      candleBatchLabel,
      exitAt,
      exitTimeIst,
      eligibilityStatus: 'IMMEDIATE_EXIT_GANN_BROKEN',
      exitActionLabel: 'IMMEDIATE EXIT · GANN LEVEL BROKEN',
      immediateExitRequired: true,
      tipProvidedBeforeBreak: Boolean(prevContract),
      keptExtreme,
      brokenByPrice,
      matchedLevelId: hit.matchedLevelId,
      matchedLevelName: hit.matchedLevelName,
      matchedLevelPrice: hit.matchedLevelPrice,
      gannStatus: hit.status,
      optionContract: prevContract
        ? {
            ...prevContract,
            exitLtp: liveExitLtp,
            pnlPts,
            pnlPct,
          }
        : null,
      exitReason,
    };
  }).sort((a, b) => (b.tipProvidedBeforeBreak ? 1 : 0) - (a.tipProvidedBeforeBreak ? 1 : 0));

  // Never project standby option tips when no kept 1H Gann recommendation level exists today
  const indicatorWatchSetup = null;
  const activeCandleBatchLabel =
    spotScan.activeCandleBatchLabel || futScan.activeCandleBatchLabel || '—';
  const noTipReason =
    tips.length > 0
      ? null
      : todayBrokenCount > 0
        ? `IMMEDIATE EXIT triggered on ${todayBrokenCount} today 1H Gann hit(s) whose kept High/Low level broke after tip generation — exit immediately.`
        : 'NIFTY Index & NIFTY Future have not kept a 1H Gann recommendation level from the previous candle close today — no option tips projected.';

  return {
    generatedAt: nowIso,
    generatedTimeIst: formatIstTimestampLabel(nowIso),
    activeCandleBatchLabel,
    todayDateKey,
    activeSessionDateKey,
    bandMode: String(bandMode || 'PCT').toUpperCase(),
    tolerancePct,
    useDeltaBandOnly,
    sessionWindow,
    safetyGuards,
    regimeSummary: {
      mode: isTrendRegime ? 'TREND_CONTINUATION_READY' : 'RANGE_REVERSAL_READY',
      adx15m,
      atr14_15m,
      atr14_1h: spotScan.atr14_1h ?? null,
      cprWidthPct,
      vwap15m: vwap15mVal != null ? round2(vwap15mVal) : null,
    },
    gannSatisfiedForTips: tips.length > 0,
    todayBrokenCount,
    exitedTips,
    noTipReason,
    premiumRange: {
      min: EXCLUSIVE_OPTION_MIN_PREMIUM,
      max: EXCLUSIVE_OPTION_MAX_PREMIUM,
    },
    filterRules: [
      {
        id: 'strict_gann_kept_gate',
        label: 'No Tip Unless 1H Gann Level Triggered & Held',
        active: true,
        detail:
          tips.length > 0
            ? `${tips.length} active deduplicated setup(s) · Batch ${activeCandleBatchLabel}`
            : 'Standing by — awaiting 1H Gann setup',
      },
      {
        id: 'band_and_regime',
        label: String(bandMode).toUpperCase() === 'ATR' ? 'ATR-Scaled Gann Band & Regime Split' : 'Strict Gann % Tolerance',
        active: true,
        detail:
          String(bandMode).toUpperCase() === 'ATR'
            ? `±${spotScan.activeBandPts ?? 12} pts (ATR1H ${spotScan.atr14_1h ?? '—'}) · ${isTrendRegime ? 'TREND' : 'RANGE'}`
            : `NIFTY (${spotScan.candleCount} bars) & ${futContractSymbol} (${futScan.candleCount} bars) @ ≤ ${tolerancePct}%`,
      },
      {
        id: 'delta_liquidity_option',
        label: 'Delta/DTE + OI/Spread Option Filter',
        active: true,
        detail: `${optionsPool.cePool.length} CE & ${optionsPool.pePool.length} PE (Lot ${optionsPool.lotSize || '—'})`,
      },
      {
        id: 'wick_close_rejection',
        label: `1H Confirmation & Index-Derived SL`,
        active: true,
        detail: '50% T1 Partial Book + Cost Trail + 120m Time Stop',
      },
      {
        id: 'dual_lock_confluence',
        label: 'Spot/Future Dedupe & Dual-Lock Filter',
        active: true,
        detail: `Max ${MAX_CONCURRENT_PRO_TIPS} open tip · FUT: ${futIndicators1h.bias} · ${futOiBuildup}`,
      },
      {
        id: 'safety_kill_switches',
        label: 'Safety Kill Switches (Stale / Gap / Loss Cap)',
        active: safetyGuards.ok,
        detail: safetyGuards.ok
          ? `Clear (${dailyRealizedR}R today)`
          : `BLOCKED: ${safetyGuards.blocks.join(', ')}`,
      },
      {
        id: 'oi_wall_clearance',
        label: `Volatility-Scaled OI Wall (≥ ${Math.max(MIN_OI_WALL_CLEARANCE_PTS, round2(atr14_15m))} pts)`,
        active: true,
        detail: callWall || putWall ? `Sup ${putWall || '—'} · Res ${callWall || '—'}` : 'OI walls active',
      },
      {
        id: 'session_theta_window',
        label: 'Session & Expiry Theta Window Guard',
        active: true,
        detail: sessionWindow.label,
      },
    ],
    underlying: {
      spot: {
        symbol: 'NIFTY',
        price: spotEffectivePrice,
        vwap15m: vwap15mVal != null ? round2(vwap15mVal) : null,
        scan: spotScan,
      },
      future: {
        symbol: 'NIFTY FUT',
        contractSymbol: futContractSymbol,
        expiry: futExpiry || 'Near Month',
        price: futEffectivePrice,
        openInterest: futOpenInterest,
        oiBuildup: futOiBuildup,
        indicators1h: futIndicators1h,
        scan: futScan,
      },
      vix,
    },
    indicators: {
      technicalDirection,
      bullVotes,
      bearVotes,
      timeframe1h: indicators1h,
      timeframe15m: indicators15m,
      oiSummary: optionChain
        ? {
            expiry: optionChain.expiry,
            pcr: optionChain.pcr,
            oiSentiment: optionChain.oiSentiment,
            support: optionChain.levels?.support ?? null,
            resistance: optionChain.levels?.resistance ?? null,
            maxPain: optionChain.levels?.maxPain ?? null,
          }
        : null,
    },
    optionsPool,
    tips,
    indicatorWatchSetup,
    notedHits: viewCursorIso
      ? allNotedHits.filter((h) => !h.generatedAt || h.generatedAt >= viewCursorIso || h.dateKey === activeSessionDateKey)
      : allNotedHits,
    allNotedCount: allNotedHits.length,
    viewCursorIso,
    oosCalibration,
    regulatoryDisclosure: REGULATORY_DISCLOSURE_TEXT,
    todayNotedCount: todayNoted.length,
    activeHoldingHitsCount: activeTodayHits.length,
  };
}

async function resolveNiftyNearFutureContract(fetchImpl = fetch) {
  if (
    cachedNiftyNearFuture.contract &&
    cachedNiftyNearFuture.expiresAt > Date.now()
  ) {
    return cachedNiftyNearFuture.contract;
  }
  const found = await searchGrowwNearFuture('NIFTY', fetchImpl).catch(() => null);
  if (found?.contractSymbol) {
    cachedNiftyNearFuture = {
      contract: found,
      expiresAt: Date.now() + NEAR_FUTURE_TTL_MS,
    };
  }
  return found;
}

async function fetchGrowwPublicHourlyCandles({
  segment = 'CASH',
  exchange = 'NSE',
  symbol = 'NIFTY',
  days = 7,
  fetchImpl = fetch,
}) {
  const endMs = Date.now();
  const startMs = endMs - days * 24 * 60 * 60 * 1000;
  const url =
    segment === 'FNO'
      ? `https://groww.in/v1/api/stocks_fo_data/v4/charting_service/chart/exchange/${encodeURIComponent(
          exchange
        )}/segment/FNO/${encodeURIComponent(symbol)}?endTimeInMillis=${endMs}&intervalInMinutes=60&startTimeInMillis=${startMs}`
      : `https://groww.in/v1/api/charting_service/v2/chart/exchange/${encodeURIComponent(
          exchange
        )}/segment/CASH/${encodeURIComponent(symbol)}?endTimeInMillis=${endMs}&intervalInMinutes=60&startTimeInMillis=${startMs}`;

  const res = await fetchImpl(url, {
    cache: 'no-store',
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) {
    throw new Error(`Groww ${segment} 1H chart HTTP ${res.status} for ${symbol}`);
  }
  const json = await res.json();
  return normalizeHourlyCandles(json?.candles || []);
}

function formatGrowwDt(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

async function readLedgerStore(dataFile, storeImpl = mongoStore) {
  try {
    const parsed = await storeImpl.readJsonWithFallback(dataFile, docKeyFromFile(dataFile));
    return {
      notedHits: Array.isArray(parsed?.notedHits) ? parsed.notedHits : [],
      deletedHitIds: Array.isArray(parsed?.deletedHitIds) ? parsed.deletedHitIds : [],
      deletedBeforeSec: Number(parsed?.deletedBeforeSec || 0) || null,
      lastPayload: parsed?.lastPayload || null,
      viewCursorIso: parsed?.viewCursorIso || null,
      resetAt: parsed?.resetAt || null,
      updatedAt: parsed?.updatedAt || null,
    };
  } catch {
    return { notedHits: [], deletedHitIds: [], deletedBeforeSec: null, lastPayload: null };
  }
}

async function writeLedgerStore(dataFile, doc, storeImpl = mongoStore) {
  await storeImpl.writeJsonAndSync(dataFile, doc, docKeyFromFile(dataFile));
}

export async function resetExclusiveNiftyLedger({
  dataFile = DEFAULT_EXCLUSIVE_NIFTY_FILE,
  auditFile,
  actor = 'admin',
  reason = 'UI view reset (historical audit & OOS DB preserved)',
  storeImpl = mongoStore,
} = {}) {
  const resolvedAuditFile =
    auditFile ||
    (dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
      ? DEFAULT_EXCLUSIVE_AUDIT_FILE
      : path.join(path.dirname(dataFile), 'exclusive-nifty-audit.json'));

  const cursorRes = await advanceExclusiveViewCursor({
    actor,
    reason,
    auditFile: resolvedAuditFile,
    storeImpl,
  });

  // Preserve historical notedHits in disk ledger and only clear stale cached payload wrapper
  const existing = await readLedgerStore(dataFile, storeImpl);
  lastExclusiveCache = { key: '', timestamp: 0, payload: null };
  await writeLedgerStore(
    dataFile,
    {
      ...existing,
      lastPayload: null,
      viewCursorIso: cursorRes.viewCursorIso,
      resetAt: cursorRes.viewCursorIso,
    },
    storeImpl
  );
  return {
    ok: true,
    resetAt: cursorRes.viewCursorIso,
    viewCursorIso: cursorRes.viewCursorIso,
    preservedAuditEvents: cursorRes.totalAuditEventsPreserved,
  };
}

/**
 * Deletes Exclusive Nifty logs (Noted Hits and/or OOS/Immutable Audit Log) for admin cleanup.
 * Suppresses deleted hit IDs in `deletedHitIds` so historical lookback candles do not
 * immediately re-insert removed entries on the next scan cycle.
 */
export async function deleteExclusiveNiftyLogs({
  scope = 'all',
  hitId = null,
  seqId = null,
  dataFile = DEFAULT_EXCLUSIVE_NIFTY_FILE,
  auditFile,
  oosFile,
  storeImpl = mongoStore,
} = {}) {
  const cleanScope = hitId ? 'noted' : seqId ? 'audit' : String(scope || 'all').toLowerCase();
  const resolvedAuditFile =
    auditFile ||
    (dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
      ? DEFAULT_EXCLUSIVE_AUDIT_FILE
      : path.join(path.dirname(dataFile), 'exclusive-nifty-audit.json'));
  const resolvedOosFile =
    oosFile ||
    (dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
      ? DEFAULT_EXCLUSIVE_OOS_FILE
      : path.join(path.dirname(dataFile), 'exclusive-nifty-oos.json'));

  const nowIso = new Date().toISOString();
  const cutoffSec = Math.floor(Date.now() / 1000);
  let deletedNotedCount = 0;
  let remainingNotedCount = 0;
  let auditResult = { ok: true, deletedCount: 0, remainingCount: 0, viewCursorIso: null };
  let oosResult = { ok: true, deletedCount: 0, remainingCount: 0 };

  const existing = await readLedgerStore(dataFile, storeImpl);
  const prevNoted = Array.isArray(existing.notedHits) ? existing.notedHits : [];
  const prevDeletedIds = new Set(Array.isArray(existing.deletedHitIds) ? existing.deletedHitIds.map(String) : []);
  remainingNotedCount = prevNoted.length;

  if (cleanScope === 'all' || cleanScope === 'noted') {
    if (hitId) {
      const targetId = String(hitId);
      const nextNoted = prevNoted.filter((h) => String(h?.id || '') !== targetId);
      deletedNotedCount = prevNoted.length - nextNoted.length;
      remainingNotedCount = nextNoted.length;
      prevDeletedIds.add(targetId);

      const nextPayload = existing.lastPayload
        ? {
            ...existing.lastPayload,
            notedHits: (existing.lastPayload.notedHits || []).filter(
              (h) => String(h?.id || '') !== targetId
            ),
            tips: (existing.lastPayload.tips || []).filter(
              (t) => String(t?.underlyingTrigger?.id || t?.id || '') !== targetId
            ),
            exitedTips: (existing.lastPayload.exitedTips || []).filter(
              (ex) => String(ex?.underlyingTrigger?.id || ex?.id || '') !== targetId
            ),
          }
        : null;
      if (nextPayload) {
        nextPayload.allNotedCount = nextPayload.notedHits.length;
        nextPayload.todayNotedCount = nextPayload.notedHits.filter(
          (h) => h?.dateKey === nextPayload.todayDateKey
        ).length;
      }

      lastExclusiveCache = { key: '', timestamp: 0, payload: null };
      await writeLedgerStore(
        dataFile,
        {
          ...existing,
          updatedAt: nowIso,
          notedHits: nextNoted,
          deletedHitIds: Array.from(prevDeletedIds).slice(-500),
          lastPayload: nextPayload,
        },
        storeImpl
      );
    } else {
      const payloadNoted = Array.isArray(existing.lastPayload?.notedHits)
        ? existing.lastPayload.notedHits
        : [];
      for (const h of [...prevNoted, ...payloadNoted]) {
        if (h?.id) prevDeletedIds.add(String(h.id));
      }
      deletedNotedCount = prevNoted.length || payloadNoted.length;
      remainingNotedCount = 0;

      const clearAllMode = cleanScope === 'all';
      let nextPayload = null;
      if (existing.lastPayload) {
        nextPayload = {
          ...existing.lastPayload,
          notedHits: [],
          allNotedCount: 0,
          todayNotedCount: 0,
          activeHoldingHitsCount: 0,
          tips: [],
          exitedTips: [],
          ...(clearAllMode
            ? {
                viewCursorIso: null,
                logsClearedAt: nowIso,
                oosCalibration: existing.lastPayload.oosCalibration
                  ? {
                      ...existing.lastPayload.oosCalibration,
                      oosObservationsCount: 0,
                      auditEventsCount: 0,
                      overall: { count: 0, winRatePct: 0, netExpectancyR: 0, profitFactor: 0, totalNetInr: 0 },
                    }
                  : null,
                underlying: existing.lastPayload.underlying
                  ? {
                      ...existing.lastPayload.underlying,
                      spot: existing.lastPayload.underlying.spot
                        ? {
                            ...existing.lastPayload.underlying.spot,
                            scan: existing.lastPayload.underlying.spot.scan
                              ? { ...existing.lastPayload.underlying.spot.scan, transitions: [] }
                              : existing.lastPayload.underlying.spot.scan,
                          }
                        : existing.lastPayload.underlying.spot,
                      future: existing.lastPayload.underlying.future
                        ? {
                            ...existing.lastPayload.underlying.future,
                            scan: existing.lastPayload.underlying.future.scan
                              ? { ...existing.lastPayload.underlying.future.scan, transitions: [] }
                              : existing.lastPayload.underlying.future.scan,
                          }
                        : existing.lastPayload.underlying.future,
                    }
                  : existing.lastPayload.underlying,
              }
            : {}),
        };
      }

      lastExclusiveCache = { key: '', timestamp: 0, payload: null };
      await writeLedgerStore(
        dataFile,
        {
          ...existing,
          updatedAt: nowIso,
          notedHits: [],
          deletedHitIds: Array.from(prevDeletedIds).slice(-500),
          ...(clearAllMode ? { deletedBeforeSec: cutoffSec, viewCursorIso: null } : {}),
          lastPayload: nextPayload,
        },
        storeImpl
      );
    }
  }

  if (cleanScope === 'all' || cleanScope === 'audit') {
    auditResult = await deleteExclusiveAuditLog({
      seqId,
      auditFile: resolvedAuditFile,
      storeImpl,
    });
    if (cleanScope === 'all') {
      oosResult = await clearOosDatabase({
        oosFile: resolvedOosFile,
        storeImpl,
      });
    }
    if (cleanScope === 'audit' && !seqId && existing.lastPayload) {
      lastExclusiveCache = { key: '', timestamp: 0, payload: null };
      await writeLedgerStore(
        dataFile,
        {
          ...existing,
          viewCursorIso: null,
          lastPayload: {
            ...existing.lastPayload,
            viewCursorIso: null,
          },
        },
        storeImpl
      );
    }
  }

  return {
    ok: true,
    scope: cleanScope,
    deletedAt: nowIso,
    deletedBeforeSec: cleanScope === 'all' ? cutoffSec : existing.deletedBeforeSec || null,
    deletedNotedCount,
    remainingNotedCount,
    deletedAuditCount: auditResult.deletedCount ?? 0,
    remainingAuditCount: auditResult.remainingCount ?? 0,
    deletedOosCount: oosResult.deletedCount ?? 0,
    remainingOosCount: oosResult.remainingCount ?? 0,
  };
}

/**
 * Returns a clean structured payload when Exclusive Nifty PRO page is temporarily paused.
 */
export function buildPausedExclusiveNiftyPayload() {
  const now = new Date();
  return {
    paused: true,
    pausedFeature: 'EXCLUSIVE_NIFTY',
    pausedMessage: 'Exclusive Nifty page is temporarily paused until you prompt to start it.',
    generatedAt: now.toISOString(),
    todayDateKey: getIstClock(now).dateKey,
    marketClosed: true,
    source: 'paused',
    tips: [],
    exitedTips: [],
    notedHits: [],
    allNotedCount: 0,
    todayNotedCount: 0,
    activeHoldingHitsCount: 0,
    optionsPool: { cePool: [], pePool: [] },
    underlying: null,
    indicators: null,
    gannSatisfiedForTips: false,
  };
}

/**
 * Generates live Exclusive Nifty PRO payload, persists confirmed tips + noted audit ledger,
 * 15m/Daily candles, India VIX, and Current-Week NIFTY Option Chain, runs V2 Signal & Safety Engine,
 * syncs Origin 5 EOD tracker, and records point-in-time OOS DB observations into MongoDB.
 */
export async function getExclusiveNiftySnapshot({
  force = false,
  tolerancePct = DEFAULT_1H_GANN_TOLERANCE_PCT,
  bandMode = DEFAULT_BAND_MODE,
  useDeltaBandOnly = false,
  days = 5,
  eventCalendarDates = [],
  accessToken = '',
  dataFile = DEFAULT_EXCLUSIVE_NIFTY_FILE,
  fetchImpl = fetch,
  isMarketOpenFn = isNseMarketOpen,
  storeImpl = mongoStore,
} = {}) {
  const cleanTol = Math.min(0.05, Math.max(0.001, Number(tolerancePct) || DEFAULT_1H_GANN_TOLERANCE_PCT));
  const cleanBandMode = String(bandMode || DEFAULT_BAND_MODE).toUpperCase() === 'PCT' ? 'PCT' : 'ATR';
  const cleanDays = Math.min(14, Math.max(2, Number(days) || 5));
  const allowCache = fetchImpl === fetch;
  const marketOpen = Boolean(isMarketOpenFn());
  const cacheKey = `${cleanBandMode}:${cleanTol}:${useDeltaBandOnly}:${cleanDays}:${dataFile}`;
  const nowClock = getIstClock(new Date());
  const cachedIsFreshSession = (cached) =>
    Boolean(
      cached &&
        'gannSatisfiedForTips' in cached &&
        'safetyGuards' in cached &&
        (!nowClock.isWeekday || cached.todayDateKey === nowClock.dateKey)
    );

  if (
    allowCache &&
    !force &&
    lastExclusiveCache.payload &&
    lastExclusiveCache.key === cacheKey &&
    cachedIsFreshSession(lastExclusiveCache.payload) &&
    (!marketOpen || Date.now() - lastExclusiveCache.timestamp < EXCLUSIVE_CACHE_TTL_MS)
  ) {
    return {
      ...lastExclusiveCache.payload,
      ...(marketOpen ? {} : { marketClosed: true, cachedSnapshot: true }),
    };
  }

  if (allowCache && !force && inFlightScans.has(cacheKey)) {
    return inFlightScans.get(cacheKey);
  }

  const job = (async () => {
    const derivedReportFile =
      dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
        ? DEFAULT_TIPS_REPORT_FILE
        : path.join(path.dirname(dataFile), 'tips-eod-report.json');
    const derivedOosFile =
      dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
        ? DEFAULT_EXCLUSIVE_OOS_FILE
        : path.join(path.dirname(dataFile), 'exclusive-nifty-oos.json');
    const derivedAuditFile =
      dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
        ? DEFAULT_EXCLUSIVE_AUDIT_FILE
        : path.join(path.dirname(dataFile), 'exclusive-nifty-audit.json');

    const [ledgerDoc, auditStore, trackerStore] = await Promise.all([
      readLedgerStore(dataFile, storeImpl),
      readExclusiveAuditStore(derivedAuditFile, storeImpl),
      readTrackerStore(derivedReportFile),
    ]);

    // Compute today's realized R from Origin 5 EOD tracker for daily loss kill switch
    const todayItems = (trackerStore?.days?.[nowClock.dateKey]?.items || []).filter(
      (i) => i.origin === 'EXCLUSIVE_NIFTY_PRO' && i.completed
    );
    const dailyRealizedR = round2(
      todayItems.reduce((acc, item) => {
        const entry = Number(item.entryPrice || 0);
        const sl = Number(item.stopLoss || 0);
        const risk = entry > 0 && sl > 0 && entry > sl ? entry - sl : Math.max(5, entry * 0.2);
        return acc + (risk > 0 ? Number(item.pnlPts || 0) / risk : 0);
      }, 0)
    );

    if (
      !force &&
      !marketOpen &&
      ledgerDoc?.lastPayload &&
      ledgerDoc.lastPayload.bandMode === cleanBandMode &&
      ledgerDoc.lastPayload.tolerancePct === cleanTol &&
      cachedIsFreshSession(ledgerDoc.lastPayload)
    ) {
      const next = {
        ...ledgerDoc.lastPayload,
        viewCursorIso: auditStore.viewCursorIso || ledgerDoc.lastPayload.viewCursorIso || null,
        marketClosed: true,
        cachedSnapshot: true,
      };
      if (allowCache) {
        lastExclusiveCache = { key: cacheKey, timestamp: Date.now(), payload: next };
      }
      return next;
    }

    const nearFut = await resolveNiftyNearFutureContract(fetchImpl);
    const futSymbol = nearFut?.contractSymbol || 'NIFTYFUT';
    const futExchange = nearFut?.exchange || 'NSE';

    const now = new Date();
    const startDt = new Date(now.getTime() - cleanDays * 24 * 60 * 60 * 1000);

    const [
      spot1hGrowwS,
      fut1hGrowwS,
      spot15mS,
      spotDailyS,
      vixS,
      ocS,
      tvSpotS,
      futLiveS,
    ] = await Promise.allSettled([
      fetchGrowwPublicHourlyCandles({
        segment: 'CASH',
        exchange: 'NSE',
        symbol: 'NIFTY',
        days: cleanDays,
        fetchImpl,
      }),
      nearFut?.contractSymbol
        ? fetchGrowwPublicHourlyCandles({
            segment: 'FNO',
            exchange: futExchange,
            symbol: nearFut.contractSymbol,
            days: cleanDays,
            fetchImpl,
          })
        : Promise.resolve([]),
      fetchPublicMarketChart({ tradingSymbol: 'NIFTY', exchange: 'NSE', intervalInMinutes: 15 }, fetchImpl),
      fetchPublicMarketChart({ tradingSymbol: 'NIFTY', exchange: 'NSE', intervalInMinutes: 1440 }, fetchImpl),
      fetchIndiaVix(fetchImpl),
      getOptionChainForInstrument({
        symbol: 'NIFTY',
        label: 'NIFTY 50',
        exchange: 'NSE',
        publicSlug: 'nifty',
        stepHint: 50,
        accessToken,
        fetchImpl,
      }),
      fetchTradingViewTickers([{ symbol: 'NIFTY', ticker: 'NSE:NIFTY' }], fetchImpl),
      nearFut?.contractSymbol
        ? fetchGrowwFnoLiveQuote(nearFut.contractSymbol, fetchImpl, futExchange)
        : Promise.resolve(null),
    ]);

    let spotCandles1h = spot1hGrowwS.status === 'fulfilled' ? spot1hGrowwS.value : [];
    let futCandles1h = fut1hGrowwS.status === 'fulfilled' ? fut1hGrowwS.value : [];

    // Trade API / Yahoo fallbacks if Groww public chart endpoints are unavailable
    if (spotCandles1h.length < 2) {
      if (accessToken) {
        try {
          const res = await fetchHistoricalCandles(
            accessToken,
            {
              exchange: 'NSE',
              segment: 'CASH',
              tradingSymbol: 'NIFTY',
              startTime: formatGrowwDt(startDt),
              endTime: formatGrowwDt(now),
              intervalInMinutes: 60,
            },
            fetchImpl
          );
          spotCandles1h = normalizeHourlyCandles(res?.payload?.candles || []);
        } catch {
          // Fall through to Yahoo 60m fallback
        }
      }
      if (spotCandles1h.length < 2) {
        const yRes = await fetchPublicMarketChart(
          { tradingSymbol: 'NIFTY', exchange: 'NSE', intervalInMinutes: 60 },
          fetchImpl
        ).catch(() => null);
        if (yRes?.candles?.length) {
          spotCandles1h = normalizeHourlyCandles(yRes.candles);
        }
      }
    }

    if (futCandles1h.length < 2 && accessToken && nearFut?.contractSymbol) {
      try {
        const res = await fetchHistoricalCandles(
          accessToken,
          {
            exchange: futExchange,
            segment: 'FNO',
            tradingSymbol: nearFut.contractSymbol,
            startTime: formatGrowwDt(startDt),
            endTime: formatGrowwDt(now),
            intervalInMinutes: 60,
          },
          fetchImpl
        );
        futCandles1h = normalizeHourlyCandles(res?.payload?.candles || []);
      } catch {
        // Leave empty gracefully if upstream FNO historical is unreachable
      }
    }

    const spot15mData = spot15mS.status === 'fulfilled' ? spot15mS.value : null;
    const spotDailyData = spotDailyS.status === 'fulfilled' ? spotDailyS.value : null;
    const vixData = vixS.status === 'fulfilled' ? vixS.value : null;
    const ocData = ocS.status === 'fulfilled' ? ocS.value : null;
    const tvSpot = tvSpotS.status === 'fulfilled' ? tvSpotS.value?.[0] || null : null;
    const futQuote = futLiveS.status === 'fulfilled' ? futLiveS.value || null : null;

    const spotLivePrice = Number(
      tvSpot?.ltp ||
        spot15mData?.quote?.last_price ||
        ocData?.spotPrice ||
        (spotCandles1h.length ? spotCandles1h[spotCandles1h.length - 1][4] : 0)
    );
    const futLivePrice = Number(
      futQuote?.ltp ||
        futQuote?.close ||
        (futCandles1h.length ? futCandles1h[futCandles1h.length - 1][4] : 0)
    );

    const oosCalibration = await evaluateOosCalibration({
      reportDays: trackerStore?.days || {},
      oosFile: derivedOosFile,
      auditFile: derivedAuditFile,
      storeImpl,
    }).catch(() => null);

    const payload = buildExclusiveNiftyAnalysis({
      spotCandles1h,
      spotCandles15m: spot15mData?.candles || [],
      spotCandlesDaily: spotDailyData?.candles || [],
      spotLivePrice,
      futCandles1h,
      futContractSymbol: futSymbol,
      futExpiry: nearFut?.expiry || 'Near Month',
      futLivePrice,
      futOpenInterest: Number(futQuote?.openInterest ?? 0) || null,
      futPrevOpenInterest: Number(futQuote?.prevOpenInterest ?? 0) || null,
      futDayChange:
        futQuote?.dayChange != null ? Number(futQuote.dayChange) : null,
      vix: vixData,
      optionChain: ocData,
      tolerancePct: cleanTol,
      bandMode: cleanBandMode,
      useDeltaBandOnly,
      storedLedger: ledgerDoc.notedHits,
      deletedHitIds: ledgerDoc.deletedHitIds || [],
      deletedBeforeSec: ledgerDoc.deletedBeforeSec || null,
      dailyRealizedR,
      eventCalendarDates,
      marketOpen,
      viewCursorIso: auditStore.viewCursorIso || null,
      oosCalibration,
    });

    try {
      await recordAndFollowExclusiveTips({
        tips: payload.tips,
        exitedTips: payload.exitedTips,
        optionChain: ocData,
        reportFile: derivedReportFile,
      });
    } catch {
      // Non-fatal EOD tracker sync
    }

    try {
      await recordOosMarketObservation({
        analysisPayload: payload,
        optionChain: ocData,
        regimeMeta: payload.regimeSummary,
        oosFile: derivedOosFile,
        storeImpl,
      });
    } catch {
      // Non-fatal OOS DB collector sync
    }

    await writeLedgerStore(
      dataFile,
      {
        updatedAt: payload.generatedAt,
        notedHits: payload.notedHits,
        deletedHitIds: ledgerDoc.deletedHitIds || [],
        deletedBeforeSec: ledgerDoc.deletedBeforeSec || null,
        lastPayload: payload,
      },
      storeImpl
    );

    if (allowCache) {
      lastExclusiveCache = { key: cacheKey, timestamp: Date.now(), payload };
    }
    return payload;
  })().finally(() => {
    inFlightScans.delete(cacheKey);
  });

  if (allowCache) {
    inFlightScans.set(cacheKey, job);
  }
  return job;
}

/**
 * Background scheduler keeping the 1H Gann Sq 9 NIFTY & NIFTY FUT scanner synced
 * automatically during market hours without colliding with heavy equity scans.
 */
export function startExclusiveNiftyScheduler({
  getAccessToken = () => '',
  dataFile = DEFAULT_EXCLUSIVE_NIFTY_FILE,
  startupDelayMs = 32_000,
  intervalMs = 120_000,
  paused = false,
  isMarketOpenFn = isNseMarketOpen,
  fetchImpl = fetch,
  storeImpl = mongoStore,
} = {}) {
  let enabled = !paused;

  async function executeTick() {
    if (!enabled) return null;
    try {
      const marketOpen = Boolean(isMarketOpenFn());
      if (!marketOpen) {
        const ledger = await readLedgerStore(dataFile, storeImpl);
        if (ledger?.lastPayload) return null;
      }
      return await getExclusiveNiftySnapshot({
        force: true,
        accessToken: typeof getAccessToken === 'function' ? getAccessToken() : '',
        dataFile,
        fetchImpl,
        isMarketOpenFn,
        storeImpl,
      });
    } catch {
      return null;
    }
  }

  const tick = createNonDropTick(executeTick, { isEnabledFn: () => enabled });

  const startupTimer = !paused && startupDelayMs > 0 ? setTimeout(() => void tick(), startupDelayMs) : null;
  startupTimer?.unref?.();
  const intervalTimer = !paused && intervalMs > 0 ? setInterval(() => void tick(), intervalMs) : null;
  intervalTimer?.unref?.();

  return {
    tick,
    stop() {
      enabled = false;
      if (startupTimer) clearTimeout(startupTimer);
      if (intervalTimer) clearInterval(intervalTimer);
    },
  };
}
