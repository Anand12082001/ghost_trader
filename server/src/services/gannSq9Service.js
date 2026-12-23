import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { createBoundedCache } from './boundedCache.js';
import {
  NIFTY_100_SYMBOL_SET,
  NIFTY_500_SYMBOLS,
  NIFTY_50_SYMBOL_SET,
} from '../config/nifty500Universe.js';
import { fetchLtp, fetchOhlc } from './growwClient.js';
import { createNonDropTick, getIstClock, isNseMarketOpen } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import {
  fetchGrowwFnoLiveQuote,
  fetchGrowwPublicBatchOhlc,
  fetchPublicBatchOhlc,
  fetchPublicIntradayCandles,
  fetchPublicMarketChart,
  fetchPublicTick,
  fetchTradingViewBatchOhlc,
  fetchTradingViewTickers,
  searchGrowwNearFuture,
} from './publicMarketFeed.js';
import { loadSavedSheetData } from './sheetBiasService.js';
import { analyzeSmartMoneyConcepts } from './smcIndicatorService.js';

export const DEFAULT_GANN_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-nifty500.json'
);

export const DEFAULT_GANN_STATE_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-session-state.json'
);

export const DEFAULT_GANN_INDEX_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-index-options.json'
);

export const DEFAULT_GANN_INDEX_STATE_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-index-options-state.json'
);

export const INDEX_OPTIONS_SCRIPTS = [
  {
    symbol: 'NIFTY',
    displayName: 'NIFTY Index',
    scriptType: 'INDEX',
    indexGroup: 'INDEX SPOT',
    exchange: 'NSE',
    tvTicker: 'NSE:NIFTY',
  },
  {
    symbol: 'NIFTY FUT',
    displayName: 'NIFTY Future',
    scriptType: 'FUTURE',
    indexGroup: 'INDEX FUTURE',
    exchange: 'NSE',
    underlying: 'NIFTY',
  },
  {
    symbol: 'SENSEX',
    displayName: 'SENSEX Index',
    scriptType: 'INDEX',
    indexGroup: 'INDEX SPOT',
    exchange: 'BSE',
    tvTicker: 'BSE:SENSEX',
  },
  {
    symbol: 'SENSEX FUT',
    displayName: 'SENSEX Future',
    scriptType: 'FUTURE',
    indexGroup: 'INDEX FUTURE',
    exchange: 'BSE',
    underlying: 'SENSEX',
  },
  {
    symbol: 'BANKNIFTY',
    displayName: 'BANKNIFTY Index',
    scriptType: 'INDEX',
    indexGroup: 'INDEX SPOT',
    exchange: 'NSE',
    tvTicker: 'NSE:BANKNIFTY',
  },
  {
    symbol: 'BANKNIFTY FUT',
    displayName: 'BANKNIFTY Future',
    scriptType: 'FUTURE',
    indexGroup: 'INDEX FUTURE',
    exchange: 'NSE',
    underlying: 'BANKNIFTY',
  },
];

const GANN_CACHE_TTL_MS = 5_000;
const NEAR_FUTURE_CONTRACT_TTL_MS = 15 * 60_000;
const GROWW_FORBIDDEN_COOLDOWN_MS = 10 * 60_000;
const MAX_GANN_ERROR_PCT = 0.002; // Strictly <= 0.002% tolerance allowed for stock filtering
let lastGannCache = { key: '', timestamp: 0, payload: null };
let lastIndexGannCache = { key: '', timestamp: 0, payload: null };
const inFlightGannScans = new Map();
const inFlightIndexGannScans = new Map();
const growwForbiddenUntilByToken = createBoundedCache({ maxEntries: 16, ttlMs: GROWW_FORBIDDEN_COOLDOWN_MS });
const nearFutureContractCache = createBoundedCache({ maxEntries: 60, ttlMs: NEAR_FUTURE_CONTRACT_TTL_MS });
const smcChartCache = createBoundedCache({ maxEntries: 40, ttlMs: 3 * 60_000 });
const SMC_CHART_TTL_MS = 3 * 60_000;

function resolveSmcChartTarget(row, metaBySymbol) {
  const meta = metaBySymbol?.get?.(row.symbol) || {};
  const baseSym = String(row.symbol || '')
    .replace(/\s+FUT$/i, '')
    .trim()
    .toUpperCase();
  const exchange = meta.exchange || row.exchange || (baseSym === 'SENSEX' ? 'BSE' : 'NSE');
  return { tradingSymbol: baseSym, exchange };
}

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
export function calculateGannSquareOf9(priceInput, { includeGrid = true } = {}) {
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

  // Construct 7x7 visual matrix centered at floor(sqrt(price)) - 1 only when requested
  const baseRoot = Math.max(0, Math.floor(sr) - 1);
  let grid = [];
  if (includeGrid) {
    grid = Array.from({ length: 7 }, (_, r) =>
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

  const gann = calculateGannSquareOf9(prevClose, { includeGrid: false });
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

  const volume = Number(stock.volume ?? 0);
  const relativeVolume =
    stock.relativeVolume != null && Number.isFinite(Number(stock.relativeVolume))
      ? round2(stock.relativeVolume)
      : null;

  return {
    symbol,
    indexGroup,
    prevClose,
    open,
    high,
    low,
    ltp,
    ...(volume > 0 ? { volume } : {}),
    ...(relativeVolume != null ? { relativeVolume } : {}),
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
  lastIndexGannCache = { key: '', timestamp: 0, payload: null };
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
    const g = calculateGannSquareOf9(prevClose, { includeGrid: false });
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

function computeNearestLevelWatch(row) {
  if (!row || !(row.prevClose > 0)) return null;
  const resLevels = [
    { name: 'R0 (Buy Above)', price: row.buyEntry },
    ...(row.buyTargets || []).map((price, idx) => ({ name: `R${idx + 1}`, price })),
  ];
  const supLevels = [
    { name: 'S0 (Sell Below)', price: row.sellEntry },
    ...(row.sellTargets || []).map((price, idx) => ({ name: `S${idx + 1}`, price })),
  ];

  const findClosestAny = (extremePrice, lvls) => {
    let best = null;
    for (const lv of lvls) {
      if (!(lv.price > 0) || !(extremePrice > 0)) continue;
      const errPct = round4((Math.abs(extremePrice - lv.price) / lv.price) * 100);
      if (!best || errPct < best.errPct) {
        best = { name: lv.name, price: lv.price, errPct };
      }
    }
    return best;
  };

  return {
    closestRes: findClosestAny(row.high, resLevels),
    closestSup: findClosestAny(row.low, supLevels),
  };
}

function buildIntimationsFeed(endToEndTrack = [], metaBySymbol = new Map()) {
  return endToEndTrack.map((track) => {
    const meta = metaBySymbol.get(track.symbol) || {};
    const displayName = meta.displayName || track.symbol;
    const labelWithContract = meta.contractSymbol
      ? `${displayName} (${meta.contractSymbol})`
      : displayName;
    const isRemoved = track.status === 'REMOVED';
    const hasTargetsHit = (track.targetsHit?.length || 0) > 0;
    const eventType = isRemoved ? 'REMOVED' : hasTargetsHit ? 'TARGET_HIT' : 'KEPT_ACCURATE';
    const extremeLabel = track.side === 'SELL' ? 'High Kept' : 'Low Kept';
    const hitSuffix = hasTargetsHit ? ` · Targets Hit: ${track.targetsHit.join(', ')}` : '';
    const errPart = track.errPct != null ? ` (${Number(track.errPct).toFixed(4)}% err)` : '';
    const message = isRemoved
      ? track.removalReason || `${labelWithContract} removed from ${track.side}`
      : `${labelWithContract} kept accurate ${track.side} at ${track.matchedLevelName} ${
          track.matchedLevelPrice ? `₹${Number(track.matchedLevelPrice).toLocaleString('en-IN')}` : ''
        }${errPart} · ${extremeLabel} ₹${Number(track.entryPrice || 0).toLocaleString('en-IN')}${hitSuffix}`;

    return {
      id: `${track.id}:${eventType}:${(track.targetsHit || []).join(',')}`,
      trackId: track.id,
      symbol: track.symbol,
      displayName,
      scriptType: meta.scriptType || 'EQUITY',
      exchange: meta.exchange || 'NSE',
      contractSymbol: meta.contractSymbol || null,
      expiry: meta.expiry || null,
      side: track.side,
      status: track.status,
      eventType,
      matchedLevelName: track.matchedLevelName,
      matchedLevelPrice: track.matchedLevelPrice,
      errPct: track.errPct,
      entryPrice: track.entryPrice,
      entryLtp: track.entryLtp,
      currentLtp: track.currentLtp,
      prevClose: track.prevClose,
      stopLoss: track.stopLoss,
      targets: track.targets || [],
      targetsHit: track.targetsHit || [],
      entryTime: track.gannEntryTime || track.entryTime || null,
      highKeptTime: track.highKeptTime || null,
      lowKeptTime: track.lowKeptTime || null,
      removedTime: track.removedTime || null,
      eventTime: track.removedTime || track.gannEntryTime || track.entryTime || null,
      message,
    };
  });
}

async function finalizeAndPersistGannScan({
  rawStocks,
  prevSessionStates,
  dateKey,
  source,
  universe,
  savedFileLabel,
  gannFile,
  gannStateFile,
  fetchImpl,
  storeImpl = mongoStore,
  metaBySymbol = new Map(),
  canResolveChartFn = null,
}) {
  const nowIso = new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const nextSessionStates = { ...prevSessionStates };

  const evaluated = rawStocks
    .map((raw) => {
      const symKey = String(raw.symbol || '').trim().toUpperCase();
      const res = evaluateStockGannEntry(raw, prevSessionStates[symKey] || null, { nowIso });
      if (res) {
        nextSessionStates[res.symbol] = res._nextSessionState;
        const { _nextSessionState, ...baseRow } = res;
        const meta = metaBySymbol.get(res.symbol) || {};
        const nearestWatch = computeNearestLevelWatch(baseRow);
        return {
          ...baseRow,
          ...(meta.displayName ? { displayName: meta.displayName } : {}),
          ...(meta.scriptType ? { scriptType: meta.scriptType } : {}),
          ...(meta.exchange ? { exchange: meta.exchange } : {}),
          ...(meta.indexGroup ? { indexGroup: meta.indexGroup } : {}),
          ...(meta.contractSymbol ? { contractSymbol: meta.contractSymbol } : {}),
          ...(meta.expiry ? { expiry: meta.expiry } : {}),
          ...(raw.openInterest != null ? { openInterest: raw.openInterest } : {}),
          ...(nearestWatch ? { nearestWatch } : {}),
        };
      }
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => b.priorityScore - a.priorityScore || Math.abs(b.pctChange) - Math.abs(a.pctChange));

  // Enrich filtered/removed Gann scripts with true intraday chart High Kept / Low Kept / Gann Entry timestamps
  const timingTargets = evaluated
    .filter(
      (row) =>
        (row.isTriggered ||
          row.isRemoved ||
          Boolean(nextSessionStates[row.symbol]?.sellEnteredAt) ||
          Boolean(nextSessionStates[row.symbol]?.buyEnteredAt)) &&
        (!canResolveChartFn || canResolveChartFn(row))
    )
    .slice(0, 25);

  const timingNeedsFetch = timingTargets.filter((row) => {
    const st = nextSessionStates[row.symbol];
    if (!st) return false;
    const needsRefresh =
      st.chartSyncedHigh !== row.high || st.chartSyncedLow !== row.low || !st.chartTimingResolved;
    if (!needsRefresh) return false;
    // Avoid stalling every 1-2m scan if Yahoo chart lookup already failed recently
    const lastTriedMs = Number(st.chartSyncTriedAt || 0);
    if (lastTriedMs > 0 && nowMs - lastTriedMs < 5 * 60_000 && !st.chartTimingResolved) {
      return false;
    }
    return true;
  });

  if (timingNeedsFetch.length > 0) {
    const timingConcurrency = 4;
    for (let i = 0; i < timingNeedsFetch.length; i += timingConcurrency) {
      const batch = timingNeedsFetch.slice(i, i + timingConcurrency);
      await Promise.allSettled(
        batch.map(async (row) => {
          const st = nextSessionStates[row.symbol];
          if (!st) return;
          st.chartSyncTriedAt = nowMs;
          try {
            const candles = await fetchPublicIntradayCandles(
              row.symbol,
              fetchImpl,
              row.exchange || 'NSE',
              4000
            );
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
            row._intraday1mCandles = candles;
          } catch {
            // Graceful fallback to session scan timestamps if intraday chart endpoint is unavailable
          }
        })
      );
    }
  }

  // Enrich active Gann filtered scripts (`sellSuggested` & `buySuggested`) with Smart Money Concepts (SMC)
  const smcTargets = evaluated.filter((row) => row.isTriggered).slice(0, 18);
  const allowMemCache = fetchImpl === fetch;
  if (smcTargets.length > 0) {
    const smcConcurrency = 2;
    for (let i = 0; i < smcTargets.length; i += smcConcurrency) {
      const batch = smcTargets.slice(i, i + smcConcurrency);
      await Promise.allSettled(
        batch.map(async (row) => {
          let chart15m = [];
          const { tradingSymbol, exchange } = resolveSmcChartTarget(row, metaBySymbol);
          const cacheKey = `${exchange}:${tradingSymbol}`;
          const cached = allowMemCache ? smcChartCache.get(cacheKey) : null;
          if (cached && cached.expiresAt > nowMs) {
            chart15m = cached.candles;
          } else {
            try {
              const resChart = await fetchPublicMarketChart(
                { tradingSymbol, exchange, intervalInMinutes: 15 },
                fetchImpl
              );
              if (Array.isArray(resChart?.candles) && resChart.candles.length >= 8) {
                chart15m = resChart.candles;
                if (allowMemCache) {
                  smcChartCache.set(cacheKey, {
                    candles: chart15m,
                    expiresAt: nowMs + SMC_CHART_TTL_MS,
                  });
                }
              }
            } catch {
              // Fallback cleanly to already-fetched 1m intraday candles when available
            }
          }
          if (chart15m.length < 8 && Array.isArray(row._intraday1mCandles) && row._intraday1mCandles.length >= 8) {
            chart15m = row._intraday1mCandles;
          }
          row.smc = analyzeSmartMoneyConcepts({
            intradayCandles: chart15m,
            livePrice: row.ltp,
            tradeDirection: row.direction,
          });
        })
      );
      // Yield briefly to keep login and HTTP API routes responsive on shared CPU containers
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  for (const row of evaluated) {
    if (Object.prototype.hasOwnProperty.call(row, '_intraday1mCandles')) {
      delete row._intraday1mCandles;
    }
  }

  // Build complete end-to-end session track ledger across all filtered & removed entries
  const liveBySymbol = new Map(evaluated.map((row) => [row.symbol, row]));
  const endToEndTrack = [];
  for (const [sym, st] of Object.entries(nextSessionStates)) {
    if (!st) continue;
    const liveRow = liveBySymbol.get(sym) || null;
    const meta = metaBySymbol.get(sym) || {};
    const indexGroup = liveRow?.indexGroup || meta.indexGroup;
    if (st.sellEnteredAt) {
      const rec = buildSideTrackRecord({ symbol: sym, indexGroup, side: 'SELL', state: st, liveRow, nowMs });
      if (rec) {
        endToEndTrack.push({
          ...rec,
          ...(liveRow?.smc ? { smc: liveRow.smc } : {}),
          ...(meta.displayName ? { displayName: meta.displayName } : {}),
          ...(meta.contractSymbol ? { contractSymbol: meta.contractSymbol } : {}),
          ...(meta.scriptType ? { scriptType: meta.scriptType } : {}),
        });
      }
    }
    if (st.buyEnteredAt) {
      const rec = buildSideTrackRecord({ symbol: sym, indexGroup, side: 'BUY', state: st, liveRow, nowMs });
      if (rec) {
        endToEndTrack.push({
          ...rec,
          ...(liveRow?.smc ? { smc: liveRow.smc } : {}),
          ...(meta.displayName ? { displayName: meta.displayName } : {}),
          ...(meta.contractSymbol ? { contractSymbol: meta.contractSymbol } : {}),
          ...(meta.scriptType ? { scriptType: meta.scriptType } : {}),
        });
      }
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

  const intimations = buildIntimationsFeed(endToEndTrack, metaBySymbol);

  const payload = {
    fetchedAt: nowIso,
    dateKey,
    universe,
    source,
    savedFile: savedFileLabel,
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
    intimations,
    defaultCalculator,
    stocks: evaluated,
  };

  await storeImpl.writeJsonAndSync(gannFile, payload, docKeyFromFile(gannFile));
  return payload;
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

  const payload = await finalizeAndPersistGannScan({
    rawStocks,
    prevSessionStates,
    dateKey,
    source,
    universe: 'NIFTY 500',
    savedFileLabel: 'server/data/gann-nifty500.json',
    gannFile,
    gannStateFile,
    fetchImpl,
    storeImpl,
  });

  if (allowCache) {
    lastGannCache = { key: cacheKey, timestamp: Date.now(), payload };
  }
  return payload;
}

/**
 * Returns a clean structured payload when Gann NIFTY 500 stocks scanning is temporarily paused.
 */
export function buildPausedGannNifty500Payload() {
  const now = new Date();
  return {
    paused: true,
    pausedFeature: 'GANN_NIFTY_500',
    pausedMessage: 'Gann Square of 9 NIFTY 500 stocks scanning is temporarily paused until you prompt to start it.',
    dateKey: getIstClock(now).dateKey,
    fetchedAt: now.toISOString(),
    source: 'paused',
    universe: 'NIFTY 500 (PAUSED)',
    totalTracked: 0,
    stocks: [],
    suggestedStocks: [],
    buySuggested: [],
    sellSuggested: [],
    removedStocks: [],
    summary: {
      accurateEntryCount: 0,
      sellTriggeredCount: 0,
      buyTriggeredCount: 0,
      removedCount: 0,
      tolerancePct: 0.002,
    },
  };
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

async function resolveNearFutureContract(underlying, fetchImpl, allowCache) {
  const key = String(underlying || '').trim().toUpperCase();
  const cached = allowCache ? nearFutureContractCache.get(key) : null;
  if (cached && cached.expiresAt > Date.now()) {
    return cached.contract;
  }
  const searched = await searchGrowwNearFuture(key, fetchImpl).catch(() => null);
  if (searched?.contractSymbol && allowCache) {
    nearFutureContractCache.set(key, {
      contract: searched,
      expiresAt: Date.now() + NEAR_FUTURE_CONTRACT_TTL_MS,
    });
  }
  return searched;
}

async function runIndexOptionsGannScan({
  scripts,
  gannFile,
  gannStateFile,
  fetchImpl,
  allowCache,
  cacheKey,
  storeImpl = mongoStore,
}) {
  const dateKey = getIstClock().dateKey;
  const prevSessionStatesPromise = loadGannSessionState(gannStateFile, dateKey, storeImpl);

  const spotSpecs = scripts.filter((s) => s.scriptType === 'INDEX');
  const futSpecs = scripts.filter((s) => s.scriptType === 'FUTURE');
  const quoteBySymbol = new Map();
  const resolvedMetaBySymbol = new Map(
    scripts.map((s) => [s.symbol.toUpperCase(), { ...s }])
  );

  // 1) Fetch live OHLC + Prev Close for Spot Indices via TradingView scanner, with Yahoo fallback
  let tvSucceeded = false;
  if (spotSpecs.length > 0) {
    try {
      const tvRows = await fetchTradingViewTickers(
        spotSpecs.map((s) => ({ symbol: s.symbol, ticker: s.tvTicker })),
        fetchImpl
      );
      for (const row of tvRows) {
        quoteBySymbol.set(row.symbol, row);
      }
      tvSucceeded = tvRows.length === spotSpecs.length;
    } catch {
      // Fall through to Yahoo Finance fallback for missing spot indices
    }

    const missingSpots = spotSpecs.filter((s) => !quoteBySymbol.has(s.symbol));
    if (missingSpots.length > 0) {
      const settled = await Promise.allSettled(
        missingSpots.map(async (s) => {
          const tick = await fetchPublicTick({ tradingSymbol: s.symbol, exchange: s.exchange }, fetchImpl);
          const q = tick?.quote || {};
          const ohlc = q.ohlc_parsed || {};
          const ltp = Number(q.last_price ?? 0);
          const prevClose = Number(ohlc.close ?? ltp);
          if (!(ltp > 0) || !(prevClose > 0)) return null;
          return {
            symbol: s.symbol,
            ltp,
            open: Number(ohlc.open || ltp),
            high: Number(ohlc.high || ltp),
            low: Number(ohlc.low || ltp),
            prevClose,
          };
        })
      );
      for (const item of settled) {
        if (item.status === 'fulfilled' && item.value) {
          quoteBySymbol.set(item.value.symbol, item.value);
        }
      }
    }
  }

  // 2) Fetch live OHLC + Prev Close for Nearest Active Monthly Futures via Groww FNO feed
  if (futSpecs.length > 0) {
    await Promise.allSettled(
      futSpecs.map(async (spec) => {
        const contract = await resolveNearFutureContract(spec.underlying || spec.symbol, fetchImpl, allowCache);
        if (!contract?.contractSymbol) return;
        const resolvedExchange = contract.exchange || spec.exchange || 'NSE';
        const fnoQuote = await fetchGrowwFnoLiveQuote(
          contract.contractSymbol,
          fetchImpl,
          resolvedExchange
        ).catch(() => null);
        if (!fnoQuote) return;

        const ltp = Number(fnoQuote.ltp ?? fnoQuote.close ?? 0);
        const prevClose = Number(fnoQuote.close || ltp);
        if (!(ltp > 0) || !(prevClose > 0)) return;
        const open = Number(fnoQuote.open) > 0 ? Number(fnoQuote.open) : ltp;
        const high = Number(fnoQuote.high) > 0 ? Number(fnoQuote.high) : ltp;
        const low = Number(fnoQuote.low) > 0 ? Number(fnoQuote.low) : ltp;

        resolvedMetaBySymbol.set(spec.symbol, {
          ...spec,
          exchange: resolvedExchange,
          contractSymbol: contract.contractSymbol,
          expiry: contract.expiry || 'Near Month',
        });

        quoteBySymbol.set(spec.symbol, {
          symbol: spec.symbol,
          ltp,
          open,
          high,
          low,
          prevClose,
          openInterest: Number(fnoQuote.openInterest ?? 0) || null,
        });
      })
    );
  }

  const prevSessionStates = await prevSessionStatesPromise;
  const rawStocks = scripts.map((s) => quoteBySymbol.get(s.symbol)).filter(Boolean);

  if (!rawStocks.length) {
    const saved = await loadSavedGannSnapshot(gannFile, storeImpl);
    if (saved?.stocks?.length) {
      return { ...saved, staleFallback: true };
    }
    throw new Error('Unable to fetch Index & Futures quotes for Gann Square of 9 monitor.');
  }

  const payload = await finalizeAndPersistGannScan({
    rawStocks,
    prevSessionStates,
    dateKey,
    source: tvSucceeded ? 'index_tv_groww_fno_live' : 'index_public_groww_fno_live',
    universe: 'INDEX OPTIONS (6 SCRIPTS)',
    savedFileLabel: 'server/data/gann-index-options.json',
    gannFile,
    gannStateFile,
    fetchImpl,
    storeImpl,
    metaBySymbol: resolvedMetaBySymbol,
    canResolveChartFn: (row) => row.scriptType !== 'FUTURE',
  });

  if (allowCache) {
    lastIndexGannCache = { key: cacheKey, timestamp: Date.now(), payload };
  }
  return payload;
}

/**
 * Monitors the 6 dedicated Index & Futures scripts (NIFTY, NIFTY FUT, SENSEX, SENSEX FUT,
 * BANKNIFTY, BANKNIFTY FUT) against strict <= 0.002% Gann Recommendation levels & intimates on entry.
 */
export async function scanIndexOptionsGannEntries({
  force = false,
  scripts = INDEX_OPTIONS_SCRIPTS,
  dataFile = config.sheet.dataFile,
  gannFile = path.join(path.dirname(dataFile), 'gann-index-options.json'),
  gannStateFile = path.join(path.dirname(gannFile), 'gann-index-options-state.json'),
  fetchImpl = fetch,
  isMarketOpenFn = isNseMarketOpen,
  storeImpl = mongoStore,
} = {}) {
  const allowCache = fetchImpl === fetch;
  const cacheKey = `idx:${scripts.length}:${gannFile}`;
  const marketOpen = Boolean(isMarketOpenFn());

  if (
    allowCache &&
    !force &&
    lastIndexGannCache.payload &&
    lastIndexGannCache.key === cacheKey &&
    (!marketOpen || Date.now() - lastIndexGannCache.timestamp < GANN_CACHE_TTL_MS)
  ) {
    return {
      ...lastIndexGannCache.payload,
      ...(marketOpen ? {} : { marketClosed: true, cachedSnapshot: true }),
    };
  }

  if (!force && !marketOpen) {
    const saved = await loadSavedGannSnapshot(gannFile, storeImpl);
    if (saved?.stocks?.length) {
      const nextPayload = { ...saved, marketClosed: true, cachedSnapshot: true };
      if (allowCache) {
        lastIndexGannCache = { key: cacheKey, timestamp: Date.now(), payload: saved };
      }
      return nextPayload;
    }
  }

  if (allowCache && !force && inFlightIndexGannScans.has(cacheKey)) {
    return inFlightIndexGannScans.get(cacheKey);
  }

  const job = runIndexOptionsGannScan({
    scripts,
    gannFile,
    gannStateFile,
    fetchImpl,
    allowCache,
    cacheKey,
    storeImpl,
  }).finally(() => {
    inFlightIndexGannScans.delete(cacheKey);
  });

  if (allowCache) {
    inFlightIndexGannScans.set(cacheKey, job);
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
 * Background server scheduler that keeps Gann Sq 9 (both NIFTY 500 & 6 Index Options scripts)
 * updated every minute during NSE live market hours and performs automatic post-close EOD capture.
 */
export function startGannAutoScheduler(options = {}) {
  const {
    scanFn = scanNifty500GannEntries,
    getAccessToken = () => '',
    gannFile = DEFAULT_GANN_FILE,
    gannStateFile = DEFAULT_GANN_STATE_FILE,
    indexScanFn = options.indexScanFn !== undefined
      ? options.indexScanFn
      : options.scanFn
        ? null
        : scanIndexOptionsGannEntries,
    indexGannFile = DEFAULT_GANN_INDEX_FILE,
    indexGannStateFile = DEFAULT_GANN_INDEX_STATE_FILE,
    indexScripts = INDEX_OPTIONS_SCRIPTS,
    dataFile = config.sheet.dataFile,
    storeImpl = mongoStore,
    intervalMs = 60_000,
    startupDelayMs = 2_000,
    stocksScanPaused = false,
    isMarketOpenFn = isNseMarketOpen,
    getClockFn = getIstClock,
    symbols = NIFTY_500_SYMBOLS,
    fetchImpl = fetch,
  } = options;

  const state = {
    enabled: true,
    stocksScanPaused: Boolean(stocksScanPaused),
    scheduleIst: 'Every 1m (09:00–15:35 IST Mon–Fri) + Auto-EOD (15:35+ IST)',
    lastScanAt: null,
    lastCaptureMode: null,
    lastDateKey: null,
    lastSource: null,
    lastError: null,
    lastIndexScanAt: null,
    lastIndexError: null,
  };

  let cachedSavedSnap = null;
  let cachedSavedIndexSnap = null;

  function toStatusMeta(snap) {
    if (!snap) return null;
    return {
      dateKey: snap.dateKey || null,
      fetchedAt: snap.fetchedAt || null,
      stocks: Array.isArray(snap.stocks) && snap.stocks.length > 0 ? [snap.stocks[0]] : [],
    };
  }

  async function readLocalMetaOnly(filePath) {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
      return toStatusMeta(parsed);
    } catch {
      return null;
    }
  }

  async function executeTick() {
    if (typeof scanFn !== 'function') return null;
    try {
      const clock = getClockFn();
      const marketOpen = Boolean(isMarketOpenFn());
      const [saved, savedIndex] = await Promise.all([
        loadSavedGannSnapshot(gannFile, storeImpl),
        typeof indexScanFn === 'function' ? loadSavedGannSnapshot(indexGannFile, storeImpl) : null,
      ]);
      if (saved) cachedSavedSnap = toStatusMeta(saved);
      if (savedIndex) cachedSavedIndexSnap = toStatusMeta(savedIndex);
      const needsStocksScan =
        !stocksScanPaused &&
        (marketOpen || savedNeedsEodCatchup(saved, clock) || !saved?.stocks?.length);
      const needsIndexScan =
        typeof indexScanFn === 'function' &&
        (marketOpen || savedNeedsEodCatchup(savedIndex, clock) || !savedIndex?.stocks?.length);

      if (!needsStocksScan && !needsIndexScan) {
        return null;
      }

      const captureMode = marketOpen
        ? 'auto_live'
        : savedNeedsEodCatchup(saved, clock) || savedNeedsEodCatchup(savedIndex, clock)
          ? 'auto_eod'
          : 'auto_seed';

      let primaryPayload = null;
      if (needsStocksScan) {
        primaryPayload = await scanFn({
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
        if (primaryPayload) cachedSavedSnap = toStatusMeta(primaryPayload);
        state.lastScanAt = primaryPayload?.fetchedAt || new Date().toISOString();
        state.lastCaptureMode = captureMode;
        state.lastDateKey = primaryPayload?.dateKey || clock.dateKey;
        state.lastSource = primaryPayload?.source || null;
        state.lastError = null;
      }

      if (needsStocksScan && needsIndexScan) {
        // Yield briefly between heavy 500-stock scan and Index Options scan so HTTP requests stay responsive
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      if (needsIndexScan) {
        try {
          const idxPayload = await indexScanFn({
            force: true,
            scripts: indexScripts,
            dataFile,
            gannFile: indexGannFile,
            gannStateFile: indexGannStateFile,
            fetchImpl,
            isMarketOpenFn,
            storeImpl,
          });
          if (idxPayload) cachedSavedIndexSnap = toStatusMeta(idxPayload);
          state.lastIndexScanAt = idxPayload?.fetchedAt || new Date().toISOString();
          state.lastIndexError = null;
          if (!primaryPayload) {
            primaryPayload = idxPayload;
          }
        } catch (idxErr) {
          state.lastIndexError = idxErr?.message || 'Scheduled Index Options Gann scan failed';
        }
      }

      return primaryPayload;
    } catch (err) {
      state.lastError = err?.message || 'Scheduled Gann scan failed';
      return null;
    }
  }

  const tick = createNonDropTick(executeTick, { isEnabledFn: () => state.enabled });

  const startupTimer = startupDelayMs > 0 ? setTimeout(() => void tick(), startupDelayMs) : null;
  startupTimer?.unref?.();
  const intervalTimer = intervalMs > 0 ? setInterval(() => void tick(), intervalMs) : null;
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
      const saved =
        cachedSavedSnap ||
        toStatusMeta(lastGannCache.payload) ||
        (await readLocalMetaOnly(gannFile));
      const savedIndex =
        cachedSavedIndexSnap ||
        toStatusMeta(lastIndexGannCache.payload) ||
        (typeof indexScanFn === 'function' ? await readLocalMetaOnly(indexGannFile) : null);
      return {
        ...state,
        todayDate: clock.dateKey,
        savedDateKey: saved?.dateKey || null,
        savedFetchedAt: saved?.fetchedAt || null,
        todayEodCaptured: Boolean(saved?.stocks?.length) && !savedNeedsEodCatchup(saved, clock),
        indexSavedDateKey: savedIndex?.dateKey || null,
        indexSavedFetchedAt: savedIndex?.fetchedAt || null,
        indexTodayEodCaptured:
          Boolean(savedIndex?.stocks?.length) && !savedNeedsEodCatchup(savedIndex, clock),
      };
    },
  };
}

// Backwards-compatible alias for existing callers/tests
export const scanNifty100GannEntries = scanNifty500GannEntries;
