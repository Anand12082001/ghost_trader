import path from 'node:path';
import { config } from '../config/env.js';
import { getIstClock } from './historyService.js';
import { mongoStore } from './mongoStore.js';
import { DEFAULT_OI_FILE, getIndicesOiPredictions } from './optionChainService.js';
import { fetchGrowwFnoLiveQuote, fetchPublicBatchOhlc } from './publicMarketFeed.js';
import { appendExclusiveAuditEvent, DEFAULT_EXCLUSIVE_AUDIT_FILE } from './exclusiveOosService.js';

export const DEFAULT_TIPS_REPORT_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'tips-eod-report.json'
);

const MAX_STORED_REPORT_DAYS = 30;

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

const IST_TIME_12_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

export function formatIstTimeLabel(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '—';
  return `${IST_TIME_12_FMT.format(d)} IST`;
}

function isBearishDirection(direction) {
  const d = String(direction || '').trim().toUpperCase();
  return d === 'SELL' || d === 'SELL FUTURES';
}

function resolveTipEntryPrice(item) {
  if (Number.isFinite(Number(item?.entryPrice)) && Number(item.entryPrice) > 0) {
    return round2(item.entryPrice);
  }
  const low = Number(item?.entryLow);
  const high = Number(item?.entryHigh);
  if (Number.isFinite(low) && Number.isFinite(high) && low > 0 && high > 0) {
    return round2((low + high) / 2);
  }
  return round2(item?.ltp || 0);
}

/**
 * Evaluates a tracked tip against live LTP and transitions status chronologically.
 * Once `TARGET 2 HIT` or `STOPLOSS HIT` occurs, that terminal status & time are locked.
 */
export function evaluateTipLifecycle(record, currentLtp, now = new Date(), { maxHoldMinutes = null } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const nowIst = formatIstTimeLabel(nowDate);

  const livePrice = Number(currentLtp);
  const hasLivePrice = Number.isFinite(livePrice) && livePrice > 0;
  const bearish = isBearishDirection(record.direction);

  if (!hasLivePrice) {
    return record;
  }

  record.lastCheckedAt = nowIso;
  record.lastCheckedTimeIst = nowIst;

  if (!record.completed) {
    record.currentLtp = round2(livePrice);

    // Track peak favorable move since generation
    const favorableMove = bearish
      ? record.entryPrice - livePrice
      : livePrice - record.entryPrice;
    if (
      record.peakFavorableMove == null ||
      favorableMove > Number(record.peakFavorableMove)
    ) {
      record.peakFavorableMove = round2(favorableMove);
      record.peakFavorableLtp = round2(livePrice);
    }
    if (record.entryPrice > 0 && record.peakFavorableMove != null) {
      record.peakFavorablePct = round2((Number(record.peakFavorableMove) / record.entryPrice) * 100);
    }

    const activeSl =
      record.trailedToCost && Number(record.trailingStopLoss) > 0
        ? Number(record.trailingStopLoss)
        : Number(record.stopLoss);
    const t1 = Number(record.target1);
    const t2 = Number(record.target2);
    const effectiveMaxHold =
      maxHoldMinutes != null
        ? Number(maxHoldMinutes)
        : record.origin === 'EXCLUSIVE_NIFTY_PRO'
          ? 120
          : null;
    const heldMs = record.generatedAt ? nowDate.getTime() - Date.parse(record.generatedAt) : 0;

    const markNearT1Analytics = () => {
      const t1Dist = Number.isFinite(t1) && t1 > 0 ? Math.abs(t1 - record.entryPrice) : 0;
      record.nearT1Reversed = Boolean(
        t1Dist > 0 && Number(record.peakFavorableMove || 0) >= t1Dist * 0.5
      );
    };

    const t1Dist = Number.isFinite(t1) && t1 > 0 ? Math.abs(t1 - record.entryPrice) : 0;
    const timeStopTriggered = Boolean(
      effectiveMaxHold &&
        Number.isFinite(heldMs) &&
        heldMs >= effectiveMaxHold * 60_000 &&
        !record.target1HitAt &&
        favorableMove < t1Dist * 0.4
    );

    if (bearish) {
      if (Number.isFinite(activeSl) && activeSl > 0 && livePrice >= activeSl) {
        record.status = record.trailedToCost ? 'TRAIL SL AT COST HIT' : 'STOPLOSS HIT';
        record.outcome = record.trailedToCost ? 'EXIT' : 'STOPLOSS';
        record.completed = true;
        record.completedAt = nowIso;
        record.completedTimeIst = nowIst;
        record.completedLtp = round2(livePrice);
        markNearT1Analytics();
      } else if (Number.isFinite(t2) && t2 > 0 && livePrice <= t2) {
        if (!record.target1HitAt) {
          record.target1HitAt = nowIso;
          record.target1HitTimeIst = nowIst;
          record.target1HitLtp = round2(livePrice);
          record.partialBookedQtyPct = 50;
        }
        record.trailingStopLoss = round2(record.entryPrice);
        record.trailedToCost = true;
        record.status = 'TARGET 2 HIT';
        record.outcome = 'TARGET';
        record.completed = true;
        record.completedAt = nowIso;
        record.completedTimeIst = nowIst;
        record.completedLtp = round2(livePrice);
      } else if (!record.target1HitAt && Number.isFinite(t1) && t1 > 0 && livePrice <= t1) {
        record.status = 'TARGET 1 HIT';
        record.outcome = 'TARGET';
        record.partialBookedQtyPct = 50;
        record.trailingStopLoss = round2(record.entryPrice);
        record.trailedToCost = true;
        record.target1HitAt = nowIso;
        record.target1HitTimeIst = nowIst;
        record.target1HitLtp = round2(livePrice);
      } else if (timeStopTriggered) {
        record.status = 'TIME STOP EXIT';
        record.outcome = 'EXIT';
        record.completed = true;
        record.completedAt = nowIso;
        record.completedTimeIst = nowIst;
        record.completedLtp = round2(livePrice);
      }
    } else {
      if (Number.isFinite(activeSl) && activeSl > 0 && livePrice <= activeSl) {
        record.status = record.trailedToCost ? 'TRAIL SL AT COST HIT' : 'STOPLOSS HIT';
        record.outcome = record.trailedToCost ? 'EXIT' : 'STOPLOSS';
        record.completed = true;
        record.completedAt = nowIso;
        record.completedTimeIst = nowIst;
        record.completedLtp = round2(livePrice);
        markNearT1Analytics();
      } else if (Number.isFinite(t2) && t2 > 0 && livePrice >= t2) {
        if (!record.target1HitAt) {
          record.target1HitAt = nowIso;
          record.target1HitTimeIst = nowIst;
          record.target1HitLtp = round2(livePrice);
          record.partialBookedQtyPct = 50;
        }
        record.trailingStopLoss = round2(record.entryPrice);
        record.trailedToCost = true;
        record.status = 'TARGET 2 HIT';
        record.outcome = 'TARGET';
        record.completed = true;
        record.completedAt = nowIso;
        record.completedTimeIst = nowIst;
        record.completedLtp = round2(livePrice);
      } else if (!record.target1HitAt && Number.isFinite(t1) && t1 > 0 && livePrice >= t1) {
        record.status = 'TARGET 1 HIT';
        record.outcome = 'TARGET';
        record.partialBookedQtyPct = 50;
        record.trailingStopLoss = round2(record.entryPrice);
        record.trailedToCost = true;
        record.target1HitAt = nowIso;
        record.target1HitTimeIst = nowIst;
        record.target1HitLtp = round2(livePrice);
      } else if (timeStopTriggered) {
        record.status = 'TIME STOP EXIT';
        record.outcome = 'EXIT';
        record.completed = true;
        record.completedAt = nowIso;
        record.completedTimeIst = nowIst;
        record.completedLtp = round2(livePrice);
      }
    }
  } else {
    // Keep terminal outcome locked while recording latest observed market price
    record.eodCloseLtp = round2(livePrice);
  }

  const exitRef = record.completed && record.completedLtp ? record.completedLtp : record.currentLtp;
  const runnerPts = bearish ? record.entryPrice - exitRef : exitRef - record.entryPrice;
  const pnlPts =
    record.partialBookedQtyPct === 50 && Number.isFinite(Number(record.target1HitLtp))
      ? round2(
          0.5 * (bearish ? record.entryPrice - Number(record.target1HitLtp) : Number(record.target1HitLtp) - record.entryPrice) +
            0.5 * runnerPts
        )
      : round2(runnerPts);
  const pnlPct = record.entryPrice > 0 ? round2((pnlPts / record.entryPrice) * 100) : 0;
  record.pnlPts = pnlPts;
  record.pnlPct = pnlPct;

  return record;
}

export function applyImmediateGannExit(record, currentLtp, exitReason = '', now = new Date()) {
  if (!record || record.completed) return record;
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const nowIst = formatIstTimeLabel(nowDate);
  const livePrice = Number(currentLtp);
  const exitPrice =
    Number.isFinite(livePrice) && livePrice > 0
      ? round2(livePrice)
      : round2(record.currentLtp || record.entryPrice || 0);
  const bearish = isBearishDirection(record.direction);
  const cleanReason =
    String(exitReason || '').trim() ||
    'Gann kept High/Low level broke after tip generation — immediate exit triggered.';

  record.status = 'IMMEDIATE EXIT';
  record.outcome = 'EXIT';
  record.completed = true;
  record.immediateExit = true;
  record.exitReason = cleanReason;
  record.completedAt = nowIso;
  record.completedTimeIst = nowIst;
  record.completedLtp = exitPrice;
  record.currentLtp = exitPrice;
  record.lastCheckedAt = nowIso;
  record.lastCheckedTimeIst = nowIst;

  const pnlPts = round2(bearish ? record.entryPrice - exitPrice : exitPrice - record.entryPrice);
  const pnlPct = record.entryPrice > 0 ? round2((pnlPts / record.entryPrice) * 100) : 0;
  record.pnlPts = pnlPts;
  record.pnlPct = pnlPct;
  if (!String(record.reason || '').includes('IMMEDIATE EXIT')) {
    record.reason = record.reason
      ? `${record.reason} | [IMMEDIATE EXIT @ ${nowIst}: ${cleanReason}]`
      : cleanReason;
  }
  return record;
}

export function buildDayReportSummary(items = []) {
  const totalTips = items.length;
  const target2HitCount = items.filter((i) => i.status === 'TARGET 2 HIT').length;
  const target1HitCount = items.filter((i) => i.status === 'TARGET 1 HIT').length;
  const targetsCompletedCount = target1HitCount + target2HitCount;
  const stoplossHitCount = items.filter((i) => i.status === 'STOPLOSS HIT').length;
  const immediateExitCount = items.filter(
    (i) => i.outcome === 'EXIT' || String(i.status || '').toUpperCase().startsWith('IMMEDIATE EXIT')
  ).length;
  const activeCount = items.filter((i) => i.status === 'ACTIVE').length;
  const exitLosses = items.filter(
    (i) => i.outcome === 'EXIT' && Number(i.pnlPts || 0) <= 0 && !i.target1HitAt
  ).length;
  const decided = targetsCompletedCount + stoplossHitCount + exitLosses;
  const winRatePct = decided > 0 ? round2((targetsCompletedCount / decided) * 100) : 0;
  const avgPnlPct =
    totalTips > 0
      ? round2(items.reduce((acc, i) => acc + Number(i.pnlPct || 0), 0) / totalTips)
      : 0;

  const originDefs = [
    { origin: 'NIFTY_BIAS_INDICATORS', originLabel: 'Origin 1 · Equity Tips (NIFTY Bias + Indicators)' },
    { origin: 'MARKET_BIAS_OI_LEVELS', originLabel: 'Origin 2 · Index Options (Market Bias + OI)' },
    { origin: 'LIVE_FUTURES_ANALYSIS', originLabel: 'Origin 3 · F&O Futures Contracts' },
    { origin: 'GANN_SQ9_FILTER', originLabel: 'Origin 4 · Gann Sq 9 (≤ 0.002%)' },
  ];
  if (items.some((i) => i.origin === 'EXCLUSIVE_NIFTY_PRO')) {
    originDefs.push({
      origin: 'EXCLUSIVE_NIFTY_PRO',
      originLabel: 'Origin 5 · Exclusive Nifty PRO (1H Gann + ₹70–₹120)',
    });
  }

  const trailedToCostCount = items.filter((i) => i.trailedToCost).length;
  const nearT1ReversedCount = items.filter((i) => i.nearT1Reversed).length;
  const avgPeakMovePct =
    totalTips > 0
      ? round2(
          items.reduce((acc, i) => {
            const pct =
              i.peakFavorablePct != null
                ? Number(i.peakFavorablePct)
                : Number(i.entryPrice) > 0 && i.peakFavorableMove != null
                  ? (Number(i.peakFavorableMove) / Number(i.entryPrice)) * 100
                  : 0;
            return acc + pct;
          }, 0) / totalTips
        )
      : 0;

  const byOrigin = originDefs.map((def) => {
    const sub = items.filter((i) => i.origin === def.origin);
    const tHits = sub.filter((i) => i.outcome === 'TARGET').length;
    const slHits = sub.filter((i) => i.outcome === 'STOPLOSS').length;
    const open = sub.filter((i) => i.status === 'ACTIVE').length;
    const resolved = tHits + slHits;
    return {
      origin: def.origin,
      originLabel: def.originLabel,
      total: sub.length,
      targetsHit: tHits,
      stoplossHit: slHits,
      active: open,
      winRatePct: resolved > 0 ? round2((tHits / resolved) * 100) : 0,
    };
  });

  return {
    summary: {
      totalTips,
      activeCount,
      target1HitCount,
      target2HitCount,
      targetsCompletedCount,
      stoplossHitCount,
      immediateExitCount,
      winRatePct,
      avgPnlPct,
      trailedToCostCount,
      nearT1ReversedCount,
      avgPeakMovePct,
    },
    byOrigin,
  };
}

export async function readTrackerStore(reportFile = DEFAULT_TIPS_REPORT_FILE) {
  try {
    const parsed = await mongoStore.readJsonWithFallback(reportFile, 'tips-eod-report');
    if (parsed && typeof parsed.days === 'object' && parsed.days !== null) {
      return parsed;
    }
  } catch {
    // Initialize fresh ledger if missing or invalid
  }
  return { days: {} };
}

async function writeTrackerStore(reportFile, store) {
  const keys = Object.keys(store.days || {}).sort().reverse();
  if (keys.length > MAX_STORED_REPORT_DAYS) {
    for (const staleKey of keys.slice(MAX_STORED_REPORT_DAYS)) {
      delete store.days[staleKey];
    }
  }
  await mongoStore.writeJsonAndSync(reportFile, store, 'tips-eod-report');
}

function buildLivePriceLookup({ biasData = null, oiData = null, gannData = null, futuresByContract = {} }) {
  const cashPrices = new Map();
  const optionPrices = new Map();
  const futurePrices = new Map();

  for (const s of biasData?.stocks || []) {
    const sym = String(s.symbol || '').trim().toUpperCase();
    if (sym && Number(s.ltp) > 0) cashPrices.set(sym, Number(s.ltp));
  }
  for (const s of gannData?.stocks || []) {
    const sym = String(s.symbol || '').trim().toUpperCase();
    if (sym && Number(s.ltp) > 0) cashPrices.set(sym, Number(s.ltp));
  }
  for (const idx of oiData?.indices || []) {
    const strikesPool = [...(idx.allStrikes || []), ...(idx.nearStrikes || [])];
    for (const row of strikesPool) {
      if (Number(row.ceLtp) > 0) optionPrices.set(`${idx.symbol} ${row.strike} CE`, Number(row.ceLtp));
      if (Number(row.peLtp) > 0) optionPrices.set(`${idx.symbol} ${row.strike} PE`, Number(row.peLtp));
    }
  }
  for (const [contract, ltp] of Object.entries(futuresByContract || {})) {
    if (Number(ltp) > 0) futurePrices.set(String(contract).toUpperCase(), Number(ltp));
  }

  return { cashPrices, optionPrices, futurePrices };
}

function lookupPriceForRecord(record, lookup) {
  if (record.origin === 'MARKET_BIAS_OI_LEVELS' || record.origin === 'EXCLUSIVE_NIFTY_PRO') {
    return lookup.optionPrices.get(record.symbol) ?? null;
  }
  if (record.origin === 'LIVE_FUTURES_ANALYSIS') {
    return lookup.futurePrices.get(record.symbol) ?? null;
  }
  return lookup.cashPrices.get(record.symbol) ?? null;
}

function normalizeSectionItems(sections = {}) {
  const flat = [];

  for (const item of sections?.equityTips?.items || []) {
    flat.push({
      callKey: `NIFTY_BIAS_INDICATORS:${item.symbol}:${item.direction}`,
      origin: 'NIFTY_BIAS_INDICATORS',
      originLabel: 'Origin 1 · Equity Tips (NIFTY Bias + Indicators)',
      instrumentType: 'EQUITY',
      symbol: item.symbol,
      underlying: item.symbol,
      direction: item.direction,
      ltp: item.ltp,
      entryPrice: resolveTipEntryPrice(item),
      entryZone: item.entryZone,
      stopLoss: item.stopLoss,
      target1: item.target1,
      target2: item.target2,
      reason: item.reason,
      ref: item,
    });
  }

  for (const opt of sections?.indexOptions?.items || []) {
    flat.push({
      callKey: `MARKET_BIAS_OI_LEVELS:${opt.contractName}:${opt.optionType}`,
      origin: 'MARKET_BIAS_OI_LEVELS',
      originLabel: 'Origin 2 · Index Options (Market Bias + OI)',
      instrumentType: 'INDEX_OPTION',
      symbol: opt.contractName,
      underlying: opt.symbol,
      direction: opt.direction,
      strike: opt.strike,
      optionType: opt.optionType,
      expiry: opt.expiry,
      lotSize: opt.lotSize,
      ltp: opt.ltp,
      entryPrice: resolveTipEntryPrice(opt),
      entryZone: opt.entryZone,
      stopLoss: opt.stopLoss,
      target1: opt.target1,
      target2: opt.target2,
      reason: opt.reason,
      ref: opt,
    });
  }

  for (const fut of sections?.futuresEntries?.items || []) {
    flat.push({
      callKey: `LIVE_FUTURES_ANALYSIS:${fut.contractSymbol}:${fut.direction}`,
      origin: 'LIVE_FUTURES_ANALYSIS',
      originLabel: 'Origin 3 · F&O Futures Contracts',
      instrumentType: fut.instrumentType || 'INDEX_FUTURE',
      symbol: fut.contractSymbol,
      underlying: fut.underlying,
      direction: fut.direction,
      expiry: fut.expiry,
      lotSize: fut.lotSize,
      ltp: fut.ltp,
      entryPrice: resolveTipEntryPrice(fut),
      entryZone: fut.entryZone,
      stopLoss: fut.stopLoss,
      target1: fut.target1,
      target2: fut.target2,
      reason: fut.reason,
      ref: fut,
    });
  }

  for (const gann of sections?.gannRecommendations?.items || []) {
    flat.push({
      callKey: `GANN_SQ9_FILTER:${gann.symbol}:${gann.direction}`,
      origin: 'GANN_SQ9_FILTER',
      originLabel: 'Origin 4 · Gann Sq 9 (≤ 0.002%)',
      instrumentType: 'GANN_EQUITY',
      symbol: gann.symbol,
      underlying: gann.symbol,
      direction: gann.direction,
      ltp: gann.ltp,
      entryPrice: resolveTipEntryPrice(gann),
      entryZone: `₹${round2(gann.entryPrice)}`,
      stopLoss: gann.stopLoss,
      target1: gann.target1,
      target2: gann.target2,
      reason: gann.reason,
      ref: gann,
    });
  }

  return flat;
}

/**
 * Persists newly generated tips with first-seen `generatedAt` timestamp, follows ALL tips generated
 * today against live prices, and annotates each My View item with its persistent timestamps & status.
 */
export async function recordAndFollowDailyTips({
  sections,
  biasData = null,
  oiData = null,
  gannData = null,
  futuresByContract = {},
  now = new Date(),
  reportFile = DEFAULT_TIPS_REPORT_FILE,
}) {
  const clock = getIstClock(now);
  const nowIso = now.toISOString();
  const nowIst = formatIstTimeLabel(now);
  const store = await readTrackerStore(reportFile);

  if (!store.days[clock.dateKey]) {
    store.days[clock.dateKey] = {
      date: clock.dateKey,
      updatedAt: nowIso,
      niftyBias: biasData?.niftyBias || null,
      items: [],
      summary: null,
      byOrigin: [],
    };
  }

  const dayBucket = store.days[clock.dateKey];
  if (biasData?.niftyBias) {
    dayBucket.niftyBias = biasData.niftyBias;
  }

  const existingByKey = new Map((dayBucket.items || []).map((rec) => [rec.callKey, rec]));
  const lookup = buildLivePriceLookup({ biasData, oiData, gannData, futuresByContract });
  const incoming = normalizeSectionItems(sections);
  const seenKeysThisPass = new Set();

  for (const tip of incoming) {
    seenKeysThisPass.add(tip.callKey);
    const livePrice = Number(tip.ltp) || lookupPriceForRecord(tip, lookup) || tip.entryPrice;
    let rec = existingByKey.get(tip.callKey);

    if (!rec) {
      rec = {
        callKey: tip.callKey,
        origin: tip.origin,
        originLabel: tip.originLabel,
        instrumentType: tip.instrumentType,
        symbol: tip.symbol,
        underlying: tip.underlying,
        direction: tip.direction,
        strike: tip.strike ?? null,
        optionType: tip.optionType ?? null,
        expiry: tip.expiry ?? null,
        lotSize: tip.lotSize ?? null,
        generatedAt: nowIso,
        generatedTimeIst: tip.generatedTimeIst || nowIst,
        candleBatchLabel: tip.candleBatchLabel || tip.underlyingTrigger?.candleBatchLabel || null,
        initialLtp: round2(tip.ltp),
        currentLtp: round2(livePrice),
        entryPrice: tip.entryPrice,
        entryZone: tip.entryZone,
        stopLoss: tip.stopLoss != null ? round2(tip.stopLoss) : null,
        target1: tip.target1 != null ? round2(tip.target1) : null,
        target2: tip.target2 != null ? round2(tip.target2) : null,
        status: 'ACTIVE',
        outcome: 'OPEN',
        completed: false,
        target1HitAt: null,
        target1HitTimeIst: null,
        target1HitLtp: null,
        completedAt: null,
        completedTimeIst: null,
        completedLtp: null,
        lastCheckedAt: nowIso,
        lastCheckedTimeIst: nowIst,
        peakFavorableMove: 0,
        peakFavorableLtp: round2(livePrice),
        pnlPts: 0,
        pnlPct: 0,
        reason: tip.reason,
      };
      evaluateTipLifecycle(rec, livePrice, now);
      dayBucket.items.push(rec);
      existingByKey.set(tip.callKey, rec);
    } else {
      evaluateTipLifecycle(rec, livePrice, now);
    }

    // Annotate live My View response item with canonical first-generated time & followed status
    tip.ref.callKey = rec.callKey;
    tip.ref.generatedAt = rec.generatedAt;
    tip.ref.generatedTimeIst = rec.generatedTimeIst;
    tip.ref.trackingStatus = rec.status;
    tip.ref.target1HitTimeIst = rec.target1HitTimeIst || null;
    tip.ref.completedAt = rec.completedAt || rec.target1HitAt || null;
    tip.ref.completedTimeIst = rec.completedTimeIst || rec.target1HitTimeIst || null;
    tip.ref.trackedPnlPct = rec.pnlPct;
    tip.ref.trailedToCost = Boolean(rec.trailedToCost);
    tip.ref.trailingStopLoss = rec.trailingStopLoss ?? null;
  }

  // Also follow any earlier calls generated today that are not in the current snapshot,
  // and immediately exit any Origin 4 Gann Sq 9 tip if its kept High/Low level broke
  const removedGannList = Array.isArray(gannData?.removedStocks) ? gannData.removedStocks : [];
  for (const rec of dayBucket.items) {
    if (rec.origin === 'GANN_SQ9_FILTER' && !rec.completed && removedGannList.length > 0) {
      const brokenMatch = removedGannList.find((rm) => {
        if (String(rm?.symbol || '').toUpperCase() !== String(rec.symbol || '').toUpperCase()) {
          return false;
        }
        const rmSide = String(rm?.signal || '').includes('CROSSED HIGH')
          ? 'SELL'
          : String(rm?.signal || '').includes('BROKE LOW')
            ? 'BUY'
            : rm?.direction || '';
        return !rmSide || rmSide === rec.direction;
      });
      if (brokenMatch) {
        const exitPrice =
          Number(brokenMatch.ltp) || lookupPriceForRecord(rec, lookup) || rec.currentLtp;
        applyImmediateGannExit(
          rec,
          exitPrice,
          brokenMatch.accurateReason || brokenMatch.reason || 'Kept Gann High/Low broken — exit immediately.',
          now
        );
        continue;
      }
    }
    if (seenKeysThisPass.has(rec.callKey)) continue;
    const freshPrice = lookupPriceForRecord(rec, lookup);
    if (freshPrice != null) {
      evaluateTipLifecycle(rec, freshPrice, now);
    }
  }

  dayBucket.updatedAt = nowIso;
  dayBucket.updatedTimeIst = nowIst;
  const stats = buildDayReportSummary(dayBucket.items);
  dayBucket.summary = stats.summary;
  dayBucket.byOrigin = stats.byOrigin;

  await writeTrackerStore(reportFile, store);
  return dayBucket;
}

/**
 * Logs confirmed Exclusive Nifty PRO ₹70–₹120 option tips into the daily EOD ledger under
 * `EXCLUSIVE_NIFTY_PRO` and tracks live option T1 / T2 / Breakeven Trail / SL transitions.
 */
export async function recordAndFollowExclusiveTips({
  tips = [],
  exitedTips = [],
  optionChain = null,
  now = new Date(),
  reportFile = DEFAULT_TIPS_REPORT_FILE,
} = {}) {
  const clock = getIstClock(now);
  const nowIso = now.toISOString();
  const nowIst = formatIstTimeLabel(now);
  const store = await readTrackerStore(reportFile);
  const dayBucket = store.days[clock.dateKey];
  const confirmedTips = (Array.isArray(tips) ? tips : []).filter(
    (t) =>
      t?.eligibilityStatus === 'CONFIRMED_PRO_TIP' &&
      t?.optionContract?.symbol &&
      Number(t?.optionContract?.entryPrice) > 0
  );
  const brokenExits = Array.isArray(exitedTips) ? exitedTips : [];
  const hasExistingExclusive = Boolean(
    dayBucket?.items?.some((item) => item.origin === 'EXCLUSIVE_NIFTY_PRO')
  );

  if (confirmedTips.length === 0 && !hasExistingExclusive) {
    return dayBucket || null;
  }

  if (!store.days[clock.dateKey]) {
    store.days[clock.dateKey] = {
      date: clock.dateKey,
      updatedAt: nowIso,
      niftyBias: null,
      items: [],
      summary: null,
      byOrigin: [],
    };
  }
  const activeDay = store.days[clock.dateKey];
  const existingByKey = new Map((activeDay.items || []).map((rec) => [rec.callKey, rec]));
  const lookup = buildLivePriceLookup({
    oiData: optionChain ? { indices: [{ symbol: 'NIFTY', ...optionChain }] } : null,
  });

  const derivedAuditFile =
    reportFile === DEFAULT_TIPS_REPORT_FILE
      ? DEFAULT_EXCLUSIVE_AUDIT_FILE
      : path.join(path.dirname(reportFile), 'exclusive-nifty-audit.json');

  for (const tip of confirmedTips) {
    const opt = tip.optionContract;
    const candleSlot = tip.underlyingTrigger?.nextCandleTs || 'LIVE';
    const callKey = `EXCLUSIVE_NIFTY_PRO:${opt.symbol}:${tip.instrument}:${tip.underlyingTrigger?.matchedLevelId || 'GANN'}:${candleSlot}`;
    const livePrice = Number(opt.ltp || lookup.optionPrices.get(opt.symbol) || opt.entryPrice);
    let rec = existingByKey.get(callKey);
    const prevT1 = Boolean(rec?.target1HitAt);
    const prevCompleted = Boolean(rec?.completed);

    if (!rec) {
      rec = {
        callKey,
        hitId: tip.hitId || null,
        instrument: tip.instrument || null,
        matchedLevelId: tip.underlyingTrigger?.matchedLevelId || null,
        setupMode: tip.setupMode || 'REVERSAL',
        delta: opt.delta ?? null,
        origin: 'EXCLUSIVE_NIFTY_PRO',
        originLabel: 'Origin 5 · Exclusive Nifty PRO (1H Gann + V2 Engine)',
        instrumentType: 'EXCLUSIVE_NIFTY_OPTION',
        symbol: opt.symbol,
        underlying: 'NIFTY',
        direction: 'BUY OPTION',
        strike: opt.strike ?? null,
        optionType: tip.optionType ?? opt.optionType ?? null,
        expiry: opt.expiry ?? null,
        lotSize: opt.lotSize ?? null,
        generatedAt: nowIso,
        generatedTimeIst: tip.generatedTimeIst || nowIst,
        candleBatchLabel: tip.candleBatchLabel || tip.underlyingTrigger?.candleBatchLabel || null,
        initialLtp: round2(opt.ltp),
        currentLtp: round2(livePrice),
        entryPrice: round2(opt.entryPrice),
        entryZone: opt.entryZone,
        stopLoss: opt.stopLoss != null ? round2(opt.stopLoss) : null,
        target1: opt.target1 != null ? round2(opt.target1) : null,
        target2: opt.target2 != null ? round2(opt.target2) : null,
        setupGrade: tip.setupGrade || null,
        accuracyScorePct: tip.accuracyScorePct ?? null,
        underlyingGannStopLoss:
          opt.invalidationSpot ?? tip.underlyingTrigger?.gannStopLoss ?? null,
        status: 'ACTIVE',
        outcome: 'OPEN',
        completed: false,
        partialBookedQtyPct: 0,
        target1HitAt: null,
        target1HitTimeIst: null,
        target1HitLtp: null,
        trailingStopLoss: null,
        trailedToCost: false,
        completedAt: null,
        completedTimeIst: null,
        completedLtp: null,
        lastCheckedAt: nowIso,
        lastCheckedTimeIst: nowIst,
        peakFavorableMove: 0,
        peakFavorablePct: 0,
        peakFavorableLtp: round2(livePrice),
        pnlPts: 0,
        pnlPct: 0,
        reason: tip.summary,
      };
      evaluateTipLifecycle(rec, livePrice, now);
      activeDay.items.push(rec);
      existingByKey.set(callKey, rec);
      await appendExclusiveAuditEvent({
        eventType: 'SIGNAL_EMITTED',
        payload: {
          dedupeKey: callKey,
          symbol: rec.symbol,
          setupMode: rec.setupMode,
          setupGrade: rec.setupGrade,
          entryPrice: rec.entryPrice,
          stopLoss: rec.stopLoss,
          target1: rec.target1,
          target2: rec.target2,
          invalidationSpot: rec.underlyingGannStopLoss,
          candleBatchLabel: rec.candleBatchLabel,
        },
        auditFile: derivedAuditFile,
      }).catch(() => {});
    } else {
      evaluateTipLifecycle(rec, livePrice, now);
    }

    if (!prevT1 && rec.target1HitAt) {
      await appendExclusiveAuditEvent({
        eventType: 'PARTIAL_T1_BOOKED',
        payload: {
          dedupeKey: `T1:${callKey}`,
          symbol: rec.symbol,
          t1Price: rec.target1HitLtp,
          trailedToCost: rec.trailingStopLoss,
        },
        auditFile: derivedAuditFile,
      }).catch(() => {});
    }
    if (!prevCompleted && rec.completed) {
      await appendExclusiveAuditEvent({
        eventType: 'POSITION_CLOSED',
        payload: {
          dedupeKey: `CLOSE:${callKey}`,
          symbol: rec.symbol,
          status: rec.status,
          exitPrice: rec.completedLtp,
          pnlPts: rec.pnlPts,
          pnlPct: rec.pnlPct,
        },
        auditFile: derivedAuditFile,
      }).catch(() => {});
    }

    tip.tracking = {
      callKey: rec.callKey,
      generatedAt: rec.generatedAt,
      generatedTimeIst: rec.generatedTimeIst,
      candleBatchLabel: rec.candleBatchLabel || tip.candleBatchLabel || null,
      status: rec.status,
      partialBookedQtyPct: rec.partialBookedQtyPct || 0,
      trailedToCost: Boolean(rec.trailedToCost),
      trailingStopLoss: rec.trailingStopLoss ?? null,
      pnlPct: rec.pnlPct,
    };
  }

  for (const rec of activeDay.items) {
    if (rec.origin !== 'EXCLUSIVE_NIFTY_PRO' || rec.completed) continue;
    // Strict exact hitId or callKey match only (never cross-contaminate across hourly setups)
    const brokenExit = brokenExits.find(
      (ex) =>
        (rec.hitId && ex.hitId && rec.hitId === ex.hitId) ||
        (rec.callKey && ex.callKey && rec.callKey === ex.callKey)
    );
    const freshPrice = lookup.optionPrices.get(rec.symbol) ?? null;
    if (brokenExit) {
      const exitPrice =
        freshPrice ?? brokenExit.optionContract?.exitLtp ?? rec.currentLtp ?? rec.entryPrice;
      applyImmediateGannExit(rec, exitPrice, brokenExit.exitReason, now);
      await appendExclusiveAuditEvent({
        eventType: 'IMMEDIATE_EXIT_GANN_BROKEN',
        payload: {
          dedupeKey: `EXIT:${rec.callKey}`,
          symbol: rec.symbol,
          exitPrice: rec.completedLtp,
          pnlPts: rec.pnlPts,
          reason: brokenExit.exitReason,
        },
        auditFile: derivedAuditFile,
      }).catch(() => {});
      continue;
    }
    if (freshPrice != null) {
      const wasCompleted = Boolean(rec.completed);
      evaluateTipLifecycle(rec, freshPrice, now);
      if (!wasCompleted && rec.completed) {
        await appendExclusiveAuditEvent({
          eventType: 'POSITION_CLOSED',
          payload: {
            dedupeKey: `CLOSE:${rec.callKey}`,
            symbol: rec.symbol,
            status: rec.status,
            exitPrice: rec.completedLtp,
            pnlPts: rec.pnlPts,
            pnlPct: rec.pnlPct,
          },
          auditFile: derivedAuditFile,
        }).catch(() => {});
      }
    }
  }

  activeDay.updatedAt = nowIso;
  activeDay.updatedTimeIst = nowIst;
  const stats = buildDayReportSummary(activeDay.items);
  activeDay.summary = stats.summary;
  activeDay.byOrigin = stats.byOrigin;

  await writeTrackerStore(reportFile, store);
  return activeDay;
}

/**
 * Fetches live prices for all unresolved calls on the target date and updates completion statuses.
 */
async function followUnresolvedTipsOnDate(
  dayBucket,
  { accessToken = '', oiFile = DEFAULT_OI_FILE, fetchImpl = fetch, now = new Date() }
) {
  const unresolved = (dayBucket?.items || []).filter((i) => !i.completed);
  if (unresolved.length === 0) return;

  const cashSymbols = Array.from(
    new Set(
      unresolved
        .filter((i) => i.origin === 'NIFTY_BIAS_INDICATORS' || i.origin === 'GANN_SQ9_FILTER')
        .map((i) => i.symbol)
    )
  );
  const needOptions = unresolved.some(
    (i) => i.origin === 'MARKET_BIAS_OI_LEVELS' || i.origin === 'EXCLUSIVE_NIFTY_PRO'
  );
  const futuresSymbols = Array.from(
    new Set(unresolved.filter((i) => i.origin === 'LIVE_FUTURES_ANALYSIS').map((i) => i.symbol))
  );

  const [cashSettled, oiSettled, ...futSettled] = await Promise.allSettled([
    cashSymbols.length > 0 ? fetchPublicBatchOhlc(cashSymbols, fetchImpl) : Promise.resolve([]),
    needOptions ? getIndicesOiPredictions({ accessToken, force: true, oiFile, fetchImpl }) : Promise.resolve(null),
    ...futuresSymbols.map((contract) =>
      fetchGrowwFnoLiveQuote(contract, fetchImpl).then((q) => ({ contract, ltp: q?.ltp ?? null }))
    ),
  ]);

  const futuresByContract = {};
  for (const res of futSettled) {
    if (res.status === 'fulfilled' && res.value?.contract && Number(res.value.ltp) > 0) {
      futuresByContract[res.value.contract] = Number(res.value.ltp);
    }
  }

  const lookup = buildLivePriceLookup({
    biasData: { stocks: cashSettled.status === 'fulfilled' ? cashSettled.value : [] },
    oiData: oiSettled.status === 'fulfilled' ? oiSettled.value : null,
    futuresByContract,
  });

  for (const rec of dayBucket.items) {
    const freshPrice = lookupPriceForRecord(rec, lookup);
    if (freshPrice != null) {
      evaluateTipLifecycle(rec, freshPrice, now);
    }
  }

  const nowIso = now.toISOString();
  dayBucket.updatedAt = nowIso;
  dayBucket.updatedTimeIst = formatIstTimeLabel(now);
  const stats = buildDayReportSummary(dayBucket.items);
  dayBucket.summary = stats.summary;
  dayBucket.byOrigin = stats.byOrigin;
}

/**
 * Returns the structured End-of-Day tips generation & status report for the chosen date.
 */
export async function getDailyTipsReport({
  date = '',
  refresh = false,
  accessToken = '',
  oiFile = DEFAULT_OI_FILE,
  fetchImpl = fetch,
  now = new Date(),
  reportFile = DEFAULT_TIPS_REPORT_FILE,
} = {}) {
  const clock = getIstClock(now);
  const store = await readTrackerStore(reportFile);
  const availableDates = Object.keys(store.days || {}).sort().reverse();
  const selectedDate =
    date && store.days[date]
      ? date
      : store.days[clock.dateKey]
        ? clock.dateKey
        : availableDates[0] || clock.dateKey;

  const dayBucket = store.days[selectedDate] || {
    date: selectedDate,
    updatedAt: null,
    updatedTimeIst: null,
    niftyBias: null,
    items: [],
    summary: buildDayReportSummary([]).summary,
    byOrigin: buildDayReportSummary([]).byOrigin,
  };

  if (refresh && dayBucket.items?.length > 0 && selectedDate === clock.dateKey) {
    await followUnresolvedTipsOnDate(dayBucket, { accessToken, oiFile, fetchImpl, now });
    await writeTrackerStore(reportFile, store);
  }

  const isToday = selectedDate === clock.dateKey;
  const isPostMarket = !clock.isWeekday || clock.hour > 15 || (clock.hour === 15 && clock.minute >= 30);
  const sessionState = isToday ? (isPostMarket ? 'EOD_FINALIZED' : 'INTRADAY_LIVE') : 'ARCHIVED_EOD';

  const stats = buildDayReportSummary(dayBucket.items || []);

  return {
    selectedDate,
    availableDates: availableDates.length > 0 ? availableDates : [selectedDate],
    sessionState,
    updatedAt: dayBucket.updatedAt,
    updatedTimeIst: dayBucket.updatedTimeIst,
    niftyBias: dayBucket.niftyBias,
    summary: stats.summary,
    byOrigin: stats.byOrigin,
    items: [...(dayBucket.items || [])].sort(
      (a, b) => new Date(a.generatedAt).getTime() - new Date(b.generatedAt).getTime()
    ),
  };
}

export async function deleteTipsReportByDate(
  dateKey,
  { reportFile = DEFAULT_TIPS_REPORT_FILE, oiFile = DEFAULT_OI_FILE, now = new Date() } = {}
) {
  const cleanDate = String(dateKey || '').trim();
  const store = await readTrackerStore(reportFile);
  if (cleanDate && store.days && Object.prototype.hasOwnProperty.call(store.days, cleanDate)) {
    delete store.days[cleanDate];
    await writeTrackerStore(reportFile, store);
  }
  const report = await getDailyTipsReport({
    refresh: false,
    oiFile,
    now,
    reportFile,
  });
  return {
    ok: true,
    deletedDate: cleanDate,
    report,
  };
}

export async function deleteAllTipsReports({
  reportFile = DEFAULT_TIPS_REPORT_FILE,
  oiFile = DEFAULT_OI_FILE,
  now = new Date(),
} = {}) {
  await writeTrackerStore(reportFile, { days: {} });
  const report = await getDailyTipsReport({
    refresh: false,
    oiFile,
    now,
    reportFile,
  });
  return {
    ok: true,
    report,
  };
}

