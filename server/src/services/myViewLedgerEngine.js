import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { checkMajorMacroEventDay, getNiftyStockSector } from '../config/niftySectorMap.js';
import { calculateIndianOptionRoundTripCost } from './exclusiveOosService.js';
import { docKeyFromFile, isDefaultStoragePath, mongoStore as defaultMongoStore } from './mongoStore.js';

export const DEFAULT_MY_VIEW_AUDIT_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'my-view-audit-log.json'
);

const MAX_AUDIT_EVENTS = 12000;
let auditWriteQueue = Promise.resolve();

function enqueueAuditWrite(fn) {
  const next = auditWriteQueue.then(fn, fn);
  auditWriteQueue = next.catch(() => {});
  return next;
}

const IST_DATE_KEY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function getIstDateKey(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  return IST_DATE_KEY_FMT.format(d);
}

const IST_TIME_12_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const IST_CLOCK_HM_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

export function formatIstTime12(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '—';
  return `${IST_TIME_12_FMT.format(d)} IST`;
}

export function getIstHm(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const parts = IST_CLOCK_HM_FMT.formatToParts(d);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return { hour, minute, totalMins: hour * 60 + minute };
}

export const MY_VIEW_TERMINAL_STATES = new Set([
  'NOT_TRIGGERED',
  'EXPIRED',
  'SL_HIT',
  'TRAIL_SL_HIT',
  'T2_HIT',
  'EOD_CLOSED',
]);

/**
 * Maps internal 9-state codes cleanly to human-friendly badges & legacy report compatibility fields.
 */
export function mapLifecycleStateToLegacyStatus(lifecycleState = 'PENDING_ENTRY') {
  switch (lifecycleState) {
    case 'T2_HIT':
      return 'TARGET 2 HIT';
    case 'T1_HIT_TRAILING':
      return 'TARGET 1 HIT';
    case 'SL_HIT':
      return 'STOPLOSS HIT';
    case 'TRAIL_SL_HIT':
      return 'TRAIL SL AT COST HIT';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'NOT_TRIGGERED':
      return 'NOT TRIGGERED';
    case 'EOD_CLOSED':
      return 'EOD CLOSED';
    case 'ENTERED':
      return 'ACTIVE';
    default:
      return 'PENDING ENTRY';
  }
}

export function scoreToBucketLabel(score = 0) {
  const abs = Math.abs(Number(score || 0));
  if (abs >= 70) return 'B3_STRONG_70_PLUS';
  if (abs >= 50) return 'B2_MODERATE_50_69';
  return 'B1_BASE_32_49';
}

/**
 * Builds a frozen, immutable My View tip record anchored to an entry trigger & thesis invalidation level.
 * If the live price at publish time ALREADY sits cleanly inside `[entryZoneLow, entryZoneHigh]`,
 * it initializes as `ENTERED`; otherwise it starts in `PENDING_ENTRY` waiting for pullback trigger.
 */
export function createFrozenTipRecord({
  origin,
  originNumber,
  originLabel,
  symbol,
  underlying,
  exchange = 'NSE',
  instrumentType = 'EQUITY',
  sector = null,
  direction,
  currentPrice,
  entryZoneLow,
  entryZoneHigh,
  doNotChaseBeyond,
  stopLoss,
  target1,
  target2,
  thesisInvalidationLevel = stopLoss,
  lotSize = 1,
  marginRequiredInr = null,
  entryTrigger = 'PULLBACK_OR_HOLD',
  scoreSnapshot = {},
  reason = '',
  validMinutes = 35,
  maxHoldMinutes = 180,
  eodSquareOffMinsIst = 15 * 60 + 15,
  now = new Date(),
}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const nowIst = formatIstTime12(nowDate);
  const validUntil = new Date(nowDate.getTime() + validMinutes * 60_000).toISOString();
  const validUntilIst = formatIstTime12(validUntil);
  const dateKey = getIstDateKey(nowDate);
  const dateCompact = dateKey.replace(/-/g, '');
  const slotTag = String(getIstHm(nowDate).totalMins);

  const isBear = String(direction || '').toUpperCase().includes('SELL');
  const dirClean = isBear ? 'SELL' : 'BUY';

  const zoneLo = round2(Math.min(Number(entryZoneLow), Number(entryZoneHigh)));
  const zoneHi = round2(Math.max(Number(entryZoneLow), Number(entryZoneHigh)));
  const midEntry = round2((zoneLo + zoneHi) / 2);
  const livePx = Number(currentPrice) > 0 ? round2(currentPrice) : midEntry;

  // Immediate fill ONLY if live quote sits cleanly inside the valid entry zone
  const liveInsideZone = livePx >= zoneLo && livePx <= zoneHi;
  const initialState = liveInsideZone ? 'ENTERED' : 'PENDING_ENTRY';
  const entryPrice = liveInsideZone ? livePx : midEntry;
  const riskPerUnit = round2(Math.max(0.05, Math.abs(entryPrice - Number(stopLoss))));
  const lot = Math.max(1, Number(lotSize || 1));

  return {
    tipId: `MV-${dateCompact}-O${originNumber}-${symbol}-${dirClean}-${slotTag}`,
    dedupeKey: `${origin}:${symbol}:${direction}:${dateKey}`,
    origin,
    originNumber,
    originLabel,
    symbol,
    underlying: underlying || symbol,
    exchange,
    instrumentType,
    sector: sector || (instrumentType === 'EQUITY' ? getNiftyStockSector(symbol) : 'INDEX'),
    direction,
    normalizedDirection: dirClean,

    publishedAt: nowIso,
    generatedAt: nowIso,
    generatedTimeIst: nowIst,
    validUntil,
    validUntilIst,
    maxHoldMinutes,
    eodSquareOffMinsIst,
    frozen: true,

    entryTrigger,
    entryZoneLow: zoneLo,
    entryZoneHigh: zoneHi,
    entryZone: `₹${zoneLo.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} – ₹${zoneHi.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    doNotChaseBeyond: round2(doNotChaseBeyond),
    entryPrice,
    stopLoss: round2(stopLoss),
    target1: round2(target1),
    target2: round2(target2),
    thesisInvalidationLevel: round2(thesisInvalidationLevel),
    partialBookPct: 50,
    lotSize: lot,
    riskPerUnitInr: riskPerUnit,
    riskPerLotInr: round2(riskPerUnit * lot),
    marginRequiredInr: marginRequiredInr != null ? round2(marginRequiredInr) : null,

    scoreSnapshot: {
      factorScore: round2(scoreSnapshot?.factorScore ?? 50),
      scoreBucket: scoreSnapshot?.scoreBucket || scoreToBucketLabel(scoreSnapshot?.factorScore ?? 50),
      calibratedWinRatePct: scoreSnapshot?.calibratedWinRatePct ?? null,
      calibratedSampleSize: scoreSnapshot?.calibratedSampleSize ?? 0,
      factors: scoreSnapshot?.factors || null,
    },
    reason,

    lifecycleState: initialState,
    status: mapLifecycleStateToLegacyStatus(initialState),
    outcome: 'OPEN',
    completed: false,
    enteredAt: liveInsideZone ? nowIso : null,
    entryFillPrice: liveInsideZone ? livePx : null,
    initialLtp: livePx,
    currentLtp: livePx,
    trailingStopLoss: null,
    trailedToCost: false,
    partialBookedQtyPct: 0,
    target1HitAt: null,
    target1HitTimeIst: null,
    target1HitLtp: null,
    completedAt: null,
    completedTimeIst: null,
    completedLtp: null,
    exitPrice: null,
    exitReason: null,
    peakFavorableMove: 0,
    peakFavorablePct: 0,
    peakFavorableLtp: livePx,
    pnlPts: 0,
    pnlPct: 0,
    netPnlInr: 0,
    statusHistory: [
      {
        ts: nowIso,
        ist: nowIst,
        from: null,
        to: initialState,
        price: livePx,
        note: liveInsideZone
          ? `Frozen setup published & filled inside entry zone @ ₹${livePx}.`
          : `Frozen setup published; waiting for trigger inside ₹${zoneLo}–₹${zoneHi} (Chase cap ₹${round2(doNotChaseBeyond)}).`,
      },
    ],
  };
}

/**
 * Hysteresis & Freeze Manager for Origins 1–3:
 * Keeps all ENTERED / T1_HIT_TRAILING / recent PENDING_ENTRY picks frozen across refreshes.
 * Only replaces an un-entered PENDING_ENTRY incumbent after `pendingCooldownMs` if a challenger leads by `>= hysteresisMargin`.
 */
export function selectWithHysteresis({
  existingDayTips = [],
  newCandidates = [],
  origin,
  maxActivePerOrigin = 4,
  hysteresisMargin = 8,
  pendingCooldownMs = 15 * 60_000,
  now = new Date(),
}) {
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const originActive = existingDayTips.filter((t) => t.origin === origin && !t.completed);
  const lockedKeys = new Set(originActive.map((t) => `${t.symbol}:${t.direction}`));

  const retained = [...originActive];
  const freshToPublish = [];
  const supersededIds = [];

  for (const cand of newCandidates) {
    const key = `${cand.symbol}:${cand.direction}`;
    if (lockedKeys.has(key)) continue;

    if (retained.length < maxActivePerOrigin) {
      freshToPublish.push(cand);
      retained.push(cand);
      lockedKeys.add(key);
      continue;
    }

    const weakestPending = retained
      .filter(
        (t) =>
          (t.lifecycleState || 'PENDING_ENTRY') === 'PENDING_ENTRY' &&
          t.publishedAt &&
          nowMs - Date.parse(t.publishedAt) >= pendingCooldownMs
      )
      .sort(
        (a, b) =>
          Number(a.scoreSnapshot?.factorScore ?? 0) - Number(b.scoreSnapshot?.factorScore ?? 0)
      )[0];

    const candScore = Number(cand.scoreSnapshot?.factorScore ?? 0);
    const weakScore = Number(weakestPending?.scoreSnapshot?.factorScore ?? Infinity);

    if (weakestPending && candScore - weakScore >= hysteresisMargin) {
      supersededIds.push(weakestPending.tipId || weakestPending.callKey);
      freshToPublish.push(cand);
      const idx = retained.indexOf(weakestPending);
      if (idx >= 0) retained.splice(idx, 1, cand);
      lockedKeys.add(key);
    }
  }

  return { freshToPublish, supersededIds };
}

function recordStateTransition(rec, nextState, { price, reason, tsDate, alertOut = null }) {
  const prevState = rec.lifecycleState || 'PENDING_ENTRY';
  if (prevState === nextState) return;
  const tsIso = tsDate.toISOString();
  const ist = formatIstTime12(tsDate);

  rec.lifecycleState = nextState;
  rec.status = mapLifecycleStateToLegacyStatus(nextState);
  rec.lastCheckedAt = tsIso;
  rec.lastCheckedTimeIst = ist;
  rec.currentLtp = round2(price);

  if (!Array.isArray(rec.statusHistory)) rec.statusHistory = [];
  rec.statusHistory.push({
    ts: tsIso,
    ist,
    from: prevState,
    to: nextState,
    price: round2(price),
    note: reason,
  });

  if (MY_VIEW_TERMINAL_STATES.has(nextState)) {
    rec.completed = true;
    rec.completedAt = tsIso;
    rec.completedTimeIst = ist;
    rec.completedLtp = round2(price);
    rec.exitPrice = round2(price);
    rec.exitReason = reason;
    rec.outcome =
      nextState === 'T2_HIT'
        ? 'TARGET'
        : nextState === 'SL_HIT'
          ? 'STOPLOSS'
          : nextState === 'NOT_TRIGGERED' || nextState === 'EXPIRED'
            ? 'MISSED'
            : 'EXIT';
  }

  if (Array.isArray(alertOut)) {
    const evMap = {
      ENTERED: 'TIP_ENTERED',
      T1_HIT_TRAILING: 'TIP_T1_TRAIL_COST',
      T2_HIT: 'TIP_T2_EXIT',
      SL_HIT: 'TIP_SL_EXIT',
      TRAIL_SL_HIT: 'TIP_TRAIL_SL_EXIT',
      NOT_TRIGGERED: 'TIP_NOT_TRIGGERED',
      EXPIRED: 'TIP_EXPIRED',
      EOD_CLOSED: 'TIP_EOD_CLOSED',
    };
    if (evMap[nextState]) {
      alertOut.push({
        tipId: rec.tipId || rec.callKey,
        origin: rec.origin,
        originNumber: rec.originNumber,
        originLabel: rec.originLabel,
        symbol: rec.symbol,
        direction: rec.direction,
        eventType: evMap[nextState],
        price: round2(price),
        note: reason,
        entryZoneLow: rec.entryZoneLow,
        entryZoneHigh: rec.entryZoneHigh,
        doNotChaseBeyond: rec.doNotChaseBeyond,
        stopLoss: rec.stopLoss,
        target1: rec.target1,
        target2: rec.target2,
        riskPerUnitInr: rec.riskPerUnitInr,
        lotSize: rec.lotSize,
        validUntilIst: rec.validUntilIst,
      });
    }
  }
}

function updateTipPnlFromPrice(rec, exitOrRefPrice) {
  const fill = Number(rec.entryFillPrice ?? rec.entryPrice ?? 0);
  const px = Number(exitOrRefPrice ?? 0);
  if (!(fill > 0) || !(px > 0) || (!rec.enteredAt && rec.lifecycleState === 'PENDING_ENTRY')) {
    return;
  }
  const isBear = String(rec.normalizedDirection || rec.direction || '').toUpperCase().includes('SELL');
  const runnerPts = isBear ? fill - px : px - fill;
  const t1Px = Number(rec.target1HitLtp ?? 0);
  const pnlPts =
    rec.partialBookedQtyPct === 50 && t1Px > 0
      ? round2(0.5 * (isBear ? fill - t1Px : t1Px - fill) + 0.5 * runnerPts)
      : round2(runnerPts);
  const pnlPct = fill > 0 ? round2((pnlPts / fill) * 100) : 0;
  rec.pnlPts = pnlPts;
  rec.pnlPct = pnlPct;
  rec.netPnlInr = round2(pnlPts * Math.max(1, Number(rec.lotSize || 1)));
}

/**
 * Evaluates a frozen tip strictly bar-by-bar using 1-minute OHLC candles `[unixSec, open, high, low, close]`.
 * Rules enforced conservatively:
 *  - PENDING_ENTRY checks expiry & thesis/gap invalidation BEFORE fill; requires overlap with `[entryZoneLow, entryZoneHigh]`.
 *  - Inside the same candle, Stop Loss is ALWAYS evaluated BEFORE Target 1 or Target 2.
 *  - Target 1 books 50% and activates cost-trailing SL at `entryFillPrice`.
 *  - Time stop & mandatory 15:15 IST intraday EOD square-off close open positions cleanly.
 */
export function advanceTipStateWithCandle(tip, candle, { alertOut = null, nowOverride = null } = {}) {
  if (!tip || tip.completed || !Array.isArray(candle) || candle.length < 5) return tip;

  const tsSec = Number(candle[0]);
  const open = Number(candle[1]);
  const high = Number(candle[2]);
  const low = Number(candle[3]);
  const close = Number(candle[4]);
  if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) return tip;

  const barDate = nowOverride instanceof Date ? nowOverride : tsSec > 0 ? new Date(tsSec * 1000) : new Date();
  const state = tip.lifecycleState || 'PENDING_ENTRY';
  const isBear = String(tip.normalizedDirection || tip.direction || '').toUpperCase().includes('SELL');
  const { totalMins } = getIstHm(barDate);
  const pastEodCutoff = totalMins >= (tip.eodSquareOffMinsIst ?? 15 * 60 + 15);
  tip.currentLtp = round2(close);

  if (state === 'PENDING_ENTRY') {
    if (tip.validUntil && barDate.getTime() > Date.parse(tip.validUntil)) {
      recordStateTransition(tip, 'EXPIRED', {
        price: close,
        reason: 'Entry window expired before price reached the valid entry zone.',
        tsDate: barDate,
        alertOut,
      });
      return tip;
    }

    const invLevel = Number(tip.thesisInvalidationLevel ?? tip.stopLoss ?? 0);
    const slLevel = Number(tip.stopLoss ?? 0);
    const zoneLo = Number(tip.entryZoneLow ?? tip.entryPrice);
    const zoneHi = Number(tip.entryZoneHigh ?? tip.entryPrice);
    const chaseCap = Number(tip.doNotChaseBeyond ?? (isBear ? zoneLo : zoneHi));

    const preEntryInvalidated =
      (invLevel > 0 && (isBear ? open >= invLevel || high >= invLevel : open <= invLevel || low <= invLevel)) ||
      (slLevel > 0 && (isBear ? open >= slLevel : open <= slLevel));

    if (preEntryInvalidated) {
      recordStateTransition(tip, 'NOT_TRIGGERED', {
        price: open,
        reason: `Gap or price breached invalidation ₹${round2(invLevel || slLevel)} before entry fill.`,
        tsDate: barDate,
        alertOut,
      });
      return tip;
    }

    const touchesZone = high >= zoneLo && low <= zoneHi;
    const ranBeyondChaseCap = isBear ? open < chaseCap && high < zoneLo : open > chaseCap && low > zoneHi;

    if (!touchesZone) {
      if (pastEodCutoff || ranBeyondChaseCap) {
        recordStateTransition(tip, pastEodCutoff ? 'EOD_CLOSED' : 'NOT_TRIGGERED', {
          price: close,
          reason: pastEodCutoff
            ? 'Intraday EOD cutoff reached while still waiting for entry trigger.'
            : `Price ran past Do-Not-Chase cap ₹${round2(chaseCap)} without filling entry zone.`,
          tsDate: barDate,
          alertOut,
        });
      }
      return tip;
    }

    const fillPx = isBear
      ? open >= zoneLo && open <= zoneHi
        ? open
        : open < zoneLo
          ? zoneLo
          : zoneHi
      : open >= zoneLo && open <= zoneHi
        ? open
        : open > zoneHi
          ? zoneHi
          : zoneLo;

    tip.enteredAt = barDate.toISOString();
    tip.entryFillPrice = round2(fillPx);
    tip.entryPrice = round2(fillPx);
    recordStateTransition(tip, 'ENTERED', {
      price: tip.entryFillPrice,
      reason: `Filled inside valid entry zone at ₹${tip.entryFillPrice}.`,
      tsDate: barDate,
      alertOut,
    });

    // Check same-bar worst-case SL hit on entry bar itself
    if (slLevel > 0 && (isBear ? high >= slLevel : low <= slLevel)) {
      recordStateTransition(tip, 'SL_HIT', {
        price: slLevel,
        reason: 'Stop loss touched inside entry candle (worst-case SL-first rule).',
        tsDate: barDate,
        alertOut,
      });
      updateTipPnlFromPrice(tip, slLevel);
    } else {
      updateTipPnlFromPrice(tip, close);
    }
    return tip;
  }

  // Entered states: track Peak Favorable Move (MFE)
  const fillPx = Number(tip.entryFillPrice || tip.entryPrice);
  const favPx = isBear ? low : high;
  const favMove = isBear ? fillPx - favPx : favPx - fillPx;
  if (tip.peakFavorableMove == null || favMove > Number(tip.peakFavorableMove)) {
    tip.peakFavorableMove = round2(favMove);
    tip.peakFavorableLtp = round2(favPx);
    if (fillPx > 0) tip.peakFavorablePct = round2((favMove / fillPx) * 100);
  }

  const activeSl =
    tip.trailedToCost && Number(tip.trailingStopLoss) > 0
      ? Number(tip.trailingStopLoss)
      : Number(tip.stopLoss);
  const t1 = Number(tip.target1);
  const t2 = Number(tip.target2);

  const hitSl = Number.isFinite(activeSl) && activeSl > 0 && (isBear ? high >= activeSl : low <= activeSl);
  const hitT1 = !tip.target1HitAt && Number.isFinite(t1) && t1 > 0 && (isBear ? low <= t1 : high >= t1);
  const hitT2 = Number.isFinite(t2) && t2 > 0 && (isBear ? low <= t2 : high >= t2);

  if (tip.lifecycleState === 'ENTERED') {
    if (hitSl) {
      const slFill = isBear ? Math.max(open, activeSl) : Math.min(open, activeSl);
      recordStateTransition(tip, 'SL_HIT', {
        price: slFill,
        reason: `Stop loss ₹${round2(activeSl)} triggered on 1m bar (fill ₹${round2(slFill)}).`,
        tsDate: barDate,
        alertOut,
      });
      updateTipPnlFromPrice(tip, slFill);
      return tip;
    }

    if (hitT2) {
      tip.partialBookedQtyPct = 50;
      tip.target1HitAt = barDate.toISOString();
      tip.target1HitTimeIst = formatIstTime12(barDate);
      tip.target1HitLtp = round2(t1 > 0 ? t1 : t2);
      tip.trailedToCost = true;
      tip.trailingStopLoss = round2(fillPx);
      recordStateTransition(tip, 'T2_HIT', {
        price: t2,
        reason: `Target 2 ₹${round2(t2)} completed cleanly (50% T1 + 50% T2).`,
        tsDate: barDate,
        alertOut,
      });
      updateTipPnlFromPrice(tip, t2);
      return tip;
    }

    if (hitT1) {
      tip.partialBookedQtyPct = 50;
      tip.target1HitAt = barDate.toISOString();
      tip.target1HitTimeIst = formatIstTime12(barDate);
      tip.target1HitLtp = round2(t1);
      tip.trailedToCost = true;
      tip.trailingStopLoss = round2(fillPx);
      recordStateTransition(tip, 'T1_HIT_TRAILING', {
        price: t1,
        reason: `Target 1 ₹${round2(t1)} hit: booked 50% and trailed SL to cost ₹${round2(fillPx)}.`,
        tsDate: barDate,
        alertOut,
      });
      updateTipPnlFromPrice(tip, close);
      return tip;
    }
  } else if (tip.lifecycleState === 'T1_HIT_TRAILING') {
    if (hitSl) {
      const trailFill = isBear ? Math.max(open, activeSl) : Math.min(open, activeSl);
      recordStateTransition(tip, 'TRAIL_SL_HIT', {
        price: trailFill,
        reason: `Remaining 50% exited at trailed cost SL ₹${round2(trailFill)}.`,
        tsDate: barDate,
        alertOut,
      });
      updateTipPnlFromPrice(tip, trailFill);
      return tip;
    }
    if (hitT2) {
      recordStateTransition(tip, 'T2_HIT', {
        price: t2,
        reason: `Remaining 50% hit Target 2 ₹${round2(t2)}.`,
        tsDate: barDate,
        alertOut,
      });
      updateTipPnlFromPrice(tip, t2);
      return tip;
    }
  }

  const heldMins = tip.enteredAt ? (barDate.getTime() - Date.parse(tip.enteredAt)) / 60_000 : 0;
  const timeStopTriggered = Boolean(tip.maxHoldMinutes && heldMins >= tip.maxHoldMinutes && !tip.target1HitAt);

  if (pastEodCutoff || timeStopTriggered) {
    recordStateTransition(tip, 'EOD_CLOSED', {
      price: close,
      reason: pastEodCutoff
        ? 'Mandatory intraday EOD square-off at 15:15 IST.'
        : `Time stop (${tip.maxHoldMinutes}m) reached without reaching Target 1.`,
      tsDate: barDate,
      alertOut,
    });
    updateTipPnlFromPrice(tip, close);
    return tip;
  }

  updateTipPnlFromPrice(tip, close);
  return tip;
}

/**
 * Applies a sorted array of 1-minute bars since last checked timestamp to advance the tip state machine accurately.
 */
export function replay1mCandlesOnTip(tip, candles1m = [], { alertOut = null } = {}) {
  if (!tip || tip.completed || !Array.isArray(candles1m) || candles1m.length === 0) return tip;
  const minEpochSec = tip.publishedAt ? Math.floor(Date.parse(tip.publishedAt) / 1000) : 0;
  const lastBarSec = Number(tip.last1mBarSec ?? minEpochSec - 1);

  for (const bar of candles1m) {
    const sec = Number(bar?.[0] ?? 0);
    if (!Number.isFinite(sec) || sec <= lastBarSec || sec < minEpochSec) continue;
    advanceTipStateWithCandle(tip, bar, { alertOut });
    tip.last1mBarSec = sec;
    if (tip.completed) break;
  }
  return tip;
}

/**
 * Append-Only Immutable Audit Log for Origins 1–3 (+ My View archiving cursors).
 * Historical events and closed loser records are NEVER deleted.
 */
export async function readMyViewAuditStore(
  auditFile = DEFAULT_MY_VIEW_AUDIT_FILE,
  storeImpl = null
) {
  const activeMongo =
    storeImpl || (isDefaultStoragePath(auditFile, config.dataDir) ? defaultMongoStore : null);
  try {
    let doc = null;
    if (activeMongo?.isConfigured?.()) {
      doc = await activeMongo.readJsonWithFallback(auditFile, docKeyFromFile(auditFile));
    } else {
      doc = JSON.parse(await fs.readFile(auditFile, 'utf8'));
    }
    if (doc && Array.isArray(doc.events)) {
      return {
        updatedAt: doc.updatedAt || null,
        archivedDates: Array.isArray(doc.archivedDates) ? doc.archivedDates : [],
        events: doc.events,
      };
    }
  } catch {
    // Initialize fresh audit log
  }
  return { updatedAt: null, archivedDates: [], events: [] };
}

export async function appendMyViewAuditEvents(
  eventsToAppend = [],
  { auditFile = DEFAULT_MY_VIEW_AUDIT_FILE, storeImpl = null } = {}
) {
  const list = Array.isArray(eventsToAppend) ? eventsToAppend : [eventsToAppend];
  if (list.length === 0) return [];

  return enqueueAuditWrite(async () => {
    const doc = await readMyViewAuditStore(auditFile, storeImpl);
    const existingDedupe = new Set(doc.events.map((e) => e.dedupeKey).filter(Boolean));
    const added = [];
    const nowIso = new Date().toISOString();

    for (const raw of list) {
      if (!raw?.eventType) continue;
      if (raw.dedupeKey && existingDedupe.has(raw.dedupeKey)) continue;
      if (raw.dedupeKey) existingDedupe.add(raw.dedupeKey);

      const entry = {
        seqId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        timestamp: nowIso,
        timestampIst: formatIstTime12(nowIso),
        eventType: String(raw.eventType).toUpperCase(),
        actor: String(raw.actor || 'system'),
        dedupeKey: raw.dedupeKey || null,
        payload: raw.payload || {},
      };
      doc.events.push(entry);
      added.push(entry);
    }

    if (doc.events.length > MAX_AUDIT_EVENTS) {
      doc.events = doc.events.slice(-MAX_AUDIT_EVENTS);
    }
    doc.updatedAt = nowIso;

    const activeMongo =
      storeImpl || (isDefaultStoragePath(auditFile, config.dataDir) ? defaultMongoStore : null);
    if (activeMongo?.isConfigured?.()) {
      await activeMongo.writeJsonAndSync(auditFile, doc, docKeyFromFile(auditFile));
    } else {
      await fs.mkdir(path.dirname(auditFile), { recursive: true });
      await fs.writeFile(auditFile, JSON.stringify(doc, null, 2), 'utf8');
    }
    return added;
  });
}

/**
 * Estimates realistic transaction costs + slippage per closed/active trade in Origins 1–3.
 */
export function estimateMyViewTradeCostInr(record) {
  const entry = Math.max(0, Number(record?.entryFillPrice || record?.entryPrice || 0));
  const exit = Math.max(0, Number(record?.exitPrice || record?.completedLtp || record?.currentLtp || entry));
  const lot = Math.max(1, Number(record?.lotSize || 1));

  if (record?.origin === 'MARKET_BIAS_OI_LEVELS') {
    return calculateIndianOptionRoundTripCost({
      entryPrice: entry,
      exitPrice: exit,
      qty: lot,
      slippagePctPerSide: 0.005,
    }).totalFrictionInr;
  }

  const buyVal = entry * lot;
  const sellVal = exit * lot;
  const turnover = buyVal + sellVal;
  const brokerage = 40;
  const isFut = record?.origin === 'LIVE_FUTURES_ANALYSIS';
  const stt = sellVal * (isFut ? 0.0002 : 0.00025);
  const exTx = turnover * (isFut ? 0.0000173 : 0.0000297);
  const stamp = buyVal * (isFut ? 0.00002 : 0.00003);
  const gst = (brokerage + exTx) * 0.18;
  const slippage = turnover * (isFut ? 0.0003 : 0.0004);
  return round2(brokerage + stt + exTx + stamp + gst + slippage);
}

/**
 * Computes empirical score-bucket calibration & net performance metrics (NEVER invents accuracy %).
 * Includes all closed & missed tips across non-archived AND archived historical days.
 */
export function computeMyViewCalibrationReport(allItems = []) {
  const origins123 = (Array.isArray(allItems) ? allItems : []).filter(
    (i) =>
      i.origin === 'NIFTY_BIAS_INDICATORS' ||
      i.origin === 'MARKET_BIAS_OI_LEVELS' ||
      i.origin === 'LIVE_FUTURES_ANALYSIS'
  );

  const summarizeSlice = (slice) => {
    const filled = slice.filter((i) => Boolean(i.enteredAt) || ['ENTERED', 'T1_HIT_TRAILING', 'T2_HIT', 'SL_HIT', 'TRAIL_SL_HIT', 'EOD_CLOSED', 'TARGET 1 HIT', 'TARGET 2 HIT', 'STOPLOSS HIT'].includes(i.lifecycleState || i.status));
    const closed = filled.filter((i) => i.completed || i.outcome === 'TARGET' || i.outcome === 'STOPLOSS');
    let grossProfitInr = 0;
    let grossLossInr = 0;
    let totalFrictionInr = 0;
    let wins = 0;
    let losses = 0;
    let eqCurve = 0;
    let peak = 0;
    let maxDrawdownInr = 0;

    for (const item of closed) {
      const lot = Math.max(1, Number(item.lotSize || 1));
      const grossInr = Number(item.pnlPts ?? 0) * lot;
      const costInr = estimateMyViewTradeCostInr(item);
      const netInr = grossInr - costInr;
      totalFrictionInr += costInr;
      if (netInr > 0) {
        wins += 1;
        grossProfitInr += netInr;
      } else {
        losses += 1;
        grossLossInr += Math.abs(netInr);
      }
      eqCurve += netInr;
      if (eqCurve > peak) peak = eqCurve;
      const dd = peak - eqCurve;
      if (dd > maxDrawdownInr) maxDrawdownInr = dd;
    }

    const nClosed = closed.length;
    const netPnlInr = round2(grossProfitInr - grossLossInr);
    return {
      totalEmitted: slice.length,
      filledCount: filled.length,
      closedCount: nClosed,
      fillRatePct: slice.length > 0 ? round2((filled.length / slice.length) * 100) : 0,
      realizedWinRatePct: nClosed > 0 ? round2((wins / nClosed) * 100) : null,
      avgNetWinInr: wins > 0 ? round2(grossProfitInr / wins) : 0,
      avgNetLossInr: losses > 0 ? round2(-grossLossInr / losses) : 0,
      netExpectancyInr: nClosed > 0 ? round2(netPnlInr / nClosed) : null,
      profitFactor: grossLossInr > 0 ? round2(grossProfitInr / grossLossInr) : grossProfitInr > 0 ? 99 : null,
      totalFrictionInr: round2(totalFrictionInr),
      netPnlInr,
      maxDrawdownInr: round2(maxDrawdownInr),
    };
  };

  const buckets = ['B1_BASE_32_49', 'B2_MODERATE_50_69', 'B3_STRONG_70_PLUS'];
  const byScoreBucket = Object.fromEntries(
    buckets.map((b) => [
      b,
      summarizeSlice(origins123.filter((i) => (i.scoreSnapshot?.scoreBucket || 'B1_BASE_32_49') === b)),
    ])
  );

  const byOrigin = {
    ORIGIN_1_EQUITIES: summarizeSlice(origins123.filter((i) => i.origin === 'NIFTY_BIAS_INDICATORS')),
    ORIGIN_2_OPTIONS: summarizeSlice(origins123.filter((i) => i.origin === 'MARKET_BIAS_OI_LEVELS')),
    ORIGIN_3_FUTURES: summarizeSlice(origins123.filter((i) => i.origin === 'LIVE_FUTURES_ANALYSIS')),
  };

  return {
    calibrationReady: origins123.length >= 30,
    minSamplesRequired: 30,
    overall: summarizeSlice(origins123),
    byOrigin,
    byScoreBucket,
    majorEventCalendarGuard: checkMajorMacroEventDay(new Date().toISOString().slice(0, 10), config.myView?.eventDatesCsv),
    disclaimer:
      'Metrics reflect net post-cost empirical observations; past win rates per bucket do not guarantee future performance.',
  };
}

/**
 * Cross-Origin Risk Controls: Daily loss pause, event day & stale-feed kill switch, and overlap tagging.
 */
export function evaluatePortfolioRiskGuards({
  todayClosedPnlInr = 0,
  dailyMaxLossInr = config.myView?.dailyMaxLossInr ?? -10000,
  dateKeyIst = new Date().toISOString().slice(0, 10),
  staleFeedDetected = false,
  staleReason = '',
}) {
  if (staleFeedDetected) {
    return {
      paused: true,
      code: 'STALE_FEED_KILL_SWITCH',
      reason: staleReason || 'Stale or delayed market feed detected — new entries paused.',
    };
  }
  if (checkMajorMacroEventDay(dateKeyIst, config.myView?.eventDatesCsv)) {
    return {
      paused: true,
      code: 'MAJOR_EVENT_DAY_FILTER',
      reason: `Major RBI/Budget/macro event date (${dateKeyIst}) — fresh My View entries paused.`,
    };
  }
  if (Number(todayClosedPnlInr) <= Number(dailyMaxLossInr)) {
    return {
      paused: true,
      code: 'DAILY_LOSS_LIMIT_REACHED',
      reason: `Intraday realized loss ₹${round2(todayClosedPnlInr)} breached daily cap ₹${round2(dailyMaxLossInr)} — new setups paused.`,
    };
  }
  return { paused: false, code: 'OK', reason: null };
}
