import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { NIFTY_100_SYMBOLS, NIFTY_50_SYMBOL_SET } from '../config/nifty100Universe.js';
import { fetchLtp, fetchOhlc } from './growwClient.js';
import { getIstClock } from './historyService.js';
import { fetchPublicBatchOhlc } from './publicMarketFeed.js';
import { loadSavedSheetData } from './sheetBiasService.js';

export const DEFAULT_GANN_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-nifty100.json'
);

export const DEFAULT_GANN_STATE_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'gann-session-state.json'
);

const GANN_CACHE_TTL_MS = 4_000;
const MAX_GANN_ERROR_PCT = 0.002; // Strictly <= 0.002% tolerance allowed for stock filtering
let lastGannCache = { key: '', timestamp: 0, payload: null };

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

/**
 * Evaluates a stock strictly by accurate Gann Recommendation Resistance-High (SELL)
 * or Support-Low (BUY) rules, and immediately removes any signal if its kept High
 * is subsequently crossed upward (for SELL) or kept Low is broken downward (for BUY).
 */
export function evaluateStockGannEntry(stock, prevState = null) {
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

  // Build updated session state for persistent high/low invalidation tracking
  const nextState = {
    sellKeptHigh: prevState?.sellKeptHigh ?? null,
    sellMatchedName: prevState?.sellMatchedName ?? null,
    sellBrokenForDay: Boolean(prevState?.sellBrokenForDay),
    brokenSellHigh: prevState?.brokenSellHigh ?? null,
    buyKeptLow: prevState?.buyKeptLow ?? null,
    buyMatchedName: prevState?.buyMatchedName ?? null,
    buyBrokenForDay: Boolean(prevState?.buyBrokenForDay),
    brokenBuyLow: prevState?.brokenBuyLow ?? null,
  };

  if (crossedPrevSellHigh) {
    nextState.sellBrokenForDay = true;
    nextState.brokenSellHigh = prevState.sellKeptHigh;
    removalStatus = {
      side: 'SELL',
      keptExtreme: prevState.sellKeptHigh,
      currentHigh: high,
      currentLtp: ltp,
      levelName: prevState.sellMatchedName,
      reason: `Removed from SELL: crossed kept High ₹${Number(prevState.sellKeptHigh).toFixed(2)} (now High ₹${high.toFixed(2)}, LTP ₹${ltp.toFixed(2)})`,
    };
  }

  if (brokePrevBuyLow) {
    nextState.buyBrokenForDay = true;
    nextState.brokenBuyLow = prevState.buyKeptLow;
    if (!removalStatus) {
      removalStatus = {
        side: 'BUY',
        keptExtreme: prevState.buyKeptLow,
        currentLow: low,
        currentLtp: ltp,
        levelName: prevState.buyMatchedName,
        reason: `Removed from BUY: broke kept Low ₹${Number(prevState.buyKeptLow).toFixed(2)} (now Low ₹${low.toFixed(2)}, LTP ₹${ltp.toFixed(2)})`,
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
    activeEntry = round2(high);
    activeStopLoss = round2(Math.max(high, resMatchRaw.price));
    // Target lower Recommendation Levels below current LTP
    const allLowerRec = [sellEntry, ...sellTargets].filter((p) => p < ltp);
    activeTargets = (allLowerRec.length ? allLowerRec : [sellEntry, ...sellTargets]).slice(0, 4);
    accurateReason = `High ₹${high.toFixed(2)} matched ${resMatchRaw.name} ₹${resMatchRaw.price.toFixed(
      2
    )} (${resMatchRaw.errPct.toFixed(4)}%) & LTP ₹${ltp.toFixed(2)} holding below High`;
    priorityScore = Math.max(10, 120 - resMatchRaw.errPct * 5000);

    nextState.sellKeptHigh = high;
    nextState.sellMatchedName = resMatchRaw.name;
  } else if (chosenSide === 'BUY') {
    direction = 'BUY';
    signal = 'GANN BUY (SUP LOW)';
    isTriggered = true;
    isAccurateEntry = true;
    matchedLevel = supMatchRaw;
    activeEntry = round2(low);
    activeStopLoss = round2(Math.min(low, supMatchRaw.price));
    // Target upper Recommendation Levels above current LTP
    const allUpperRec = [buyEntry, ...buyTargets].filter((p) => p > ltp);
    activeTargets = (allUpperRec.length ? allUpperRec : [buyEntry, ...buyTargets]).slice(0, 4);
    accurateReason = `Low ₹${low.toFixed(2)} matched ${supMatchRaw.name} ₹${supMatchRaw.price.toFixed(
      2
    )} (${supMatchRaw.errPct.toFixed(4)}%) & LTP ₹${ltp.toFixed(2)} holding above Low`;
    priorityScore = Math.max(10, 120 - supMatchRaw.errPct * 5000);

    nextState.buyKeptLow = low;
    nextState.buyMatchedName = supMatchRaw.name;
  } else if (removalStatus) {
    signal = removalStatus.side === 'SELL' ? 'REMOVED (CROSSED HIGH)' : 'REMOVED (BROKE LOW)';
    accurateReason = removalStatus.reason;
  } else if (wasSellBrokenAlready || wasBuyBrokenAlready) {
    signal = wasSellBrokenAlready ? 'REMOVED (CROSSED HIGH)' : 'REMOVED (BROKE LOW)';
    accurateReason = wasSellBrokenAlready
      ? `Earlier Gann Resistance High ₹${Number(prevState.brokenSellHigh).toFixed(2)} was crossed`
      : `Earlier Gann Support Low ₹${Number(prevState.brokenBuyLow).toFixed(2)} was broken`;
  } else {
    accurateReason = `High ₹${high.toFixed(2)} / Low ₹${low.toFixed(
      2
    )} did not reject accurately at Gann Recommendation levels`;
  }

  return {
    symbol,
    indexGroup: NIFTY_50_SYMBOL_SET.has(symbol) ? 'NIFTY 50' : 'NIFTY NEXT 50',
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
    isRemoved: Boolean(removalStatus || wasSellBrokenAlready || wasBuyBrokenAlready),
    removalStatus,
    activeEntry,
    activeStopLoss,
    activeTargets,
    accurateReason,
    priorityScore: round2(priorityScore),
    _nextSessionState: nextState,
  };
}

async function fetchNifty100ViaGrowwApi(accessToken, symbols, fetchImpl, savedBackup) {
  const savedPcMap = new Map();
  for (const row of savedBackup?.data?.stocks || []) {
    const sym = String(row['Trading Symbol'] || '').replace(/^NSE:/, '').trim().toUpperCase();
    if (sym && Number(row['Prev Close']) > 0) {
      savedPcMap.set(sym, Number(row['Prev Close']));
    }
  }

  const allStocks = [];
  for (let i = 0; i < symbols.length; i += 25) {
    const chunk = symbols.slice(i, i + 25);
    const exchangeSymbols = chunk.map((s) => `NSE_${s}`);
    const [ohlcRes, ltpRes] = await Promise.all([
      fetchOhlc(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
      fetchLtp(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
    ]);
    const ohlcMap = ohlcRes?.payload || {};
    const ltpMap = ltpRes?.payload || {};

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
        allStocks.push({
          symbol: sym,
          ltp,
          open: Number(bar.open ?? ltp),
          high: Number(bar.high ?? ltp),
          low: Number(bar.low ?? ltp),
          prevClose,
        });
      }
    }
  }
  if (allStocks.length === 0) {
    throw new Error('Groww API returned empty OHLC/LTP payload for NIFTY 100');
  }
  return allStocks;
}

async function loadGannSessionState(stateFile, dateKey) {
  try {
    const parsed = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    if (parsed?.date === dateKey && parsed?.stocks) {
      return parsed.stocks;
    }
  } catch {
    // fresh state for new date or first run
  }
  return {};
}

export async function resetGannSessionState(stateFile = DEFAULT_GANN_STATE_FILE) {
  const dateKey = getIstClock().dateKey;
  const fresh = { date: dateKey, resetAt: new Date().toISOString(), stocks: {} };
  await fs.mkdir(path.dirname(stateFile), { recursive: true });
  await fs.writeFile(stateFile, JSON.stringify(fresh, null, 2), 'utf8');
  lastGannCache = { key: '', timestamp: 0, payload: null };
  return fresh;
}

/**
 * Fetches all 100 NIFTY 100 live quotes & computes Gann Recommendation Resistance-High (SELL)
 * and Support-Low (BUY) entries, removing stocks immediately once kept High/Low is crossed.
 */
export async function scanNifty100GannEntries({
  accessToken = '',
  force = false,
  symbols = NIFTY_100_SYMBOLS,
  dataFile = config.sheet.dataFile,
  gannFile = path.join(path.dirname(dataFile), 'gann-nifty100.json'),
  gannStateFile = path.join(path.dirname(gannFile), 'gann-session-state.json'),
  fetchImpl = fetch,
} = {}) {
  const allowCache = fetchImpl === fetch;
  const cacheKey = `${accessToken ? 'auth' : 'anon'}:${symbols.length}`;

  if (
    allowCache &&
    !force &&
    lastGannCache.payload &&
    lastGannCache.key === cacheKey &&
    Date.now() - lastGannCache.timestamp < GANN_CACHE_TTL_MS
  ) {
    return lastGannCache.payload;
  }

  let rawStocks = [];
  let source = 'public_nse_live';

  if (accessToken) {
    try {
      const savedBackup = await loadSavedSheetData(dataFile);
      rawStocks = await fetchNifty100ViaGrowwApi(accessToken, symbols, fetchImpl, savedBackup);
      source = 'groww_api';
    } catch {
      // Fall through cleanly to public NSE batch feed
    }
  }

  if (rawStocks.length === 0) {
    rawStocks = await fetchPublicBatchOhlc(symbols, fetchImpl, 20);
  }

  if (!rawStocks.length) {
    try {
      const saved = JSON.parse(await fs.readFile(gannFile, 'utf8'));
      if (saved?.stocks?.length) {
        return { ...saved, staleFallback: true };
      }
    } catch {
      // ignore missing fallback
    }
    throw new Error('Unable to fetch NIFTY 100 quotes for Gann Square of 9 scanner.');
  }

  const dateKey = getIstClock().dateKey;
  const prevSessionStates = await loadGannSessionState(gannStateFile, dateKey);
  const nextSessionStates = { ...prevSessionStates };

  const evaluated = rawStocks
    .map((raw) => {
      const symKey = String(raw.symbol || '').trim().toUpperCase();
      const res = evaluateStockGannEntry(raw, prevSessionStates[symKey] || null);
      if (res) {
        nextSessionStates[res.symbol] = res._nextSessionState;
        const { _nextSessionState, ...publicRow } = res;
        return publicRow;
      }
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => b.priorityScore - a.priorityScore || Math.abs(b.pctChange) - Math.abs(a.pctChange));

  // Persist updated session H/L state immediately
  await fs.mkdir(path.dirname(gannStateFile), { recursive: true });
  await fs.writeFile(
    gannStateFile,
    JSON.stringify({ date: dateKey, updatedAt: new Date().toISOString(), stocks: nextSessionStates }, null, 2),
    'utf8'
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
    fetchedAt: new Date().toISOString(),
    dateKey,
    source,
    savedFile: 'server/data/gann-nifty100.json',
    totalTracked: evaluated.length,
    summary: {
      accurateEntryCount: suggestedStocks.length,
      buyTriggeredCount: buySuggested.length,
      sellTriggeredCount: sellSuggested.length,
      removedCount: removedStocks.length,
    },
    sellSuggested,
    buySuggested,
    removedStocks,
    suggestedStocks,
    defaultCalculator,
    stocks: evaluated,
  };

  await fs.mkdir(path.dirname(gannFile), { recursive: true });
  await fs.writeFile(gannFile, JSON.stringify(payload, null, 2), 'utf8');

  if (allowCache) {
    lastGannCache = { key: cacheKey, timestamp: Date.now(), payload };
  }
  return payload;
}
