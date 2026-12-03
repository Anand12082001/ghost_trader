import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import {
  NIFTY_100_SYMBOL_SET,
  NIFTY_500_SYMBOLS,
  NIFTY_50_SYMBOL_SET,
} from '../config/nifty500Universe.js';
import { fetchLtp, fetchOhlc } from './growwClient.js';
import { getIstClock, isNseMarketOpen } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import {
  fetchGrowwPublicBatchOhlc,
  fetchPublicBatchOhlc,
  fetchPublicIntradayCandles,
  fetchTradingViewBatchOhlc,
} from './publicMarketFeed.js';
import { loadSavedSheetData } from './sheetBiasService.js';

export const DEFAULT_GANN_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-nifty500.json'
);

export const DEFAULT_GANN_STATE_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-session-state.json'
);

const GANN_CACHE_TTL_MS = 5_000;
const GROWW_FORBIDDEN_COOLDOWN_MS = 10 * 60_000;
const MAX_GANN_ERROR_PCT = 0.002; // Strictly <= 0.002% tolerance allowed for stock filtering
let lastGannCache = { key: '', timestamp: 0, payload: null };
const inFlightGannScans = new Map();
const growwForbiddenUntilByToken = new Map();

function isGrowwLiveDataBlockedError(err) {
  const status = Number(err?.statusCode ?? 0);
  const msg = String(err?.message || '');
  return (
    status === 401 ||
    status === 403 ||
    /access forbidden|plan excludes|live data/i.test(msg)
  );
}

async function loadSavedGannSnapshot(gannFile, storeImpl = mongoStore) {
  try {
    const parsed = await storeImpl.readJsonWithFallback(gannFile, docKeyFromFile(gannFile));
    return parsed && Array.isArray(parsed.stocks) && parsed.stocks.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

// Exact coordinate mapping for each 45-degree step (0..24) in the 7x7 Square of 9 matrix
const RING_COORDS = [
  [3, 3], // 0: center (base^2)
  [3, 2], [2, 2], [2, 3], [2, 4], [3, 4], [4, 4], [4, 3], [4, 2], // Ring 1 (+0.125 .. +1.0)
  [3, 1], [1, 1], [1, 3], [1, 5], [3, 5], [5, 5], [5, 3], [5, 1], // Ring 2 (+1.125 .. +2.0)
  [3, 0], [0, 0], [0, 3], [0, 6], [3, 6], [6, 6], [6, 3], [6, 0], // Ring 3 (+2.125 .. +3.0)
];

function round2(val) {
  return Number.isFinite(Number(val)) ? Number(Number(val).toFixed(2)) : 0;
}

function round4(val) {
  return Number.isFinite(Number(val)) ? Number(Number(val).toFixed(4)) : 0;
}

function sqAtRoot(root) {
  return root * root;
}

/**
 * Exact Gann Square of 9 Intraday Calculator using Recommendation Levels:
 * - sellStepIdx = floor(sqrt(price) / 0.125), buyStepIdx = sellStepIdx + 1
 * - Buy Recommendation: buyAbove + buyTargets (R1..R4 * 0.9995) + buyStoploss (sellBelow)
 * - Sell Recommendation: sellBelow + sellTargets (S1..S4 * 1.0005) + sellStoploss (buyAbove)
 */
export function calculateGannSquareOf9(priceInput) {
  const price = Number(priceInput);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error('Price must be a positive number for Gann Square of 9 calculation.');
  }

  const sr = Math.sqrt(price);
  const sellStepIdx = Math.floor(sr / 0.125);
  const buyStepIdx = sellStepIdx + 1;

  const sellRoot = sellStepIdx * 0.125;
  const buyRoot = buyStepIdx * 0.125;

  const buyEntry = round2(sqAtRoot(buyRoot));
  const sellEntry = round2(sqAtRoot(sellRoot));

  const resistances = [1, 2, 3, 4, 5].map((k) => round2(sqAtRoot((buyStepIdx + k) * 0.125)));
  const supports = [1, 2, 3, 4, 5].map((k) =>
    round2(sqAtRoot(Math.max(0.125, (sellStepIdx - k) * 0.125)))
  );

  // Target buffer factors (0.9995 on Buy, 1.0005 on Sell) match PivotTrading Recommendation Box
  const buyTargets = [1, 2, 3, 4].map((k) => round2(sqAtRoot((buyStepIdx + k) * 0.125) * 0.9995));
  const sellTargets = [1, 2, 3, 4].map((k) =>
    round2(sqAtRoot(Math.max(0.125, (sellStepIdx - k) * 0.125)) * 1.0005)
  );

  // Construct 7x7 visual matrix centered at floor(sqrt(price)) - 1
  const baseRoot = Math.max(0, Math.floor(sr) - 1);
  const grid = Array.from({ length: 7 }, (_, r) =>
    Array.from({ length: 7 }, (__, c) => {
      const isDiag = r === c || r + c === 6;
      const isCardinal = r === 3 || c === 3;
      let kind = 'empty';
      if (r === 3 && c === 3) kind = 'center';
      else if (isDiag) kind = 'diagonal';
      else if (isCardinal) kind = 'cardinal';
      return {
        row: r,
        col: c,
        value: null,
        kind,
        isLtpMarker: false,
        isBuyEntry: false,
        isSellEntry: false,
      };
    })
  );

  for (let step = 0; step < RING_COORDS.length; step++) {
    const [r, c] = RING_COORDS[step];
    const val = round2(sqAtRoot(baseRoot + step * 0.125));
    grid[r][c].value = val;
    if (Math.abs(val - buyEntry) < 0.02) grid[r][c].isBuyEntry = true;
    if (Math.abs(val - sellEntry) < 0.02) grid[r][c].isSellEntry = true;
  }

  // Place yellow reference LTP marker cleanly between/beside sellEntry and buyEntry cells
  const baseStep = Math.round(baseRoot / 0.125);
  const sellLocal = sellStepIdx - baseStep;
  const buyLocal = buyStepIdx - baseStep;
  if (sellLocal >= 0 && buyLocal < RING_COORDS.length) {
    const [r1, c1] = RING_COORDS[sellLocal] || [1, 3];
    const [r2, c2] = RING_COORDS[buyLocal] || [1, 5];
    const mr = Math.round((r1 + r2) / 2);
    const mc = Math.round((c1 + c2) / 2);
    if (r1 === r2 || c1 === c2) {
      if (grid[mr]?.[mc] && grid[mr][mc].value === null) {
        grid[mr][mc].value = round2(price);
        grid[mr][mc].kind = 'ltp';
        grid[mr][mc].isLtpMarker = true;
      }
    }
    if (!grid.flat().some((cell) => cell.isLtpMarker)) {
      const neighbors = [
        [r1, c2],
        [r2, c1],
        [r2, Math.max(0, c2 - 1)],
        [Math.max(0, r2 - 1), c2],
        [r1, Math.min(6, c1 + 1)],
      ];
      for (const [nr, nc] of neighbors) {
        if (grid[nr]?.[nc] && grid[nr][nc].value === null) {
          grid[nr][nc].value = round2(price);
          grid[nr][nc].kind = 'ltp';
          grid[nr][nc].isLtpMarker = true;
          break;
        }
      }
    }
  }

  return {
    referencePrice: round2(price),
    sqrtPrice: Number(sr.toFixed(4)),
    baseSquare: round2(baseRoot * baseRoot),
    buyEntry,
    buyTargets,
    buyStopLoss: sellEntry,
    sellEntry,
    sellTargets,
    sellStopLoss: buyEntry,
    recommendation: {
      buyAbove: buyEntry,
      buyTargets,
      buyStoploss: sellEntry,
      sellBelow: sellEntry,
      sellTargets,
      sellStoploss: buyEntry,
    },
    resistances,
    supports,
    grid,
  };
}

function findClosestAccurateLevel(extremePrice, levels = []) {
  let best = null;
  let minErrPct = Infinity;
  for (const lvl of levels) {
    if (!(lvl.price > 0)) continue;
    const diff = Math.abs(extremePrice - lvl.price);
    const rawErrPct = (diff / lvl.price) * 100;
    if (rawErrPct <= MAX_GANN_ERROR_PCT + 1e-12 && rawErrPct < minErrPct) {
      minErrPct = rawErrPct;
      best = {
        ...lvl,
        diff: round2(diff),
        errPct: round4(rawErrPct),
      };
    }
  }
  return best;
}

function computeTargetsHit(side, bestPrice, targets = []) {
  if (!(bestPrice > 0) || !Array.isArray(targets) || targets.length === 0) return [];
  const hit = [];
  for (let i = 0; i < targets.length; i += 1) {
    const t = Number(targets[i]);
    if (!(t > 0)) continue;
    const achieved = side === 'SELL' ? bestPrice <= t : bestPrice >= t;
    if (achieved) hit.push(`T${i + 1}`);
  }
  return hit;
}

function computeDirectionalMovePct(side, entryRefPrice, targetPrice) {
  if (!(entryRefPrice > 0) || !(targetPrice > 0)) return 0;
  const raw =
    side === 'SELL'
      ? ((entryRefPrice - targetPrice) / entryRefPrice) * 100
      : ((targetPrice - entryRefPrice) / entryRefPrice) * 100;
  return round2(raw);
}

export function extractGannChartTimings({
  candles = [],
  dateKey = getIstClock().dateKey,
  high = null,
  low = null,
  matchedLevelPrice = null,
  side = null,
} = {}) {
  const todayCandles = (Array.isArray(candles) ? candles : []).filter((c) => {
    const tsSec = Number(c?.[0]);
    if (!Number.isFinite(tsSec) || tsSec <= 0) return false;
    return getIstClock(new Date(tsSec * 1000)).dateKey === dateKey;
  });

  if (todayCandles.length < 2) return null;

  let maxHigh = -Infinity;
  let minLow = Infinity;
  for (const c of todayCandles) {
    const cHigh = Number(c[2]);
    const cLow = Number(c[3]);
    if (Number.isFinite(cHigh) && cHigh > maxHigh) maxHigh = cHigh;
    if (Number.isFinite(cLow) && cLow < minLow) minLow = cLow;
  }

  const targetHigh = Number(high) > 0 ? Number(high) : maxHigh;
  const targetLow = Number(low) > 0 ? Number(low) : minLow;

  const highTol = Math.max(0.01, targetHigh * 0.0002);
  let highIdx = todayCandles.findIndex((c) => Math.abs(Number(c[2]) - targetHigh) <= highTol);
  if (highIdx < 0) {
    highIdx = todayCandles.findIndex((c) => Number(c[2]) === maxHigh);
  }

  const lowTol = Math.max(0.01, targetLow * 0.0002);
  let lowIdx = todayCandles.findIndex((c) => Math.abs(Number(c[3]) - targetLow) <= lowTol);
  if (lowIdx < 0) {
    lowIdx = todayCandles.findIndex((c) => Number(c[3]) === minLow);
  }

  const highKeptTime =
    highIdx >= 0 ? new Date(Number(todayCandles[highIdx][0]) * 1000).toISOString() : null;
  const lowKeptTime =
    lowIdx >= 0 ? new Date(Number(todayCandles[lowIdx][0]) * 1000).toISOString() : null;

  let gannEntryTime = null;
  const levelNum = Number(matchedLevelPrice);
  if (side === 'SELL' && highIdx >= 0) {
    const refPeak = Number(todayCandles[highIdx][2]) || targetHigh;
    for (let i = highIdx; i < todayCandles.length; i += 1) {
      const cClose = Number(todayCandles[i][4]);
      if (Number.isFinite(cClose) && cClose < refPeak && (!(levelNum > 0) || cClose <= levelNum)) {
        gannEntryTime = new Date(Number(todayCandles[i][0]) * 1000).toISOString();
        break;
      }
    }
    if (!gannEntryTime) gannEntryTime = highKeptTime;
  } else if (side === 'BUY' && lowIdx >= 0) {
    const refBottom = Number(todayCandles[lowIdx][3]) || targetLow;
    for (let i = lowIdx; i < todayCandles.length; i += 1) {
      const cClose = Number(todayCandles[i][4]);
      if (Number.isFinite(cClose) && cClose > refBottom && (!(levelNum > 0) || cClose >= levelNum)) {
        gannEntryTime = new Date(Number(todayCandles[i][0]) * 1000).toISOString();
        break;
      }
    }
    if (!gannEntryTime) gannEntryTime = lowKeptTime;
  }

  return {
    highKeptTime,
    lowKeptTime,
    gannEntryTime,
  };
}

function buildSideTrackRecord({
  symbol,
  indexGroup,
  side,
  state,
  liveRow,
  nowMs,
}) {
  const isSell = side === 'SELL';
  const entryTime =
    (isSell ? state?.sellGannEntryTime || state?.sellEnteredAt : state?.buyGannEntryTime || state?.buyEnteredAt) ||
    null;
  if (!entryTime) return null;

  const isBroken = Boolean(isSell ? state?.sellBrokenForDay : state?.buyBrokenForDay);
  const removedTime = isBroken ? (isSell ? state?.sellRemovedAt : state?.buyRemovedAt) || null : null;
  const prevClose =
    Number(
      liveRow?.prevClose ??
        (isSell ? state?.sellPrevClose : state?.buyPrevClose) ??
        state?.prevClose
    ) || null;
  const highKeptTime =
    (isSell ? state?.sellHighKeptTime : state?.buyHighKeptTime) || state?.highKeptTime || null;
  const lowKeptTime =
    (isSell ? state?.sellLowKeptTime : state?.buyLowKeptTime) || state?.lowKeptTime || null;
  const entryPrice = Number(isSell ? state?.sellEntryPrice : state?.buyEntryPrice) || null;
  const entryLtp = Number(isSell ? state?.sellEntryLtp : state?.buyEntryLtp) || entryPrice;
  const stopLoss = Number(isSell ? state?.sellStopLoss : state?.buyStopLoss) || null;
  const targets = Array.isArray(isSell ? state?.sellTargets : state?.buyTargets)
    ? isSell
      ? state.sellTargets
      : state.buyTargets
    : [];
  const bestPrice =
    Number(isSell ? state?.sellBestPrice : state?.buyBestPrice) || entryLtp || entryPrice;
  const storedHit = isSell ? state?.sellTargetsHit : state?.buyTargetsHit;
  const targetsHit = Array.isArray(storedHit)
    ? storedHit
    : computeTargetsHit(side, bestPrice, targets);
  const exitLtp = isBroken ? Number(isSell ? state?.sellExitLtp : state?.buyExitLtp) || null : null;
  const currentLtp = Number(liveRow?.ltp ?? (isSell ? state?.sellLastLtp : state?.buyLastLtp) ?? entryLtp) || null;
  const evalRefLtp = isBroken ? exitLtp ?? currentLtp : currentLtp;

  const entryMs = Date.parse(entryTime);
  const endMs = removedTime ? Date.parse(removedTime) : nowMs;
  const durationMs =
    Number.isFinite(entryMs) && Number.isFinite(endMs) ? Math.max(0, endMs - entryMs) : 0;

  let status = 'ACTIVE';
  if (isBroken) {
    status = 'REMOVED';
  } else if (targetsHit.length > 0) {
    status = 'TARGET HIT';
  }

  return {
    id: `${symbol}:${side}`,
    symbol,
    indexGroup: indexGroup || (NIFTY_50_SYMBOL_SET.has(symbol) ? 'NIFTY 50' : NIFTY_100_SYMBOL_SET.has(symbol) ? 'NIFTY NEXT 50' : 'NIFTY 500'),
    side,
    signal: isBroken
      ? isSell
        ? 'REMOVED (CROSSED HIGH)'
        : 'REMOVED (BROKE LOW)'
      : isSell
        ? 'GANN SELL (RES HIGH)'
        : 'GANN BUY (SUP LOW)',
    status,
    prevClose,
    matchedLevelName: (isSell ? state?.sellMatchedName : state?.buyMatchedName) || '—',
    matchedLevelPrice: Number(isSell ? state?.sellMatchedPrice : state?.buyMatchedPrice) || null,
    errPct:
      state && (isSell ? state.sellErrPct : state.buyErrPct) != null
        ? Number(isSell ? state.sellErrPct : state.buyErrPct)
        : null,
    entryTime,
    gannEntryTime: entryTime,
    highKeptTime,
    lowKeptTime,
    extremeKeptTime: isSell ? highKeptTime : lowKeptTime,
    removedTime,
    durationMs,
    entryPrice,
    entryLtp,
    exitLtp,
    currentLtp,
    stopLoss,
    targets,
    targetsHit,
    highestTargetHit: targetsHit.length ? targetsHit[targetsHit.length - 1] : null,
    bestPrice,
    bestMovePct: computeDirectionalMovePct(side, entryLtp, bestPrice),
    currentMovePct: computeDirectionalMovePct(side, entryLtp, evalRefLtp),
    removalReason: isBroken
      ? (isSell ? state?.sellRemovalReason : state?.buyRemovalReason) ||
        liveRow?.accurateReason ||
        null
      : null,
  };
}

/**
 * Evaluates a stock strictly by accurate Gann Recommendation Resistance-High (SELL)
 * or Support-Low (BUY) rules, and immediately removes any signal if its kept High
 * is subsequently crossed upward (for SELL) or kept Low is broken downward (for BUY).
 */
export function evaluateStockGannEntry(stock, prevState = null, { nowIso = new Date().toISOString() } = {}) {
  const symbol = String(stock.symbol || stock.trading_symbol || '')
    .replace(/^NSE:/, '')
    .replace(/^NSE_/, '')
    .trim()
    .toUpperCase();

  const ltp = round2(stock.ltp);
  const open = round2(stock.open ?? ltp);
  const high = round2(stock.high ?? ltp);
  const low = round2(stock.low ?? ltp);
  const prevClose = round2(stock.prevClose);
  const pctChange = prevClose > 0 ? round2(((ltp - prevClose) / prevClose) * 100) : 0;

  if (prevClose <= 0 || ltp <= 0) {
    return null;
  }

  const gann = calculateGannSquareOf9(prevClose);
  const { buyEntry, sellEntry, buyTargets, sellTargets, buyStopLoss, sellStopLoss } = gann;

  // All Recommendation Levels calculated from Prev Day Close
  const resRecLevels = [
    { id: 'R0', name: 'Rec Buy Above (R0)', price: buyEntry, idx: 0 },
    { id: 'R1', name: 'Rec Buy T1 (R1)', price: buyTargets[0], idx: 1 },
    { id: 'R2', name: 'Rec Buy T2 (R2)', price: buyTargets[1], idx: 2 },
    { id: 'R3', name: 'Rec Buy T3 (R3)', price: buyTargets[2], idx: 3 },
    { id: 'R4', name: 'Rec Buy T4 (R4)', price: buyTargets[3], idx: 4 },
  ];

  const supRecLevels = [
    { id: 'S0', name: 'Rec Sell Below (S0)', price: sellEntry, idx: 0 },
    { id: 'S1', name: 'Rec Sell T1 (S1)', price: sellTargets[0], idx: 1 },
    { id: 'S2', name: 'Rec Sell T2 (S2)', price: sellTargets[1], idx: 2 },
    { id: 'S3', name: 'Rec Sell T3 (S3)', price: sellTargets[2], idx: 3 },
    { id: 'S4', name: 'Rec Sell T4 (S4)', price: sellTargets[3], idx: 4 },
  ];

  // Check if previous session state kept a Resistance High that was now crossed upward -> REMOVE IMMEDIATELY
  const crossedPrevSellHigh =
    prevState?.sellKeptHigh != null &&
    (high > prevState.sellKeptHigh || ltp > prevState.sellKeptHigh);
  const wasSellBrokenAlready = Boolean(prevState?.sellBrokenForDay);

  // Check if previous session state kept a Support Low that was now broken downward -> REMOVE IMMEDIATELY
  const brokePrevBuyLow =
    prevState?.buyKeptLow != null &&
    (low < prevState.buyKeptLow || ltp < prevState.buyKeptLow);
  const wasBuyBrokenAlready = Boolean(prevState?.buyBrokenForDay);

  // Match High against Gann Resistance Recommendation values & Low against Gann Support Recommendation values
  const resMatchRaw = findClosestAccurateLevel(high, resRecLevels);
  const supMatchRaw = findClosestAccurateLevel(low, supRecLevels);

  // SELL valid ONLY if:
  // 1) High accurately hits a Gann Resistance Recommendation level
  // 2) Current LTP is strictly rejecting below High & at/below that Resistance (has not crossed above High)
  // 3) Earlier kept Gann Resistance High has NOT been broken today
  const canSell =
    Boolean(resMatchRaw) &&
    ltp < high &&
    ltp <= resMatchRaw.price &&
    !crossedPrevSellHigh &&
    !wasSellBrokenAlready;

  // BUY valid ONLY if:
  // 1) Low accurately hits a Gann Support Recommendation level
  // 2) Current LTP is bouncing strictly above Low & at/above that Support (has not broken below Low)
  // 3) Earlier kept Gann Support Low has NOT been broken today
  const canBuy =
    Boolean(supMatchRaw) &&
    ltp > low &&
    ltp >= supMatchRaw.price &&
    !brokePrevBuyLow &&
    !wasBuyBrokenAlready;

  let signal = 'NO GANN H/L MATCH';
  let direction = 'NEUTRAL';
  let isTriggered = false;
  let isAccurateEntry = false;
  let matchedLevel = null;
  let activeEntry = null;
  let activeStopLoss = null;
  let activeTargets = [];
  let accurateReason = '';
  let removalStatus = null;
  let priorityScore = 0;

  // Build updated session state for persistent high/low invalidation & end-to-end tracking
  const nextState = {
    prevClose,
    highKeptTime:
      prevState?.chartSyncedHigh === high && prevState?.highKeptTime
        ? prevState.highKeptTime
        : prevState?.highKeptTime || nowIso,
    lowKeptTime:
      prevState?.chartSyncedLow === low && prevState?.lowKeptTime
        ? prevState.lowKeptTime
        : prevState?.lowKeptTime || nowIso,
    chartSyncedHigh: prevState?.chartSyncedHigh ?? null,
    chartSyncedLow: prevState?.chartSyncedLow ?? null,

    sellPrevClose: prevState?.sellPrevClose ?? null,
    sellKeptHigh: prevState?.sellKeptHigh ?? null,
    sellMatchedName: prevState?.sellMatchedName ?? null,
    sellMatchedPrice: prevState?.sellMatchedPrice ?? null,
    sellErrPct: prevState?.sellErrPct ?? null,
    sellBrokenForDay: Boolean(prevState?.sellBrokenForDay),
    brokenSellHigh: prevState?.brokenSellHigh ?? null,
    sellEnteredAt: prevState?.sellEnteredAt ?? null,
    sellGannEntryTime: prevState?.sellGannEntryTime ?? null,
    sellHighKeptTime: prevState?.sellHighKeptTime ?? null,
    sellLowKeptTime: prevState?.sellLowKeptTime ?? null,
    sellEntryPrice: prevState?.sellEntryPrice ?? null,
    sellEntryLtp: prevState?.sellEntryLtp ?? null,
    sellStopLoss: prevState?.sellStopLoss ?? null,
    sellTargets: Array.isArray(prevState?.sellTargets) ? prevState.sellTargets : [],
    sellBestPrice: prevState?.sellBestPrice ?? null,
    sellTargetsHit: Array.isArray(prevState?.sellTargetsHit) ? prevState.sellTargetsHit : [],
    sellRemovedAt: prevState?.sellRemovedAt ?? null,
    sellExitLtp: prevState?.sellExitLtp ?? null,
    sellLastLtp: ltp,
    sellRemovalReason: prevState?.sellRemovalReason ?? null,

    buyPrevClose: prevState?.buyPrevClose ?? null,
    buyKeptLow: prevState?.buyKeptLow ?? null,
    buyMatchedName: prevState?.buyMatchedName ?? null,
    buyMatchedPrice: prevState?.buyMatchedPrice ?? null,
    buyErrPct: prevState?.buyErrPct ?? null,
    buyBrokenForDay: Boolean(prevState?.buyBrokenForDay),
    brokenBuyLow: prevState?.brokenBuyLow ?? null,
    buyEnteredAt: prevState?.buyEnteredAt ?? null,
    buyGannEntryTime: prevState?.buyGannEntryTime ?? null,
    buyHighKeptTime: prevState?.buyHighKeptTime ?? null,
    buyLowKeptTime: prevState?.buyLowKeptTime ?? null,
    buyEntryPrice: prevState?.buyEntryPrice ?? null,
    buyEntryLtp: prevState?.buyEntryLtp ?? null,
    buyStopLoss: prevState?.buyStopLoss ?? null,
    buyTargets: Array.isArray(prevState?.buyTargets) ? prevState.buyTargets : [],
    buyBestPrice: prevState?.buyBestPrice ?? null,
    buyTargetsHit: Array.isArray(prevState?.buyTargetsHit) ? prevState.buyTargetsHit : [],
    buyRemovedAt: prevState?.buyRemovedAt ?? null,
    buyExitLtp: prevState?.buyExitLtp ?? null,
    buyLastLtp: ltp,
    buyRemovalReason: prevState?.buyRemovalReason ?? null,
  };

  if (crossedPrevSellHigh) {
    nextState.sellBrokenForDay = true;
    nextState.brokenSellHigh = prevState.sellKeptHigh;
    nextState.sellEnteredAt = prevState?.sellEnteredAt || nowIso;
    nextState.sellRemovedAt = prevState?.sellRemovedAt || nowIso;
    nextState.sellExitLtp = prevState?.sellExitLtp ?? ltp;
    removalStatus = {
      side: 'SELL',
      keptExtreme: prevState.sellKeptHigh,
      currentHigh: high,
      currentLtp: ltp,
      levelName: prevState.sellMatchedName,
      reason: `Removed from SELL: crossed kept High ₹${Number(prevState.sellKeptHigh).toFixed(2)} (now High ₹${high.toFixed(2)}, LTP ₹${ltp.toFixed(2)})`,
    };
    nextState.sellRemovalReason = prevState?.sellRemovalReason || removalStatus.reason;
  }

  if (brokePrevBuyLow) {
    nextState.buyBrokenForDay = true;
    nextState.brokenBuyLow = prevState.buyKeptLow;
    nextState.buyEnteredAt = prevState?.buyEnteredAt || nowIso;
    nextState.buyRemovedAt = prevState?.buyRemovedAt || nowIso;
    nextState.buyExitLtp = prevState?.buyExitLtp ?? ltp;
    const buyReason = `Removed from BUY: broke kept Low ₹${Number(prevState.buyKeptLow).toFixed(2)} (now Low ₹${low.toFixed(2)}, LTP ₹${ltp.toFixed(2)})`;
    nextState.buyRemovalReason = prevState?.buyRemovalReason || buyReason;
    if (!removalStatus) {
      removalStatus = {
        side: 'BUY',
        keptExtreme: prevState.buyKeptLow,
        currentLow: low,
        currentLtp: ltp,
        levelName: prevState.buyMatchedName,
        reason: buyReason,
      };
    }
  }

  // Decide final signal cleanly when both canBuy & canSell or single side matches
  let chosenSide = null;
  if (canSell && canBuy) {
    if (resMatchRaw.errPct < supMatchRaw.errPct) chosenSide = 'SELL';
    else if (supMatchRaw.errPct < resMatchRaw.errPct) chosenSide = 'BUY';
    else chosenSide = ltp <= prevClose ? 'SELL' : 'BUY';
  } else if (canSell) {
    chosenSide = 'SELL';
  } else if (canBuy) {
    chosenSide = 'BUY';
  }

  if (chosenSide === 'SELL') {
    direction = 'SELL';
    signal = 'GANN SELL (RES HIGH)';
    isTriggered = true;
    isAccurateEntry = true;
    matchedLevel = resMatchRaw;
    activeEntry = prevState?.sellEnteredAt ? prevState.sellEntryPrice || round2(high) : round2(high);
    activeStopLoss = prevState?.sellEnteredAt
      ? prevState.sellStopLoss || round2(Math.max(high, resMatchRaw.price))
      : round2(Math.max(high, resMatchRaw.price));
    // Target lower Recommendation Levels below current LTP (lock entry targets on first trigger)
    const allLowerRec = [sellEntry, ...sellTargets].filter((p) => p < ltp);
    const freshTargets = (allLowerRec.length ? allLowerRec : [sellEntry, ...sellTargets]).slice(0, 4);
    activeTargets =
      prevState?.sellEnteredAt && Array.isArray(prevState.sellTargets) && prevState.sellTargets.length
        ? prevState.sellTargets
        : freshTargets;
    accurateReason = `High ₹${high.toFixed(2)} matched ${resMatchRaw.name} ₹${resMatchRaw.price.toFixed(
      2
    )} (${resMatchRaw.errPct.toFixed(4)}%) & LTP ₹${ltp.toFixed(2)} holding below High`;
    priorityScore = Math.max(10, 120 - resMatchRaw.errPct * 5000);

    const bestPrice =
      prevState?.sellEnteredAt && prevState.sellBestPrice != null
        ? Math.min(Number(prevState.sellBestPrice), ltp)
        : ltp;
    nextState.sellPrevClose = prevClose;
    nextState.sellKeptHigh = high;
    nextState.sellMatchedName = resMatchRaw.name;
    nextState.sellMatchedPrice = resMatchRaw.price;
    nextState.sellErrPct = round2(resMatchRaw.errPct * 100) / 100;
    nextState.sellEnteredAt = prevState?.sellEnteredAt || nowIso;
    nextState.sellGannEntryTime = prevState?.sellGannEntryTime || nextState.sellEnteredAt;
    nextState.sellHighKeptTime =
      prevState?.sellKeptHigh === high && prevState?.sellHighKeptTime
        ? prevState.sellHighKeptTime
        : nextState.highKeptTime;
    nextState.sellLowKeptTime =
      prevState?.sellLowKeptTime || nextState.lowKeptTime;
    nextState.sellEntryPrice = activeEntry;
    nextState.sellEntryLtp = prevState?.sellEnteredAt ? prevState.sellEntryLtp || ltp : ltp;
    nextState.sellStopLoss = activeStopLoss;
    nextState.sellTargets = activeTargets;
    nextState.sellBestPrice = round2(bestPrice);
    nextState.sellTargetsHit = computeTargetsHit('SELL', bestPrice, activeTargets);
    nextState.sellRemovedAt = null;
    nextState.sellExitLtp = null;
  } else if (chosenSide === 'BUY') {
    direction = 'BUY';
    signal = 'GANN BUY (SUP LOW)';
    isTriggered = true;
    isAccurateEntry = true;
    matchedLevel = supMatchRaw;
    activeEntry = prevState?.buyEnteredAt ? prevState.buyEntryPrice || round2(low) : round2(low);
    activeStopLoss = prevState?.buyEnteredAt
      ? prevState.buyStopLoss || round2(Math.min(low, supMatchRaw.price))
      : round2(Math.min(low, supMatchRaw.price));
    // Target upper Recommendation Levels above current LTP (lock entry targets on first trigger)
    const allUpperRec = [buyEntry, ...buyTargets].filter((p) => p > ltp);
    const freshTargets = (allUpperRec.length ? allUpperRec : [buyEntry, ...buyTargets]).slice(0, 4);
    activeTargets =
      prevState?.buyEnteredAt && Array.isArray(prevState.buyTargets) && prevState.buyTargets.length
        ? prevState.buyTargets
        : freshTargets;
    accurateReason = `Low ₹${low.toFixed(2)} matched ${supMatchRaw.name} ₹${supMatchRaw.price.toFixed(
      2
    )} (${supMatchRaw.errPct.toFixed(4)}%) & LTP ₹${ltp.toFixed(2)} holding above Low`;
    priorityScore = Math.max(10, 120 - supMatchRaw.errPct * 5000);

    const bestPrice =
      prevState?.buyEnteredAt && prevState.buyBestPrice != null
        ? Math.max(Number(prevState.buyBestPrice), ltp)
        : ltp;
    nextState.buyPrevClose = prevClose;
    nextState.buyKeptLow = low;
    nextState.buyMatchedName = supMatchRaw.name;
    nextState.buyMatchedPrice = supMatchRaw.price;
    nextState.buyErrPct = round2(supMatchRaw.errPct * 100) / 100;
    nextState.buyEnteredAt = prevState?.buyEnteredAt || nowIso;
    nextState.buyGannEntryTime = prevState?.buyGannEntryTime || nextState.buyEnteredAt;
    nextState.buyLowKeptTime =
      prevState?.buyKeptLow === low && prevState?.buyLowKeptTime
        ? prevState.buyLowKeptTime
        : nextState.lowKeptTime;
    nextState.buyHighKeptTime =
      prevState?.buyHighKeptTime || nextState.highKeptTime;
    nextState.buyEntryPrice = activeEntry;
    nextState.buyEntryLtp = prevState?.buyEnteredAt ? prevState.buyEntryLtp || ltp : ltp;
    nextState.buyStopLoss = activeStopLoss;
    nextState.buyTargets = activeTargets;
    nextState.buyBestPrice = round2(bestPrice);
    nextState.buyTargetsHit = computeTargetsHit('BUY', bestPrice, activeTargets);
    nextState.buyRemovedAt = null;
    nextState.buyExitLtp = null;
  } else if (removalStatus) {
    signal = removalStatus.side === 'SELL' ? 'REMOVED (CROSSED HIGH)' : 'REMOVED (BROKE LOW)';
    accurateReason = removalStatus.reason;
  } else if (wasSellBrokenAlready || wasBuyBrokenAlready) {
    signal = wasSellBrokenAlready ? 'REMOVED (CROSSED HIGH)' : 'REMOVED (BROKE LOW)';
    accurateReason = wasSellBrokenAlready
      ? prevState.sellRemovalReason || `Earlier Gann Resistance High ₹${Number(prevState.brokenSellHigh).toFixed(2)} was crossed`
      : prevState.buyRemovalReason || `Earlier Gann Support Low ₹${Number(prevState.brokenBuyLow).toFixed(2)} was broken`;
  } else {
    accurateReason = `High ₹${high.toFixed(2)} / Low ₹${low.toFixed(
      2
    )} did not reject accurately at Gann Recommendation levels`;
  }

  const indexGroup = NIFTY_50_SYMBOL_SET.has(symbol)
    ? 'NIFTY 50'
    : NIFTY_100_SYMBOL_SET.has(symbol)
      ? 'NIFTY NEXT 50'
      : 'NIFTY 500';

  const nowMs = Date.parse(nowIso) || Date.now();
  const isRemoved = Boolean(removalStatus || wasSellBrokenAlready || wasBuyBrokenAlready);
  const trackEntries = [];
  if (nextState.sellEnteredAt) {
    const tSell = buildSideTrackRecord({ symbol, indexGroup, side: 'SELL', state: nextState, liveRow: { ltp, accurateReason }, nowMs });
    if (tSell) trackEntries.push(tSell);
  }
  if (nextState.buyEnteredAt) {
    const tBuy = buildSideTrackRecord({ symbol, indexGroup, side: 'BUY', state: nextState, liveRow: { ltp, accurateReason }, nowMs });
    if (tBuy) trackEntries.push(tBuy);
  }

  let primaryTrack = null;
  if (chosenSide === 'SELL') {
    primaryTrack = trackEntries.find((t) => t.side === 'SELL') || null;
  } else if (chosenSide === 'BUY') {
    primaryTrack = trackEntries.find((t) => t.side === 'BUY') || null;
  } else if (removalStatus) {
    primaryTrack = trackEntries.find((t) => t.side === removalStatus.side) || trackEntries[0] || null;
  } else if (isRemoved) {
    primaryTrack =
      trackEntries.find((t) => t.side === (wasSellBrokenAlready ? 'SELL' : 'BUY')) ||
      trackEntries[0] ||
      null;
  } else {
    primaryTrack = trackEntries[0] || null;
  }

  return {
    symbol,
    indexGroup,
    prevClose,
    open,
    high,
    low,
    ltp,
    pctChange,
    buyEntry,
    buyTargets,
    buyStopLoss,
    sellEntry,
    sellTargets,
    sellStopLoss,
    resistances: gann.resistances,
    supports: gann.supports,
    matchedLevel,
    signal,
    direction,
    isTriggered,
    isAccurateEntry,
    isRemoved,
    removalStatus,
    activeEntry,
    activeStopLoss,
    activeTargets,
    accurateReason,
    entryTime: primaryTrack?.entryTime || null,
    gannEntryTime: primaryTrack?.gannEntryTime || primaryTrack?.entryTime || null,
    highKeptTime: primaryTrack?.highKeptTime || nextState.highKeptTime || null,
    lowKeptTime: primaryTrack?.lowKeptTime || nextState.lowKeptTime || null,
    extremeKeptTime: primaryTrack?.extremeKeptTime || null,
    removedTime: primaryTrack?.removedTime || null,
    durationMs: primaryTrack?.durationMs ?? null,
    entryLtp: primaryTrack?.entryLtp ?? null,
    exitLtp: primaryTrack?.exitLtp ?? null,
    targetsHit: primaryTrack?.targetsHit || [],
    bestMovePct: primaryTrack?.bestMovePct ?? null,
    currentMovePct: primaryTrack?.currentMovePct ?? null,
    trackEntries,
    priorityScore: round2(priorityScore),
    _nextSessionState: nextState,
  };
}

async function fetchUniverseViaGrowwApi(accessToken, symbols, fetchImpl, savedBackup) {
  const savedPcMap = new Map();
  for (const row of savedBackup?.data?.stocks || []) {
    const sym = String(row['Trading Symbol'] || '').replace(/^NSE:/, '').trim().toUpperCase();
    if (sym && Number(row['Prev Close']) > 0) {
      savedPcMap.set(sym, Number(row['Prev Close']));
    }
  }

  const chunkSize = 50;
  const chunks = [];
  for (let i = 0; i < symbols.length; i += chunkSize) {
    chunks.push(symbols.slice(i, i + chunkSize));
  }

  const allStocks = [];
  const concurrency = 3;
  for (let i = 0; i < chunks.length; i += concurrency) {
    const group = chunks.slice(i, i + concurrency);
    const settled = await Promise.all(
      group.map(async (chunk) => {
        const exchangeSymbols = chunk.map((s) => `NSE_${s}`);
        const [ohlcRes, ltpRes] = await Promise.all([
          fetchOhlc(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
          fetchLtp(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
        ]);
        const ohlcMap = ohlcRes?.payload || {};
        const ltpMap = ltpRes?.payload || {};
        const chunkStocks = [];

        for (const sym of chunk) {
          const key = `NSE_${sym}`;
          const bar = ohlcMap[key];
          const ltp = Number(ltpMap[key] ?? bar?.close ?? 0);
          if (!bar || !ltp) continue;
          const rawClose = Number(bar.close ?? 0);
          const prevClose =
            rawClose > 0 && Math.abs(rawClose - ltp) > 0.001
              ? rawClose
              : savedPcMap.get(sym) || rawClose;
          if (prevClose > 0) {
            chunkStocks.push({
              symbol: sym,
              ltp,
              open: Number(bar.open ?? ltp),
              high: Number(bar.high ?? ltp),
              low: Number(bar.low ?? ltp),
              prevClose,
            });
          }
        }
        return chunkStocks;
      })
    );
    for (const rows of settled) {
      allStocks.push(...rows);
    }
  }
  if (allStocks.length === 0) {
    throw new Error('Groww API returned empty OHLC/LTP payload for NIFTY 500');
  }
  return allStocks;
}

async function loadGannSessionState(stateFile, dateKey, storeImpl = mongoStore) {
  try {
    const parsed = await storeImpl.readJsonWithFallback(stateFile, docKeyFromFile(stateFile));
    if (parsed?.date === dateKey && parsed?.stocks) {
      return parsed.stocks;
    }
  } catch {
    // fresh state for new date or first run
  }
  return {};
}

export async function resetGannSessionState(
  stateFile = DEFAULT_GANN_STATE_FILE,
  storeImpl = mongoStore
) {
  const dateKey = getIstClock().dateKey;
  const fresh = { date: dateKey, resetAt: new Date().toISOString(), stocks: {} };
  await storeImpl.writeJsonAndSync(stateFile, fresh, docKeyFromFile(stateFile));
  lastGannCache = { key: '', timestamp: 0, payload: null };
  return fresh;
}

function collectLiveRefinementCandidates(symbols = [], baseRows = [], prevSessionStates = {}) {
  const presentSet = new Set(baseRows.map((r) => String(r.symbol || '').trim().toUpperCase()));
  const candidates = new Set();

  // Always fill symbols absent from TradingView (e.g. REITs BAGMANE, BIRET)
  for (const sym of symbols) {
    const key = String(sym || '').trim().toUpperCase();
    if (!presentSet.has(key)) candidates.add(key);
  }

  // Re-verify kept/broken watch stocks with real-time Groww tick
  for (const [sym, st] of Object.entries(prevSessionStates || {})) {
    if (st && (st.sellKeptHigh != null || st.buyKeptLow != null) && !(st.sellBrokenForDay && st.buyBrokenForDay)) {
      candidates.add(sym);
    }
  }

  // Live-verify stocks whose High/Low sits within <= 0.02% of any Gann Recommendation level
  for (const row of baseRows) {
    const prevClose = Number(row.prevClose);
    const high = Number(row.high);
    const low = Number(row.low);
    if (!(prevClose > 0) || !(high > 0) || !(low > 0)) continue;
    const g = calculateGannSquareOf9(prevClose);
    const resLvls = [g.buyEntry, ...g.buyTargets];
    const supLvls = [g.sellEntry, ...g.sellTargets];
    const nearRes = resLvls.some((lv) => lv > 0 && (Math.abs(high - lv) / lv) * 100 <= 0.02);
    const nearSup = supLvls.some((lv) => lv > 0 && (Math.abs(low - lv) / lv) * 100 <= 0.02);
    if (nearRes || nearSup) {
      candidates.add(String(row.symbol).trim().toUpperCase());
    }
  }

  return Array.from(candidates).slice(0, 25);
}

async function runGannScan({
  accessToken,
  symbols,
  dataFile,
  gannFile,
  gannStateFile,
  fetchImpl,
  allowCache,
  cacheKey,
  storeImpl = mongoStore,
}) {
  const dateKey = getIstClock().dateKey;
  const prevSessionStatesPromise = loadGannSessionState(gannStateFile, dateKey, storeImpl);

  let rawStocks = [];
  let source = 'public_nse_live';

  const skipGrowwLive =
    allowCache && accessToken && (growwForbiddenUntilByToken.get(accessToken) || 0) > Date.now();

  if (accessToken && !skipGrowwLive) {
    try {
      const savedBackup = await loadSavedSheetData(dataFile);
      rawStocks = await fetchUniverseViaGrowwApi(accessToken, symbols, fetchImpl, savedBackup);
      source = 'groww_api';
    } catch (err) {
      if (allowCache && isGrowwLiveDataBlockedError(err)) {
        growwForbiddenUntilByToken.set(accessToken, Date.now() + GROWW_FORBIDDEN_COOLDOWN_MS);
      }
      // Fall through cleanly to public market feed
    }
  }

  const prevSessionStates = await prevSessionStatesPromise;

  if (rawStocks.length === 0 && fetchImpl === fetch) {
    try {
      const tvRows = await fetchTradingViewBatchOhlc(symbols, fetchImpl);
      if (tvRows.length >= Math.min(symbols.length, 300) || (symbols.length < 300 && tvRows.length > 0)) {
        const bySym = new Map(tvRows.map((r) => [r.symbol, r]));
        const refineSyms = collectLiveRefinementCandidates(symbols, tvRows, prevSessionStates);
        if (refineSyms.length > 0) {
          const liveRefined = await fetchGrowwPublicBatchOhlc(refineSyms, fetchImpl, 8).catch(() => []);
          for (const item of liveRefined) {
            bySym.set(item.symbol, item);
          }
        }
        rawStocks = symbols.map((s) => bySym.get(String(s).trim().toUpperCase())).filter(Boolean);
        source = 'tradingview_groww_live';
      }
    } catch (tvErr) {
      console.warn('[Ghost Trader Gann] TradingView batch fallback:', tvErr?.message || tvErr);
    }
  }

  if (rawStocks.length === 0 && fetchImpl === fetch) {
    try {
      rawStocks = await fetchGrowwPublicBatchOhlc(symbols, fetchImpl, 10);
      if (rawStocks.length > 0) {
        source = 'groww_public_live';
      }
    } catch (growwPubErr) {
      console.warn('[Ghost Trader Gann] Groww public batch fallback:', growwPubErr?.message || growwPubErr);
    }
  }

  if (rawStocks.length === 0) {
    rawStocks = await fetchPublicBatchOhlc(symbols, fetchImpl, 25);
  }

  if (!rawStocks.length) {
    const saved = await loadSavedGannSnapshot(gannFile, storeImpl);
    if (saved?.stocks?.length) {
      return { ...saved, staleFallback: true };
    }
    throw new Error('Unable to fetch NIFTY 500 quotes for Gann Square of 9 scanner.');
  }

  const nowIso = new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const nextSessionStates = { ...prevSessionStates };

  const evaluated = rawStocks
    .map((raw) => {
      const symKey = String(raw.symbol || '').trim().toUpperCase();
      const res = evaluateStockGannEntry(raw, prevSessionStates[symKey] || null, { nowIso });
      if (res) {
        nextSessionStates[res.symbol] = res._nextSessionState;
        const { _nextSessionState, ...publicRow } = res;
        return publicRow;
      }
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => b.priorityScore - a.priorityScore || Math.abs(b.pctChange) - Math.abs(a.pctChange));

  // Enrich filtered/removed Gann stocks with true intraday chart High Kept / Low Kept / Gann Entry timestamps
  const timingTargets = evaluated
    .filter((row) => row.isTriggered || row.isRemoved || Boolean(nextSessionStates[row.symbol]?.sellEnteredAt) || Boolean(nextSessionStates[row.symbol]?.buyEnteredAt))
    .slice(0, 25);

  const timingNeedsFetch = timingTargets.filter((row) => {
    const st = nextSessionStates[row.symbol];
    if (!st) return false;
    return st.chartSyncedHigh !== row.high || st.chartSyncedLow !== row.low || !st.chartTimingResolved;
  });

  if (timingNeedsFetch.length > 0) {
    await Promise.allSettled(
      timingNeedsFetch.map(async (row) => {
        try {
          const candles = await fetchPublicIntradayCandles(row.symbol, fetchImpl, 'NSE');
          const st = nextSessionStates[row.symbol];
          if (!st) return;
          const activeSide =
            row.direction === 'SELL' || row.direction === 'BUY'
              ? row.direction
              : st.sellBrokenForDay || st.sellEnteredAt
                ? 'SELL'
                : 'BUY';
          const timings = extractGannChartTimings({
            candles,
            dateKey,
            high: row.high,
            low: row.low,
            matchedLevelPrice:
              row.matchedLevel?.price ||
              (activeSide === 'SELL' ? st.sellMatchedPrice : st.buyMatchedPrice),
            side: activeSide,
          });
          if (!timings) return;

          st.chartTimingResolved = true;
          st.chartSyncedHigh = row.high;
          st.chartSyncedLow = row.low;
          if (timings.highKeptTime) {
            st.highKeptTime = timings.highKeptTime;
            row.highKeptTime = timings.highKeptTime;
          }
          if (timings.lowKeptTime) {
            st.lowKeptTime = timings.lowKeptTime;
            row.lowKeptTime = timings.lowKeptTime;
          }
          if (st.sellEnteredAt) {
            if (timings.highKeptTime) st.sellHighKeptTime = timings.highKeptTime;
            if (timings.lowKeptTime) st.sellLowKeptTime = timings.lowKeptTime;
            if (activeSide === 'SELL' && timings.gannEntryTime) {
              st.sellGannEntryTime = timings.gannEntryTime;
            }
          }
          if (st.buyEnteredAt) {
            if (timings.highKeptTime) st.buyHighKeptTime = timings.highKeptTime;
            if (timings.lowKeptTime) st.buyLowKeptTime = timings.lowKeptTime;
            if (activeSide === 'BUY' && timings.gannEntryTime) {
              st.buyGannEntryTime = timings.gannEntryTime;
            }
          }

          if (activeSide === 'SELL' && (st.sellGannEntryTime || st.sellEnteredAt)) {
            row.gannEntryTime = st.sellGannEntryTime || st.sellEnteredAt;
            row.entryTime = row.gannEntryTime;
            row.extremeKeptTime = st.sellHighKeptTime || st.highKeptTime || null;
          } else if (activeSide === 'BUY' && (st.buyGannEntryTime || st.buyEnteredAt)) {
            row.gannEntryTime = st.buyGannEntryTime || st.buyEnteredAt;
            row.entryTime = row.gannEntryTime;
            row.extremeKeptTime = st.buyLowKeptTime || st.lowKeptTime || null;
          }
          if (row.entryTime) {
            const eMs = Date.parse(row.entryTime);
            const endMs = row.removedTime ? Date.parse(row.removedTime) : nowMs;
            if (Number.isFinite(eMs) && Number.isFinite(endMs)) {
              row.durationMs = Math.max(0, endMs - eMs);
            }
          }
        } catch {
          // Graceful fallback to session scan timestamps if intraday chart endpoint is unavailable
        }
      })
    );
  }

  // Build complete end-to-end session track ledger across all filtered & removed stocks
  const liveBySymbol = new Map(evaluated.map((row) => [row.symbol, row]));
  const endToEndTrack = [];
  for (const [sym, st] of Object.entries(nextSessionStates)) {
    if (!st) continue;
    const liveRow = liveBySymbol.get(sym) || null;
    const indexGroup = liveRow?.indexGroup;
    if (st.sellEnteredAt) {
      const rec = buildSideTrackRecord({ symbol: sym, indexGroup, side: 'SELL', state: st, liveRow, nowMs });
      if (rec) endToEndTrack.push(rec);
    }
    if (st.buyEnteredAt) {
      const rec = buildSideTrackRecord({ symbol: sym, indexGroup, side: 'BUY', state: st, liveRow, nowMs });
      if (rec) endToEndTrack.push(rec);
    }
  }
  endToEndTrack.sort((a, b) => {
    const activeRank = (r) => (r.status === 'REMOVED' ? 0 : 1);
    const diff = activeRank(b) - activeRank(a);
    if (diff !== 0) return diff;
    return Date.parse(b.removedTime || b.entryTime || 0) - Date.parse(a.removedTime || a.entryTime || 0);
  });

  // Persist updated session H/L state immediately (both local JSON and MongoDB when configured)
  await storeImpl.writeJsonAndSync(
    gannStateFile,
    { date: dateKey, updatedAt: nowIso, stocks: nextSessionStates },
    docKeyFromFile(gannStateFile)
  );

  const sellSuggested = evaluated.filter((s) => s.isTriggered && s.direction === 'SELL');
  const buySuggested = evaluated.filter((s) => s.isTriggered && s.direction === 'BUY');
  const removedStocks = evaluated.filter((s) => s.isRemoved);
  const suggestedStocks = [...sellSuggested, ...buySuggested].sort(
    (a, b) => b.priorityScore - a.priorityScore
  );

  const featuredSymbol = suggestedStocks[0] || evaluated[0];
  const defaultCalculator = featuredSymbol
    ? {
        symbol: featuredSymbol.symbol,
        prevClose: featuredSymbol.prevClose,
        ltp: featuredSymbol.ltp,
        ...calculateGannSquareOf9(featuredSymbol.prevClose),
      }
    : calculateGannSquareOf9(2445);

  const payload = {
    fetchedAt: nowIso,
    dateKey,
    universe: 'NIFTY 500',
    source,
    savedFile: 'server/data/gann-nifty500.json',
    totalTracked: evaluated.length,
    maxAllowedErrorPct: MAX_GANN_ERROR_PCT,
    summary: {
      accurateEntryCount: suggestedStocks.length,
      buyTriggeredCount: buySuggested.length,
      sellTriggeredCount: sellSuggested.length,
      removedCount: removedStocks.length,
      totalFilteredToday: endToEndTrack.length,
      targetsAchievedCount: endToEndTrack.filter((t) => (t.targetsHit?.length || 0) > 0).length,
    },
    sellSuggested,
    buySuggested,
    removedStocks,
    suggestedStocks,
    endToEndTrack,
    defaultCalculator,
    stocks: evaluated,
  };

  await storeImpl.writeJsonAndSync(gannFile, payload, docKeyFromFile(gannFile));

  if (allowCache) {
    lastGannCache = { key: cacheKey, timestamp: Date.now(), payload };
  }
  return payload;
}

/**
 * Fetches all 500 NIFTY 500 live quotes & computes Gann Recommendation Resistance-High (SELL)
 * and Support-Low (BUY) entries, removing stocks immediately once kept High/Low is crossed.
 */
export async function scanNifty500GannEntries({
  accessToken = '',
  force = false,
  symbols = NIFTY_500_SYMBOLS,
  dataFile = config.sheet.dataFile,
  gannFile = path.join(path.dirname(dataFile), 'gann-nifty500.json'),
  gannStateFile = path.join(path.dirname(gannFile), 'gann-session-state.json'),
  fetchImpl = fetch,
  isMarketOpenFn = isNseMarketOpen,
  storeImpl = mongoStore,
} = {}) {
  const allowCache = fetchImpl === fetch;
  const cacheKey = `${accessToken ? 'auth' : 'anon'}:${symbols.length}:${gannFile}`;
  const marketOpen = Boolean(isMarketOpenFn());

  if (
    allowCache &&
    !force &&
    lastGannCache.payload &&
    lastGannCache.key === cacheKey &&
    (!marketOpen || Date.now() - lastGannCache.timestamp < GANN_CACHE_TTL_MS)
  ) {
    return {
      ...lastGannCache.payload,
      ...(marketOpen ? {} : { marketClosed: true, cachedSnapshot: true }),
    };
  }

  // After market close, serve the last saved Gann scan unless user manually triggers force=true
  if (!force && !marketOpen) {
    const saved = await loadSavedGannSnapshot(gannFile, storeImpl);
    if (saved?.stocks?.length) {
      const nextPayload = { ...saved, marketClosed: true, cachedSnapshot: true };
      if (allowCache) {
        lastGannCache = { key: cacheKey, timestamp: Date.now(), payload: saved };
      }
      return nextPayload;
    }
    // No saved snapshot yet — proceed once to populate initial snapshot
  }

  if (allowCache && !force && inFlightGannScans.has(cacheKey)) {
    return inFlightGannScans.get(cacheKey);
  }

  const job = runGannScan({
    accessToken,
    symbols,
    dataFile,
    gannFile,
    gannStateFile,
    fetchImpl,
    allowCache,
    cacheKey,
    storeImpl,
  }).finally(() => {
    inFlightGannScans.delete(cacheKey);
  });

  if (allowCache) {
    inFlightGannScans.set(cacheKey, job);
  }
  return job;
}

/**
 * Checks whether a saved Gann snapshot is missing today's post-close EOD capture (15:35+ IST Mon-Fri).
 */
export function savedNeedsEodCatchup(savedSnapshot, clock = getIstClock()) {
  if (!clock?.isWeekday) return false;
  const pastEodTime = clock.hour > 15 || (clock.hour === 15 && clock.minute >= 35);
  if (!pastEodTime) return false;
  if (!savedSnapshot?.stocks?.length) return true;
  if (savedSnapshot.dateKey !== clock.dateKey || !savedSnapshot.fetchedAt) return true;
  const fetchedMs = Date.parse(savedSnapshot.fetchedAt);
  if (!Number.isFinite(fetchedMs)) return true;
  const savedClock = getIstClock(new Date(fetchedMs));
  if (savedClock.dateKey !== clock.dateKey) return true;
  return savedClock.hour * 60 + savedClock.minute < 15 * 60 + 35;
}

/**
 * Background server scheduler that keeps Gann Sq 9 updated every minute during NSE live market
 * hours and performs an automatic post-close EOD capture (15:35+ IST Mon-Fri) even when no
 * client tab is open.
 */
export function startGannAutoScheduler({
  scanFn = scanNifty500GannEntries,
  getAccessToken = () => '',
  gannFile = DEFAULT_GANN_FILE,
  gannStateFile = DEFAULT_GANN_STATE_FILE,
  dataFile = config.sheet.dataFile,
  storeImpl = mongoStore,
  intervalMs = 60_000,
  startupDelayMs = 2_000,
  isMarketOpenFn = isNseMarketOpen,
  getClockFn = getIstClock,
  symbols = NIFTY_500_SYMBOLS,
  fetchImpl = fetch,
} = {}) {
  const state = {
    enabled: true,
    scheduleIst: 'Every 1m (09:00–15:35 IST Mon–Fri) + Auto-EOD (15:35+ IST)',
    lastScanAt: null,
    lastCaptureMode: null,
    lastDateKey: null,
    lastSource: null,
    lastError: null,
  };

  let running = false;

  async function tick() {
    if (running || typeof scanFn !== 'function') return null;
    running = true;
    try {
      const clock = getClockFn();
      const marketOpen = Boolean(isMarketOpenFn());
      const saved = await loadSavedGannSnapshot(gannFile, storeImpl);
      const needsEod = savedNeedsEodCatchup(saved, clock);
      const missingAny = !saved?.stocks?.length;

      if (!marketOpen && !needsEod && !missingAny) {
        return null;
      }

      const captureMode = marketOpen ? 'auto_live' : needsEod ? 'auto_eod' : 'auto_seed';
      const payload = await scanFn({
        accessToken: typeof getAccessToken === 'function' ? getAccessToken() : '',
        force: true,
        symbols,
        dataFile,
        gannFile,
        gannStateFile,
        fetchImpl,
        isMarketOpenFn,
        storeImpl,
      });

      state.lastScanAt = payload?.fetchedAt || new Date().toISOString();
      state.lastCaptureMode = captureMode;
      state.lastDateKey = payload?.dateKey || clock.dateKey;
      state.lastSource = payload?.source || null;
      state.lastError = null;
      return payload;
    } catch (err) {
      state.lastError = err?.message || 'Scheduled Gann scan failed';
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
      state.enabled = false;
    },
    async getStatus() {
      const clock = getClockFn();
      const saved = await loadSavedGannSnapshot(gannFile, storeImpl);
      return {
        ...state,
        todayDate: clock.dateKey,
        savedDateKey: saved?.dateKey || null,
        savedFetchedAt: saved?.fetchedAt || null,
        todayEodCaptured: Boolean(saved?.stocks?.length) && !savedNeedsEodCatchup(saved, clock),
      };
    },
  };
}

// Backwards-compatible alias for existing callers/tests
export const scanNifty100GannEntries = scanNifty500GannEntries;
