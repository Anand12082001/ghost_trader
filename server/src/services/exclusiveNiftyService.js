import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { calculateGannSquareOf9 } from './gannSq9Service.js';
import { fetchHistoricalCandles } from './growwClient.js';
import { getIstClock, isNseMarketOpen } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import { getOptionChainForInstrument } from './optionChainService.js';
import {
  DEFAULT_TIPS_REPORT_FILE,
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
export const MIN_OI_WALL_CLEARANCE_PTS = 40;
export const MIN_1H_WICK_REJECTION_PCT = 15;
const EXCLUSIVE_CACHE_TTL_MS = 15_000;
const NEAR_FUTURE_TTL_MS = 15 * 60_000;

export function evaluateSessionWindowFilter({ nowIso = new Date().toISOString(), expiry = '' } = {}) {
  const dateObj = new Date(nowIso);
  const clock = getIstClock(Number.isNaN(dateObj.getTime()) ? new Date() : dateObj);
  const mins = clock.hour * 60 + clock.minute;
  const isExpiryDay = Boolean(expiry && expiry === clock.dateKey);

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

function findBestLevelForExtreme(extremePrice, levels = []) {
  let best = null;
  for (const lvl of levels) {
    if (!(lvl.price > 0) || !(extremePrice > 0)) continue;
    const diff = Math.abs(extremePrice - lvl.price);
    const errPct = (diff / lvl.price) * 100;
    if (!best || errPct < best.errPct) {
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
 * For each pair `(beforeCandle -> nextCandle)`:
 * - Compute Gann Sq 9 recommended levels strictly from `beforeCandle.close`
 * - Compare `nextCandle.high` vs `R0..R4` and `nextCandle.low` vs `S0..S4`
 * - Flag any accurate hit within `tolerancePct` and track whether later candles broke the kept H/L.
 */
export function scanHourlyGannTransitions({
  instrument = 'NIFTY',
  displayName = 'NIFTY 50 Index',
  contractSymbol = 'NIFTY',
  candles = [],
  liveLtp = 0,
  tolerancePct = DEFAULT_1H_GANN_TOLERANCE_PCT,
  maxLookbackPairs = 40,
} = {}) {
  const normalized = normalizeHourlyCandles(candles);
  if (normalized.length < 2) {
    return {
      instrument,
      displayName,
      contractSymbol,
      candleCount: normalized.length,
      latestSetup: null,
      transitions: [],
      notedHits: [],
    };
  }

  const startIdx = Math.max(1, normalized.length - maxLookbackPairs);
  const transitions = [];
  const notedHits = [];

  for (let i = startIdx; i < normalized.length; i += 1) {
    const prev = normalized[i - 1];
    const next = normalized[i];
    const prevIst = getIstPartsFromSec(prev[0]);
    const nextIst = getIstPartsFromSec(next[0]);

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
    const bestHighMatch = findBestLevelForExtreme(nextHigh, resLevels);
    const bestLowMatch = findBestLevelForExtreme(nextLow, supLevels);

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
    const highAccurate = Boolean(bestHighMatch && bestHighMatch.errPct <= tolerancePct + 1e-9);
    const lowAccurate = Boolean(bestLowMatch && bestLowMatch.errPct <= tolerancePct + 1e-9);

    const baseTransition = {
      instrument,
      displayName,
      contractSymbol,
      prevCandleTs: prev[0],
      prevCandleTimeIst: prevIst.label,
      prevDateKey: prevIst.dateKey,
      prevClose,
      nextCandleTs: next[0],
      nextCandleTimeIst: nextIst.label,
      nextDateKey: nextIst.dateKey,
      candleBatchLabel: formatHourlyBatchLabel(next[0]),
      nextOpen: round2(next[1]),
      nextHigh,
      nextLow,
      nextClose,
      isCurrentCandle: isLatestPair,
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
      const keptBroken = maxAfterHigh > nextHigh;
      const closeRejected = nextClose <= bestHighMatch.price;
      const wickRejectionConfirmed = closeRejected && upperWickPct >= MIN_1H_WICK_REJECTION_PCT;
      const targets = gann.sellTargets;
      const targetsHit = [];
      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        if (minAfterLow <= targets[tIdx]) targetsHit.push(`T${tIdx + 1}`);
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
        actualExtremePrice: nextHigh,
        diffPts: bestHighMatch.diff,
        errPct: bestHighMatch.errPct,
        gannStopLoss: gann.sellStopLoss,
        gannTargets: targets,
        keptExtreme: nextHigh,
        keptBroken,
        brokenByPrice: keptBroken ? round2(maxAfterHigh) : null,
        targetsHit,
        status,
        noteReason: `${instrument} 1H (${nextIst.label}) High ${nextHigh.toFixed(
          2
        )} matched ${bestHighMatch.name} ${bestHighMatch.price.toFixed(2)} (from prior 1H Close ${prevClose.toFixed(
          2
        )}, Err ${bestHighMatch.errPct.toFixed(4)}%)`,
      });
    }

    if (lowAccurate && bestLowMatch) {
      const keptBroken = minAfterLow < nextLow;
      const closeRejected = nextClose >= bestLowMatch.price;
      const wickRejectionConfirmed = closeRejected && lowerWickPct >= MIN_1H_WICK_REJECTION_PCT;
      const targets = gann.buyTargets;
      const targetsHit = [];
      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        if (maxAfterHigh >= targets[tIdx]) targetsHit.push(`T${tIdx + 1}`);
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
        actualExtremePrice: nextLow,
        diffPts: bestLowMatch.diff,
        errPct: bestLowMatch.errPct,
        gannStopLoss: gann.buyStopLoss,
        gannTargets: targets,
        keptExtreme: nextLow,
        keptBroken,
        brokenByPrice: keptBroken ? round2(minAfterLow) : null,
        targetsHit,
        status,
        noteReason: `${instrument} 1H (${nextIst.label}) Low ${nextLow.toFixed(
          2
        )} matched ${bestLowMatch.name} ${bestLowMatch.price.toFixed(2)} (from prior 1H Close ${prevClose.toFixed(
          2
        )}, Err ${bestLowMatch.errPct.toFixed(4)}%)`,
      });
    }
  }

  const latestTransition = transitions[transitions.length - 1] || null;
  // Also compute live next-hour Gann map anchored on the CURRENT 1H candle's close/latest price
  const currentBar = normalized[normalized.length - 1];
  const currentBarIst = getIstPartsFromSec(currentBar[0]);
  const liveAnchor = round2(liveLtp > 0 ? liveLtp : currentBar[4]);

  return {
    instrument,
    displayName,
    contractSymbol,
    candleCount: normalized.length,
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

/**
 * Selects eligible NIFTY current-week option contracts strictly within `minPremium..maxPremium` (₹70–₹120).
 * Never picks strikes priced outside `[minPremium, maxPremium]`.
 */
export function selectExclusiveNiftyOptions(
  optionChain,
  { minPremium = EXCLUSIVE_OPTION_MIN_PREMIUM, maxPremium = EXCLUSIVE_OPTION_MAX_PREMIUM } = {}
) {
  const spotPrice = Number(optionChain?.spotPrice || 0);
  const lotSize = Number(optionChain?.lotSize || 65);
  const expiry = optionChain?.expiry || 'Current Week';
  const allStrikes = Array.isArray(optionChain?.allStrikes)
    ? optionChain.allStrikes
    : Array.isArray(optionChain?.nearStrikes)
      ? optionChain.nearStrikes
      : [];

  const targetSweetSpot = (minPremium + maxPremium) / 2; // ₹95 sweet-spot inside ₹70–₹120 band

  const buildOptionEntry = (row, side) => {
    const ltp = round2(side === 'CE' ? row.ceLtp : row.peLtp);
    if (!Number.isFinite(ltp) || ltp < minPremium || ltp > maxPremium) {
      return null;
    }
    const oi = Number((side === 'CE' ? row.ceOi : row.peOi) ?? 0);
    const prevOi = Number((side === 'CE' ? row.cePrevOi : row.pePrevOi) ?? oi);
    const volume = Number((side === 'CE' ? row.ceVol : row.peVol) ?? 0);
    const iv = side === 'CE' ? row.ceIv ?? null : row.peIv ?? null;
    const distFromSweetSpot = Math.abs(ltp - targetSweetSpot);
    const atmDist = spotPrice > 0 ? Math.abs(Number(row.strike) - spotPrice) : 0;

    const liquidityOk = Boolean(oi > 0 || volume > 0);
    const atmProximityOk = spotPrice > 0 ? atmDist <= 300 : true;

    return {
      symbol: `NIFTY ${row.strike} ${side}`,
      underlying: 'NIFTY',
      expiry,
      strike: Number(row.strike),
      optionType: side,
      ltp,
      oi,
      oiChange: oi - prevOi,
      volume,
      iv,
      lotSize,
      capitalPerLot: round2(ltp * lotSize),
      distFromSweetSpot: round2(distFromSweetSpot),
      atmDist: round2(atmDist),
      liquidityOk,
      atmProximityOk,
    };
  };

  const sortPool = (a, b) => {
    if (a.liquidityOk !== b.liquidityOk) return a.liquidityOk ? -1 : 1;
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
    expiryDates: Array.isArray(optionChain?.expiryDates) ? optionChain.expiryDates : [expiry],
    lotSize,
    spotPrice,
    minPremium,
    maxPremium,
    cePool,
    pePool,
    recommendedCe: cePool[0] || null,
    recommendedPe: pePool[0] || null,
  };
}

/**
 * Computes Risk/Reward Entry, Stop Loss, Targets & Capital for an eligible ₹70–₹120 option tip.
 */
export function buildOptionTipPlan(
  contract,
  { minPremium = 70, maxPremium = 120, underlyingStopLoss = null } = {}
) {
  if (!contract || !(contract.ltp >= minPremium && contract.ltp <= maxPremium)) {
    return null;
  }
  const entryPrice = round2(contract.ltp);
  const entryLow = round2(Math.max(minPremium, entryPrice * 0.96));
  const entryHigh = round2(Math.min(maxPremium, entryPrice * 1.03));
  // Wider -28% catastrophe option floor prevents normal weekly theta whipsaws; pair with underlying Gann SL
  const stopLoss = round2(Math.max(15, entryPrice * 0.72));
  const risk = Math.max(1, entryPrice - stopLoss);
  const target1 = round2(entryPrice + risk * 1.15);
  const target2 = round2(entryPrice + risk * 2.15);

  return {
    ...contract,
    entryPrice,
    entryLow,
    entryHigh,
    entryZone: `₹${entryLow.toFixed(2)} – ₹${entryHigh.toFixed(2)}`,
    stopLoss,
    target1,
    target2,
    riskReward: `1 : ${round2((target2 - entryPrice) / risk)}`,
    breakevenTrailTrigger: target1,
    underlyingStopLoss: underlyingStopLoss != null ? round2(underlyingStopLoss) : null,
    trailRule: `Trail SL to Cost ₹${entryPrice.toFixed(2)} once T1 ₹${target1.toFixed(2)} hits; exit on 15m close beyond Gann SL`,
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

/**
 * Combines 1H Indicators, 15m Indicators, Futures Indicators, Option Chain OI & 1H Gann Hits
 * into structured Exclusive Nifty Option Tips (₹70–₹120 current week only).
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
  storedLedger = [],
  nowIso = new Date().toISOString(),
} = {}) {
  const nowClock = getIstClock(new Date(nowIso));
  const todayDateKey = nowClock.dateKey;

  const spotEffectivePrice = round2(
    spotLivePrice || (spotCandles1h.length ? spotCandles1h[spotCandles1h.length - 1][4] : 0)
  );
  const futEffectivePrice = round2(
    futLivePrice || (futCandles1h.length ? futCandles1h[futCandles1h.length - 1][4] : 0)
  );

  const spotNormalized1h = normalizeHourlyCandles(spotCandles1h);
  const futNormalized1h = normalizeHourlyCandles(futCandles1h);

  // 1) Scan both NIFTY Index & NIFTY Future across every 1-hour candle
  const spotScan = scanHourlyGannTransitions({
    instrument: 'NIFTY',
    displayName: 'NIFTY 50 Index',
    contractSymbol: 'NIFTY',
    candles: spotNormalized1h,
    liveLtp: spotEffectivePrice,
    tolerancePct,
  });

  const futScan = scanHourlyGannTransitions({
    instrument: 'NIFTY FUT',
    displayName: 'NIFTY Near Future',
    contractSymbol: futContractSymbol,
    candles: futNormalized1h,
    liveLtp: futEffectivePrice,
    tolerancePct,
  });

  // Merge freshly computed 1H hits with persisted ledger (deduped by id, reconciling live H/L breaks)
  const freshById = new Map();
  for (const fresh of [...spotScan.notedHits, ...futScan.notedHits]) {
    freshById.set(fresh.id, fresh);
  }
  const mergedById = new Map();
  for (const prev of Array.isArray(storedLedger) ? storedLedger : []) {
    if (!prev?.id) continue;
    const copy = { ...prev };
    // If an earlier intrabar or prior hit dropped out of fresh hits, verify whether later price broke its kept extreme
    if (!freshById.has(copy.id) && !copy.keptBroken) {
      const candlesForInst = copy.instrument === 'NIFTY FUT' ? futNormalized1h : spotNormalized1h;
      const liveForInst = copy.instrument === 'NIFTY FUT' ? futEffectivePrice : spotEffectivePrice;
      const relevantBars = candlesForInst.filter((c) => Number(c[0]) >= Number(copy.nextCandleTs || 0));
      const keptExtreme = Number(copy.keptExtreme || 0);
      if (copy.matchType === 'HIGH_AT_RESISTANCE' && keptExtreme > 0) {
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
      } else if (copy.matchType === 'LOW_AT_SUPPORT' && keptExtreme > 0) {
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
    .filter((hit) => Number(hit?.errPct ?? Infinity) <= tolerancePct + 1e-9)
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

  const sorted15m = dedupeAndSortCandles(spotCandles15m);
  const indicators15m = evaluateNifty10Indicators({
    intradayCandles: sorted15m,
    dailyCandles: spotCandlesDaily,
    livePrice: spotEffectivePrice,
    vix,
    timeframeLabel: '15m',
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

  // 3) Current-Week NIFTY Option Selection strictly in ₹70 – ₹120 & Session Window Filter
  const optionsPool = selectExclusiveNiftyOptions(optionChain);
  const sessionWindow = evaluateSessionWindowFilter({ nowIso, expiry: optionsPool.expiry });

  const callWall = Number(optionChain?.levels?.resistance ?? 0);
  const putWall = Number(optionChain?.levels?.support ?? 0);

  // 4) Strict Gate: ONLY project option tips when TODAY has an unbroken 1H Gann Sq 9 hit on NIFTY or NIFTY FUT
  const latestCandleDateKey =
    [spotScan.latestCandleDateKey, futScan.latestCandleDateKey].filter(Boolean).sort().pop() || '';
  const activeSessionDateKey = nowClock.isWeekday ? todayDateKey : latestCandleDateKey || todayDateKey;
  const todayNoted = allNotedHits.filter((h) => h.dateKey === activeSessionDateKey);
  const activeTodayHits = todayNoted
    .filter((h) => !h.keptBroken && !String(h.status || '').includes('BROKEN'))
    .slice(0, 8);
  const todayBrokenCount = todayNoted.filter(
    (h) => h.keptBroken || String(h.status || '').includes('BROKEN')
  ).length;

  const tips = activeTodayHits.map((hit) => {
    const isBullish = hit.suggestedSide === 'CE';
    const rawPoolPick = isBullish ? optionsPool.recommendedCe : optionsPool.recommendedPe;
    const optionPlan = rawPoolPick
      ? buildOptionTipPlan(rawPoolPick, { underlyingStopLoss: hit.gannStopLoss })
      : null;
    const indicatorAligned =
      (isBullish && technicalDirection === 'BULLISH') ||
      (!isBullish && technicalDirection === 'BEARISH');
    const confluenceScore = isBullish
      ? Math.round(((indicators1h.buyCount + indicators15m.buyCount) / 20) * 100)
      : Math.round(((indicators1h.sellCount + indicators15m.sellCount) / 20) * 100);

    // Gate 1: 1H Candle Wick Rejection & Close confirmation
    let wickConfirmed = hit.wickRejectionConfirmed;
    let closeRejected = hit.closeRejected;
    if (wickConfirmed == null) {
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

    // Gate 2: Dual-Lock Spot + Futures Confluence
    const peerHits = hit.instrument === 'NIFTY' ? futScan.notedHits : spotScan.notedHits;
    const peerSameDirHit = peerHits.some(
      (ph) =>
        ph.suggestedSide === hit.suggestedSide &&
        !ph.keptBroken &&
        Math.abs(Number(ph.nextCandleTs || 0) - Number(hit.nextCandleTs || 0)) <= 7200
    );
    const peerOppositeActive = peerHits.some(
      (ph) =>
        ph.suggestedSide !== hit.suggestedSide &&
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

    // Gate 3: 15m VWAP + Candle confirmation
    const m15TriggerOk = isBullish ? m15BullTriggerOk : m15BearTriggerOk;

    // Gate 4: OI Wall Clearance (>= 40 pts headroom before opposite OI wall)
    let oiWallBufferPts = null;
    let oiWallClear = true;
    if (isBullish && callWall > spotEffectivePrice) {
      oiWallBufferPts = round2(callWall - spotEffectivePrice);
      oiWallClear = oiWallBufferPts >= MIN_OI_WALL_CLEARANCE_PTS;
    } else if (!isBullish && putWall > 0 && putWall < spotEffectivePrice) {
      oiWallBufferPts = round2(spotEffectivePrice - putWall);
      oiWallClear = oiWallBufferPts >= MIN_OI_WALL_CLEARANCE_PTS;
    }

    // Gate 5: Intraday Session & Expiry Theta Window
    const sessionWindowOk =
      !sessionWindow.blocksEntry && (sessionWindow.status !== 'MIDDAY_CHOP' || dualLockAligned);

    // Gate 6: Premium & Liquidity gate
    const optionLiquidityOk = Boolean(optionPlan && optionPlan.liquidityOk !== false);

    const accuracyScorePct = Math.max(
      0,
      Math.min(
        100,
        (wickConfirmed ? 20 : closeRejected ? 10 : 0) +
          (indicatorAligned ? 20 : 0) +
          (m15TriggerOk ? 15 : 0) +
          (oiWallClear ? 15 : 0) +
          (dualLockAligned ? 15 : 0) +
          (sessionWindowOk ? 15 : Math.max(0, 15 - sessionWindow.penaltyPts))
      )
    );

    const isInvalidated = hit.keptBroken || hit.status.includes('BROKEN');
    const allCriticalPass = Boolean(
      optionPlan &&
        !isInvalidated &&
        indicatorAligned &&
        wickConfirmed &&
        m15TriggerOk &&
        oiWallClear &&
        sessionWindowOk
    );

    const setupGrade =
      !optionPlan || isInvalidated
        ? 'FILTERED_OUT'
        : allCriticalPass && dualLockAligned && accuracyScorePct >= 85
          ? 'A+ DUAL LOCK'
          : allCriticalPass
            ? 'A CONFIRMED'
            : wickConfirmed && oiWallClear
              ? 'B WATCH'
              : 'FILTERED_OUT';

    const eligibilityStatus = !optionPlan
      ? 'NO_OPTION_IN_70_120_RANGE'
      : isInvalidated
        ? 'GANN_KEPT_BROKEN'
        : sessionWindow.blocksEntry
          ? 'SESSION_WINDOW_BLOCKED'
          : !oiWallClear
            ? 'OI_WALL_BLOCKED'
            : allCriticalPass
              ? 'CONFIRMED_PRO_TIP'
              : 'GANN_ENTRY_WATCH';

    const generatedAt = hit.generatedAt || hit.notedAt || nowIso;
    const generatedTimeIst = hit.generatedTimeIst || formatIstTimestampLabel(generatedAt);
    const candleBatchLabel = hit.candleBatchLabel || formatHourlyBatchLabel(hit.nextCandleTs);

    if (optionPlan) {
      hit.lastProvidedTip = {
        symbol: optionPlan.symbol,
        optionType: hit.suggestedSide,
        entryPrice: optionPlan.entryPrice,
        entryZone: optionPlan.entryZone,
        stopLoss: optionPlan.stopLoss,
        target1: optionPlan.target1,
        target2: optionPlan.target2,
        expiry: optionPlan.expiry,
        lotSize: optionPlan.lotSize,
        setupGrade,
        accuracyScorePct,
        providedAt: hit.lastProvidedTip?.providedAt || generatedAt,
        providedTimeIst: hit.lastProvidedTip?.providedTimeIst || generatedTimeIst,
      };
    }

    return {
      id: `tip|${hit.id}`,
      hitId: hit.id,
      sourceType: 'GANN_1H_CONCEPT',
      instrument: hit.instrument,
      dateKey: hit.dateKey,
      generatedAt,
      generatedTimeIst,
      candleBatchLabel,
      triggerDirectionRule: isBullish ? 'LOW TAKEN → CALL (CE)' : 'HIGH TAKEN → PUT (PE)',
      gannLevelSatisfied: true,
      gannLevelKept: true,
      direction: isBullish ? 'BUY' : 'SELL',
      optionType: hit.suggestedSide,
      optionContract: optionPlan,
      setupGrade,
      accuracyScorePct,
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
        sessionWindowOk,
        sessionWindowStatus: sessionWindow.status,
        optionLiquidityOk,
      },
      underlyingTrigger: {
        matchedLevelId: hit.matchedLevelId,
        matchedLevelName: hit.matchedLevelName,
        matchedLevelPrice: hit.matchedLevelPrice,
        prevCandleTimeIst: hit.prevCandleTimeIst,
        prevClose: hit.prevClose,
        nextCandleTimeIst: hit.nextCandleTimeIst,
        candleBatchLabel,
        actualExtremePrice: hit.actualExtremePrice,
        diffPts: hit.diffPts,
        errPct: hit.errPct,
        gannStopLoss: hit.gannStopLoss,
        gannTargets: hit.gannTargets,
        status: hit.status,
      },
      indicatorConfluence: {
        technicalDirection,
        alignedWithGann: indicatorAligned,
        confluenceScorePct: confluenceScore,
        h1Buy: indicators1h.buyCount,
        h1Sell: indicators1h.sellCount,
        m15Buy: indicators15m.buyCount,
        m15Sell: indicators15m.sellCount,
        oiSentiment: optionChain?.oiSentiment || 'NEUTRAL',
        pcr: optionChain?.pcr ?? null,
      },
      eligibilityStatus,
      summary: optionPlan
        ? `[${setupGrade} · ${accuracyScorePct}%] ${
            isBullish ? 'LOW TAKEN → CALL (CE)' : 'HIGH TAKEN → PUT (PE)'
          } | ${hit.instrument} ${candleBatchLabel} matched ${hit.matchedLevelName} (${
            hit.matchedLevelPrice
          }) -> BUY ${optionPlan.symbol} @ ₹${optionPlan.entryPrice} (SL ₹${
            optionPlan.stopLoss
          }, T1 ₹${optionPlan.target1}, T2 ₹${optionPlan.target2} · Gann SL ${
            hit.gannStopLoss
          }) · Generated ${generatedTimeIst}`
        : `${hit.instrument} 1H Gann ${
            isBullish ? 'LOW TAKEN → CE' : 'HIGH TAKEN → PE'
          } trigger noted (${hit.matchedLevelName} · ${candleBatchLabel}), awaiting a NIFTY current-week ${
            hit.suggestedSide
          } strike in ₹70–₹120.`,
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
  });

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
    tolerancePct,
    sessionWindow,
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
        label: 'No Tip Unless 1H Gann Level Kept (Low→CE · High→PE)',
        active: true,
        detail:
          tips.length > 0
            ? `${tips.length} active unbroken tip(s) · Batch ${activeCandleBatchLabel}`
            : 'Standing by — awaiting kept 1H Gann level',
      },
      {
        id: 'current_week_expiry',
        label: 'NIFTY Current Week Expiry Only',
        active: true,
        detail: `Expiry ${optionsPool.expiry}`,
      },
      {
        id: 'premium_band',
        label: 'Option Premium Strictly ₹70 – ₹120',
        active: true,
        detail: `${optionsPool.cePool.length} CE & ${optionsPool.pePool.length} PE eligible`,
      },
      {
        id: 'dual_1h_gann_scan',
        label: 'Dual 1H Gann Sq 9 Scan (NIFTY Index + Future)',
        active: true,
        detail: `NIFTY (${spotScan.candleCount} bars) & ${futContractSymbol} (${futScan.candleCount} bars) @ ≤ ${tolerancePct}%`,
      },
      {
        id: 'wick_close_rejection',
        label: `1H Wick Rejection (≥ ${MIN_1H_WICK_REJECTION_PCT}%) & Close Filter`,
        active: true,
        detail: 'Requires 1H close beyond Gann level + rejection wick',
      },
      {
        id: 'dual_lock_confluence',
        label: 'Dual-Lock Spot + Futures OI & Trend Filter',
        active: true,
        detail: `FUT: ${futIndicators1h.bias} · OI: ${futOiBuildup}`,
      },
      {
        id: 'm15_vwap_trigger',
        label: '15m VWAP & Breakout Confirmation',
        active: true,
        detail: vwap15mVal != null ? `15m VWAP ${round2(vwap15mVal)}` : '15m VWAP monitoring',
      },
      {
        id: 'oi_wall_clearance',
        label: `OI Wall Clearance (≥ ${MIN_OI_WALL_CLEARANCE_PTS} pts Buffer)`,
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
    notedHits: allNotedHits,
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
    return Array.isArray(parsed?.notedHits) ? parsed : { notedHits: [], lastPayload: null };
  } catch {
    return { notedHits: [], lastPayload: null };
  }
}

async function writeLedgerStore(dataFile, doc, storeImpl = mongoStore) {
  await storeImpl.writeJsonAndSync(dataFile, doc, docKeyFromFile(dataFile));
}

export async function resetExclusiveNiftyLedger({
  dataFile = DEFAULT_EXCLUSIVE_NIFTY_FILE,
  storeImpl = mongoStore,
} = {}) {
  const emptyDoc = { notedHits: [], lastPayload: null, resetAt: new Date().toISOString() };
  lastExclusiveCache = { key: '', timestamp: 0, payload: null };
  await writeLedgerStore(dataFile, emptyDoc, storeImpl);
  return { ok: true, resetAt: emptyDoc.resetAt };
}

/**
 * Fetches live 1-hour candles for both NIFTY Spot Index and NIFTY Near Future,
 * 15m/Daily candles, India VIX, and Current-Week NIFTY Option Chain, then executes
 * the full Exclusive Nifty Pro scanner & persists noted 1-hour Gann hits.
 */
export async function getExclusiveNiftySnapshot({
  force = false,
  tolerancePct = DEFAULT_1H_GANN_TOLERANCE_PCT,
  days = 5,
  accessToken = '',
  dataFile = DEFAULT_EXCLUSIVE_NIFTY_FILE,
  fetchImpl = fetch,
  isMarketOpenFn = isNseMarketOpen,
  storeImpl = mongoStore,
} = {}) {
  const cleanTol = Math.min(0.05, Math.max(0.001, Number(tolerancePct) || DEFAULT_1H_GANN_TOLERANCE_PCT));
  const cleanDays = Math.min(14, Math.max(2, Number(days) || 5));
  const allowCache = fetchImpl === fetch;
  const marketOpen = Boolean(isMarketOpenFn());
  const cacheKey = `${cleanTol}:${cleanDays}:${dataFile}`;
  const nowClock = getIstClock(new Date());
  const cachedIsFreshSession = (cached) =>
    Boolean(
      cached &&
        'gannSatisfiedForTips' in cached &&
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
    const ledgerDoc = await readLedgerStore(dataFile, storeImpl);

    if (
      !force &&
      !marketOpen &&
      ledgerDoc?.lastPayload &&
      ledgerDoc.lastPayload.tolerancePct === cleanTol &&
      cachedIsFreshSession(ledgerDoc.lastPayload)
    ) {
      const next = { ...ledgerDoc.lastPayload, marketClosed: true, cachedSnapshot: true };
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
      storedLedger: ledgerDoc.notedHits,
    });

    try {
      const derivedReportFile =
        dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
          ? DEFAULT_TIPS_REPORT_FILE
          : path.join(path.dirname(dataFile), 'tips-eod-report.json');
      await recordAndFollowExclusiveTips({
        tips: payload.tips,
        exitedTips: payload.exitedTips,
        optionChain: ocData,
        reportFile: derivedReportFile,
      });
    } catch {
      // Non-fatal EOD tracker sync
    }

    await writeLedgerStore(
      dataFile,
      {
        updatedAt: payload.generatedAt,
        notedHits: payload.notedHits,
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
  isMarketOpenFn = isNseMarketOpen,
  fetchImpl = fetch,
  storeImpl = mongoStore,
} = {}) {
  let running = false;

  async function tick() {
    if (running) return null;
    running = true;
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
    } finally {
      running = false;
    }
  }

  const startupTimer = startupDelayMs > 0 ? setTimeout(tick, startupDelayMs) : null;
  startupTimer?.unref?.();
  const intervalTimer = intervalMs > 0 ? setInterval(tick, intervalMs) : null;
  intervalTimer?.unref?.();

  return {
    tick,
    stop() {
      if (startupTimer) clearTimeout(startupTimer);
      if (intervalTimer) clearInterval(intervalTimer);
    },
  };
}
