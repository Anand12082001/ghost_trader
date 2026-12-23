import path from 'node:path';
import { config } from '../config/env.js';
import { NSE_FNO_SYMBOLS } from '../config/nseFnoUniverse.js';
import { getNiftyStockSector } from '../config/niftySectorMap.js';
import { NIFTY_50_UNIVERSE } from '../config/niftyUniverse.js';
import { fetchHistoricalCandles, fetchQuote } from './growwClient.js';
import { createNonDropTick, getIstClock, isNseMarketOpen } from './historyService.js';
import { isNseRegularSessionOpen } from './marketOpenScheduler.js';
import { fetchGrowwCommoditySsrQuote, getMcxMarketHoursStatus } from './mcxCommodityService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import {
  dedupeAndSortCandles,
  fetchPublicMarketChart,
} from './publicMarketFeed.js';
import { analyzeSmartMoneyConcepts } from './smcIndicatorService.js';
import { recordAndSaveScanner2DailyExcel } from './scanner2ExcelService.js';
import { calcSupertrendSeries } from './technicalIndicators.js';

export const DEFAULT_SCANNER_FILE = path.join(config.dataDir, 'scanner-nifty50.json');
export const DEFAULT_SCANNER_4H_1H_FILE = path.join(config.dataDir, 'scanner-nifty50-4h-1h.json');
export const DEFAULT_SCANNER_1D_4H_FILE = path.join(config.dataDir, 'scanner-fno-1d-4h.json');

export const SCANNER_PRESETS = {
  '1h_15m': {
    id: '1h_15m',
    label: '1H → 15m Scanner',
    shortLabel: '1H → 15m',
    universeLabel: 'NIFTY 50',
    assetClass: 'NIFTY_50',
    defaultUniverse: 'NIFTY_50',
    cacheTtlMs: 60_000,
    rule1Interval: 60,
    rule1Label: '1H',
    rule2Interval: 15,
    rule2Label: '15m',
    popPrimaryLabel: '15m+1H',
    popFallbackLabel: '1H (3M)',
    defaultFile: DEFAULT_SCANNER_FILE,
  },
  '4h_1h': {
    id: '4h_1h',
    label: '4H → 1H F&O Scanner',
    shortLabel: '4H → 1H',
    universeLabel: 'NSE F&O',
    assetClass: 'NSE_FNO',
    defaultUniverse: 'NSE_FNO',
    cacheTtlMs: 180_000,
    rule1Interval: 240,
    rule1Label: '4H',
    rule2Interval: 60,
    rule2Label: '1H',
    popPrimaryLabel: '1H+4H',
    popFallbackLabel: '4H (3M)',
    defaultFile: DEFAULT_SCANNER_4H_1H_FILE,
  },
  '1d_4h': {
    id: '1d_4h',
    label: '1D → 4H F&O Scanner',
    shortLabel: '1D → 4H',
    universeLabel: 'NSE F&O',
    assetClass: 'NSE_FNO',
    defaultUniverse: 'NSE_FNO',
    cacheTtlMs: 300_000,
    rule1Interval: 1440,
    rule1Label: '1D',
    rule2Interval: 240,
    rule2Label: '4H',
    popPrimaryLabel: '4H+1D',
    popFallbackLabel: '1D (1Y)',
    defaultFile: DEFAULT_SCANNER_1D_4H_FILE,
  },
};

export function resolveScannerPreset(rawPreset = '1h_15m') {
  const key = String(rawPreset || '1h_15m').trim().toLowerCase();
  if (
    key === '1d_4h' ||
    key === '1d-4h' ||
    key === '1d' ||
    key === 'scanner3' ||
    key === 'daily_4h' ||
    key === 'daily-4h' ||
    key === 'fno' ||
    key === 'fno_1d_4h'
  ) {
    return SCANNER_PRESETS['1d_4h'];
  }
  if (key === '4h_1h' || key === '4h-1h' || key === '4h' || key === '4hr_1hr' || key === '4hr-1hr') {
    return SCANNER_PRESETS['4h_1h'];
  }
  return SCANNER_PRESETS['1h_15m'];
}

export const MCX_SCANNER_UNIVERSE = [
  {
    symbol: 'GOLD',
    label: 'Gold (MCX)',
    sector: 'MCX · Bullion',
    exchange: 'MCX',
    assetClass: 'MCX_COMMODITY',
    searchId: 'mcx_gold',
    benchmarkSymbol: 'GC=F',
  },
  {
    symbol: 'SILVER',
    label: 'Silver (MCX)',
    sector: 'MCX · Bullion',
    exchange: 'MCX',
    assetClass: 'MCX_COMMODITY',
    searchId: 'mcx_silver',
    benchmarkSymbol: 'SI=F',
  },
  {
    symbol: 'CRUDEOIL',
    label: 'Crude Oil (MCX)',
    sector: 'MCX · Energy',
    exchange: 'MCX',
    assetClass: 'MCX_COMMODITY',
    searchId: 'mcx_crudeoil',
    benchmarkSymbol: 'CL=F',
  },
  {
    symbol: 'NATURALGAS',
    label: 'Natural Gas (MCX)',
    sector: 'MCX · Energy',
    exchange: 'MCX',
    assetClass: 'MCX_COMMODITY',
    searchId: 'mcx_naturalgas',
    benchmarkSymbol: 'NG=F',
  },
  {
    symbol: 'COPPER',
    label: 'Copper (MCX)',
    sector: 'MCX · Base Metals',
    exchange: 'MCX',
    assetClass: 'MCX_COMMODITY',
    searchId: 'mcx_copper',
    benchmarkSymbol: 'HG=F',
  },
  {
    symbol: 'ALUMINIUM',
    label: 'Aluminium (MCX)',
    sector: 'MCX · Base Metals',
    exchange: 'MCX',
    assetClass: 'MCX_COMMODITY',
    searchId: 'mcx_aluminium',
    benchmarkSymbol: 'ALI=F',
  },
];

const SCANNER_CACHE_TTL_MS = 60_000;
const SCANNER_SCHEMA_VERSION = 'mcx-inr-v3';
const SCANNER_SL_PCT = 0.5;
const SCANNER_TARGET_PCT = 1.0;
const scannerCacheByPreset = new Map();
const inFlightScannerByKey = new Map();

/**
 * Strips server-only & duplicate arrays before sending scanner JSON over HTTP.
 * `compact: true` also omits `rule1Matches` & `rule2Matches` (saving ~800 KB on F&O background polls).
 */
export function formatScannerHttpPayload(payload = {}, { compact = false } = {}) {
  if (!payload || typeof payload !== 'object') return payload;
  const {
    entryLedger: _omitLedger,
    newEntries: _omitNewEntries,
    latestEntryBatch: _omitLatestBatch,
    rule1Matches,
    rule2Matches,
    notificationBatch,
    liveEntryBatches,
    ...rest
  } = payload;

  if (compact) {
    return {
      ...rest,
      compact: true,
      notificationBatch: Array.isArray(notificationBatch) ? notificationBatch.slice(0, 40) : [],
      liveEntryBatches: Array.isArray(liveEntryBatches) ? liveEntryBatches.slice(0, 8) : [],
    };
  }

  return {
    ...rest,
    rule1Matches: Array.isArray(rule1Matches) ? rule1Matches : [],
    rule2Matches: Array.isArray(rule2Matches) ? rule2Matches : [],
    notificationBatch: Array.isArray(notificationBatch) ? notificationBatch : [],
    liveEntryBatches: Array.isArray(liveEntryBatches) ? liveEntryBatches : [],
  };
}

const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const IST_HM_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function getFourHourBucketKey(epochSec, exchange = 'NSE') {
  const sec = Number(epochSec || 0);
  if (!Number.isFinite(sec) || sec <= 0) return '0';
  if (String(exchange).toUpperCase() === 'MCX') {
    // Anchor commodities globally into fixed 4-hour chronological windows
    return String(Math.floor(sec / 14_400));
  }
  const dt = new Date(sec * 1000);
  const dateKey = IST_DATE_FMT.format(dt);
  const hmParts = IST_HM_FMT.format(dt).split(':');
  const minsOfDay = Number(hmParts[0] || 0) * 60 + Number(hmParts[1] || 0);
  // NSE regular session (09:15–15:30 IST): Block 0 = 09:15–13:14, Block 1 = 13:15–15:30
  const blockIdx = minsOfDay < 13 * 60 + 15 ? 0 : 1;
  return `${dateKey}#${blockIdx}`;
}

/**
 * Aggregates 1-hour candles cleanly into session-aligned 4-hour OHLCV bars.
 */
export function aggregateToFourHourCandles(candles = [], exchange = 'NSE') {
  const sorted = dedupeAndSortCandles(candles);
  if (sorted.length === 0) return [];
  const buckets = new Map();
  for (const c of sorted) {
    const bucketKey = getFourHourBucketKey(c[0], exchange);
    const existing = buckets.get(bucketKey);
    if (!existing) {
      buckets.set(bucketKey, [c[0], c[1], c[2], c[3], c[4], c[5] ?? 0]);
    } else {
      existing[2] = Math.max(existing[2], c[2]);
      existing[3] = Math.min(existing[3], c[3]);
      existing[4] = c[4];
      existing[5] += Number(c[5] ?? 0);
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a[0] - b[0]);
}

/**
 * Normalizes native 4H candles by folding any trailing incomplete intra-bar live tick
 * (< 3.5h from the open bar start) into its active 4H bar without altering distinct 4H bars.
 */
function normalizeNativeFourHourCandles(candles = []) {
  const sorted = dedupeAndSortCandles(candles);
  if (sorted.length <= 1) return sorted;
  const merged = [];
  for (const c of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && c[0] - prev[0] < 12_600) {
      prev[2] = Math.max(prev[2], c[2]);
      prev[3] = Math.min(prev[3], c[3]);
      prev[4] = c[4];
      prev[5] += Number(c[5] ?? 0);
    } else {
      merged.push([c[0], c[1], c[2], c[3], c[4], c[5] ?? 0]);
    }
  }
  return merged;
}

export function computeScannerTradeLevels(
  entryPrice,
  signal = 'BUY',
  slPct = SCANNER_SL_PCT,
  targetPct = SCANNER_TARGET_PCT
) {
  const entry = Number(entryPrice);
  if (!Number.isFinite(entry) || entry <= 0) return null;
  const isBuy = String(signal).toUpperCase() === 'BUY';
  const slFrac = Number(slPct) / 100;
  const tgtFrac = Number(targetPct) / 100;
  return {
    entryPrice: round2(entry),
    stopLoss: round2(isBuy ? entry * (1 - slFrac) : entry * (1 + slFrac)),
    target: round2(isBuy ? entry * (1 + tgtFrac) : entry * (1 - tgtFrac)),
    slPct: Number(slPct),
    targetPct: Number(targetPct),
    riskRewardRatio: round2(Number(targetPct) / Math.max(0.01, Number(slPct))),
  };
}

function evaluateBarsBarrierOutcome(candles = [], startIdx = 0, isBuy = true, slPx = 0, tgtPx = 0) {
  for (let j = startIdx + 1; j < candles.length; j += 1) {
    const high = Number(candles[j][2]);
    const low = Number(candles[j][3]);
    if (isBuy) {
      if (low <= slPx) return { outcome: 'LOSS', exitIndex: j };
      if (high >= tgtPx) return { outcome: 'WIN', exitIndex: j };
    } else {
      if (high >= slPx) return { outcome: 'LOSS', exitIndex: j };
      if (low <= tgtPx) return { outcome: 'WIN', exitIndex: j };
    }
  }
  return null;
}

function runWalkForwardPopPass({
  bars = [],
  stSeries = null,
  alignSeries = null,
  slFrac,
  tgtFrac,
  tolFrac,
}) {
  let wins = 0;
  let losses = 0;
  if (!stSeries?.series?.length || stSeries.series.length < 15 || bars.length !== stSeries.series.length) {
    return { wins, losses };
  }

  const mSeries = stSeries.series;
  const hSeries = alignSeries?.series || null;
  let hPtr = 0;

  for (let i = 12; i < mSeries.length - 2; i += 1) {
    const bar = mSeries[i];
    const prevBar = mSeries[i - 1];
    if (!bar || (bar.trend !== 1 && bar.trend !== -1) || bar.supertrend == null) continue;
    if (prevBar?.trend !== bar.trend) continue; // strictly after flip bar

    if (hSeries) {
      while (hPtr + 1 < hSeries.length && hSeries[hPtr + 1].time <= bar.time) {
        hPtr += 1;
      }
      if (hSeries[hPtr]?.trend !== bar.trend) continue; // Rule 1 == Rule 2 alignment
    }

    const isBuy = bar.trend === 1;
    const st = Number(bar.supertrend);
    const touched = isBuy
      ? bar.low <= st * (1 + tolFrac) && bar.close > st
      : bar.high >= st * (1 - tolFrac) && bar.close < st;
    if (!touched) continue;

    const entryPx = Number(bar.close);
    if (!(entryPx > 0)) continue;
    const slPx = isBuy ? entryPx * (1 - slFrac) : entryPx * (1 + slFrac);
    const tgtPx = isBuy ? entryPx * (1 + tgtFrac) : entryPx * (1 - tgtFrac);

    const res = evaluateBarsBarrierOutcome(bars, i, isBuy, slPx, tgtPx);
    if (res) {
      if (res.outcome === 'WIN') wins += 1;
      else losses += 1;
      i = res.exitIndex; // non-overlapping forward tracking
    }
  }
  return { wins, losses };
}

/**
 * Computes walk-forward historical Probability of Profit (POP %) strictly for
 * Rule 3 setups using fixed 0.5% Stop Loss & 1.0% Target on the stock's own bars.
 * Supports both (15m + 1H) and (1H + 4H) timeframe pairs uniformly.
 */
export function computeRule3PopStats({
  candles1h = [],
  candles15m = [],
  st1h = null,
  st15 = null,
  candlesHigher = null,
  candlesLower = null,
  stHigher = null,
  stLower = null,
  primaryTimeframe = '15m+1H',
  fallbackTimeframe = '1H (3M)',
  tolerancePct = 0.1,
  slPct = SCANNER_SL_PCT,
  targetPct = SCANNER_TARGET_PCT,
}) {
  const effHigherCandles = candlesHigher || candles1h;
  const effLowerCandles = candlesLower || candles15m;
  const effHigherSt = stHigher || st1h;
  const effLowerSt = stLower || st15;

  const tolFrac = Math.max(0, Number(tolerancePct) || 0) / 100;
  const slFrac = Number(slPct) / 100;
  const tgtFrac = Number(targetPct) / 100;

  let wins = 0;
  let losses = 0;
  let timeframe = primaryTimeframe;

  if (effHigherSt?.series?.length >= 12) {
    const primary = runWalkForwardPopPass({
      bars: effLowerCandles,
      stSeries: effLowerSt,
      alignSeries: effHigherSt,
      slFrac,
      tgtFrac,
      tolFrac,
    });
    wins = primary.wins;
    losses = primary.losses;
  }

  // Fallback to higher-timeframe 3-month walk-forward when aligned lower sample < 2
  if (wins + losses < 2) {
    const fb = runWalkForwardPopPass({
      bars: effHigherCandles,
      stSeries: effHigherSt,
      alignSeries: null,
      slFrac,
      tgtFrac,
      tolFrac,
    });
    if (fb.wins + fb.losses > wins + losses) {
      wins = fb.wins;
      losses = fb.losses;
      timeframe = fallbackTimeframe;
    }
  }

  const sampleSize = wins + losses;
  return {
    popPct: sampleSize > 0 ? round2((wins / sampleSize) * 100) : null,
    sampleSize,
    wins,
    losses,
    expectancyPct: sampleSize > 0 ? round2((wins * Number(targetPct) - losses * Number(slPct)) / sampleSize) : null,
    timeframe,
    slPct: Number(slPct),
    targetPct: Number(targetPct),
  };
}

const MCX_USD_UNIT_MULT = {
  GOLD: 10 / 31.1034768,
  GOLDM: 10 / 31.1034768,
  SILVER: 1000 / 31.1034768,
  SILVERM: 1000 / 31.1034768,
  CRUDEOIL: 1,
  CRUDEOILM: 1,
  NATURALGAS: 1,
  NATGASMINI: 1,
  COPPER: 2.20462262,
  ALUMINIUM: 1 / 1000,
};

function scaleCandlesToInr(candles = [], scaleFactor = 1) {
  if (!(scaleFactor > 0) || Math.abs(scaleFactor - 1) < 1e-6) return candles;
  return candles.map((c) => [
    c[0],
    round2(Number(c[1]) * scaleFactor),
    round2(Number(c[2]) * scaleFactor),
    round2(Number(c[3]) * scaleFactor),
    round2(Number(c[4]) * scaleFactor),
    c[5] ?? 0,
  ]);
}

const IST_DT_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function formatIstSec(epochSec) {
  const sec = Number(epochSec || 0);
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  return `${IST_DT_FMT.format(new Date(sec * 1000))} IST`;
}

function getIstDateKeyFromSec(epochSec) {
  const sec = Number(epochSec || 0);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  return IST_DATE_FMT.format(new Date(sec * 1000));
}

/**
 * Ensures cached/saved scanner payloads do not show stale `touchedToday` flags
 * when served on a subsequent trading day before a fresh live scan finishes.
 */
function normalizeSnapshotTodayTouches(doc, currentDateKey) {
  if (!doc || !currentDateKey) return doc;
  const isSameDay = doc.dateKey === currentDateKey;
  const normalizeItem = (item) => {
    if (!item || typeof item !== 'object') return item;
    if (isSameDay && typeof item.touchedToday === 'boolean') {
      return item;
    }
    const lastTouchDateKey =
      item.lastTouch?.candleDateKey ||
      (item.lastTouch?.candleTimeSec ? getIstDateKeyFromSec(item.lastTouch.candleTimeSec) : '');
    const inferredToday = Boolean(lastTouchDateKey && lastTouchDateKey === currentDateKey);
    return {
      ...item,
      touchedToday: inferredToday,
      touchedTodayDateKey: currentDateKey,
      touchCountToday: inferredToday ? Math.max(1, Number(item.touchCountToday || 1)) : 0,
      touchedTodayTimeIst: inferredToday ? item.touchedTodayTimeIst || item.lastTouch?.timeIst || null : null,
      touchedTodayTimeSec: inferredToday ? item.touchedTodayTimeSec || item.lastTouch?.candleTimeSec || 0 : 0,
      todayTouches: inferredToday && Array.isArray(item.todayTouches) ? item.todayTouches : [],
    };
  };

  const finalMatches = Array.isArray(doc.finalMatches) ? doc.finalMatches.map(normalizeItem) : [];
  const rule2Matches = Array.isArray(doc.rule2Matches) ? doc.rule2Matches.map(normalizeItem) : [];
  const rule1Matches = Array.isArray(doc.rule1Matches) ? doc.rule1Matches.map(normalizeItem) : [];
  return {
    ...doc,
    finalMatches,
    rule2Matches,
    rule1Matches,
    summary: {
      ...(doc.summary || {}),
      touchedTodayCount: finalMatches.filter((x) => x.touchedToday).length,
    },
  };
}

function formatGrowwTimestamp(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      try {
        results[idx] = { status: 'fulfilled', value: await fn(items[idx], idx) };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function fetchInstrumentCandles({
  item,
  intervalInMinutes,
  accessToken = '',
  fetchImpl = fetch,
  includeMcxQuote = true,
  allow4hHourlyFallback = true,
  includeIntraday = true,
}) {
  const { symbol, exchange = 'NSE', benchmarkSymbol = null, searchId = null } = item;
  let candles = [];
  let quote = null;
  let feedSource = exchange === 'MCX' ? 'mcx_inr_parity' : 'public_nse_chart';
  let priceCurrency = 'INR';
  let mcxInrLtp = item.mcxInrLtp ?? null;
  let mcxDayChangePct = item.mcxDayChangePct ?? null;
  let inrScaleFactor = item.inrScaleFactor ?? 1;
  let candles1hCache = null;

  if (exchange === 'MCX') {
    if (accessToken) {
      try {
        const now = new Date();
        const lookbackDays = Number(intervalInMinutes) >= 240 ? 90 : Number(intervalInMinutes) >= 60 ? 45 : 12;
        const from = new Date(now.getTime() - lookbackDays * 86_400_000);
        const growwSymbol = `MCX_${symbol}`;
        const [cRes, qRes] = await Promise.allSettled([
          fetchHistoricalCandles(
            accessToken,
            {
              exchange: 'MCX',
              segment: 'COMMODITY',
              tradingSymbol: growwSymbol,
              startTime: formatGrowwTimestamp(from),
              endTime: formatGrowwTimestamp(now),
              intervalInMinutes,
            },
            fetchImpl
          ),
          includeMcxQuote
            ? fetchQuote(
                accessToken,
                { exchange: 'MCX', segment: 'COMMODITY', tradingSymbol: symbol },
                fetchImpl
              )
            : Promise.resolve(null),
        ]);
        if (cRes.status === 'fulfilled' && Array.isArray(cRes.value?.payload?.candles) && cRes.value.payload.candles.length > 0) {
          candles = dedupeAndSortCandles(cRes.value.payload.candles);
          feedSource = 'groww_api_mcx';
          priceCurrency = 'INR';
          inrScaleFactor = 1;
        }
        if (qRes.status === 'fulfilled' && qRes.value?.payload) {
          quote = qRes.value.payload;
          if (Number(quote?.last_price) > 0) {
            mcxInrLtp = round2(quote.last_price);
          }
          if (Number.isFinite(Number(quote?.day_change_perc))) {
            mcxDayChangePct = round2(quote.day_change_perc);
          }
        }
      } catch {
        // Fallback cleanly to MCX INR parity + Groww MCX SSR quote
      }
    }

    if (candles.length === 0 && benchmarkSymbol) {
      const [pubResult, ssrResult] = await Promise.allSettled([
        fetchPublicMarketChart(
          { tradingSymbol: benchmarkSymbol, exchange: 'NSE', intervalInMinutes },
          fetchImpl
        ),
        includeMcxQuote
          ? fetchGrowwCommoditySsrQuote({ searchId, tradingSymbol: symbol, fetchImpl })
          : Promise.resolve(null),
      ]);

      let rawBenchCandles = [];
      let rawBenchQuote = null;
      if (pubResult.status === 'fulfilled' && pubResult.value) {
        if (Array.isArray(pubResult.value.candles)) {
          rawBenchCandles = dedupeAndSortCandles(pubResult.value.candles);
        }
        if (pubResult.value.quote) {
          rawBenchQuote = pubResult.value.quote;
        }
      }

      if (ssrResult.status === 'fulfilled' && ssrResult.value?.livePrice) {
        const lp = ssrResult.value.livePrice;
        if (Number(lp.ltp) > 0) {
          mcxInrLtp = round2(lp.ltp);
        }
        if (Number(lp.ltp) > 0 && Number(lp.close) > 0) {
          mcxDayChangePct = round2(((Number(lp.ltp) - Number(lp.close)) / Number(lp.close)) * 100);
        }
      }

      const benchPx = Number(
        rawBenchQuote?.last_price || rawBenchCandles[rawBenchCandles.length - 1]?.[4] || 0
      );

      let scale = item.inrScaleFactor && item.inrScaleFactor > 0 ? Number(item.inrScaleFactor) : 0;
      if (!(scale > 0) && benchPx > 0) {
        if (mcxInrLtp && mcxInrLtp > 0) {
          scale = mcxInrLtp / benchPx;
        } else {
          try {
            for (const fxSym of ['INR=X', 'USDINR=X']) {
              const fxRes = await fetchPublicMarketChart(
                { tradingSymbol: fxSym, exchange: 'NSE', intervalInMinutes: 1440 },
                fetchImpl
              ).catch(() => null);
              const fxRate = Number(fxRes?.quote?.last_price || fxRes?.candles?.at(-1)?.[4] || 0);
              if (fxRate > 0) {
                scale = fxRate * (MCX_USD_UNIT_MULT[symbol] || 1);
                mcxInrLtp = round2(benchPx * scale);
                break;
              }
            }
          } catch {
            scale = 0;
          }
        }
      }

      if (scale > 0 && rawBenchCandles.length > 0) {
        inrScaleFactor = scale;
        candles = scaleCandlesToInr(rawBenchCandles, scale);
        quote = {
          ...(rawBenchQuote || {}),
          last_price: mcxInrLtp && !item.inrScaleFactor ? mcxInrLtp : round2(benchPx * scale),
          currency: 'INR',
        };
        priceCurrency = 'INR';
        feedSource = 'mcx_inr_parity';
      } else {
        candles = [];
      }
    }

    if (Number(intervalInMinutes) === 240) {
      candles = normalizeNativeFourHourCandles(candles);
      if (candles.length < 15 && allow4hHourlyFallback) {
        const res1h = await fetchInstrumentCandles({
          item: { ...item, mcxInrLtp, mcxDayChangePct, inrScaleFactor },
          intervalInMinutes: 60,
          accessToken,
          fetchImpl,
          includeMcxQuote: !mcxInrLtp,
          allow4hHourlyFallback: false,
        }).catch(() => null);
        if (res1h?.candles?.length > 0) {
          candles1hCache = res1h.candles;
          candles = aggregateToFourHourCandles(res1h.candles, 'MCX');
          if (!quote && res1h.quote) quote = res1h.quote;
          if (!mcxInrLtp && res1h.mcxInrLtp) mcxInrLtp = res1h.mcxInrLtp;
          if (mcxDayChangePct == null && res1h.mcxDayChangePct != null) mcxDayChangePct = res1h.mcxDayChangePct;
          if (res1h.inrScaleFactor > 0) inrScaleFactor = res1h.inrScaleFactor;
        }
      }
    }

    return { candles, quote, feedSource, priceCurrency, mcxInrLtp, mcxDayChangePct, inrScaleFactor, candles1hCache };
  }

  if (accessToken) {
    try {
      const now = new Date();
      const lookbackDays =
        Number(intervalInMinutes) >= 1440
          ? 365
          : Number(intervalInMinutes) >= 240
            ? 90
            : Number(intervalInMinutes) >= 60
              ? 45
              : 12;
      const from = new Date(now.getTime() - lookbackDays * 86_400_000);
      const res = await fetchHistoricalCandles(
        accessToken,
        {
          exchange: 'NSE',
          segment: 'CASH',
          tradingSymbol: symbol,
          startTime: formatGrowwTimestamp(from),
          endTime: formatGrowwTimestamp(now),
          intervalInMinutes,
        },
        fetchImpl
      );
      if (Array.isArray(res?.payload?.candles) && res.payload.candles.length > 0) {
        candles = dedupeAndSortCandles(res.payload.candles);
        feedSource = 'groww_api';
      }
    } catch {
      // Fallback cleanly to public market chart
    }
  }

  if (candles.length === 0 || !quote) {
    const pub = await fetchPublicMarketChart(
      { tradingSymbol: symbol, exchange: 'NSE', intervalInMinutes, includeIntraday },
      fetchImpl
    ).catch(() => null);
    if (candles.length === 0 && Array.isArray(pub?.candles)) {
      candles = dedupeAndSortCandles(pub.candles);
    }
    if (pub?.quote) {
      quote = pub.quote;
    }
  }

  if (Number(intervalInMinutes) === 240) {
    candles = normalizeNativeFourHourCandles(candles);
    if (candles.length < 15 && allow4hHourlyFallback) {
      const res1h = await fetchInstrumentCandles({
        item,
        intervalInMinutes: 60,
        accessToken,
        fetchImpl,
        includeMcxQuote: false,
        allow4hHourlyFallback: false,
        includeIntraday,
      }).catch(() => null);
      if (res1h?.candles?.length > 0) {
        candles1hCache = res1h.candles;
        candles = aggregateToFourHourCandles(res1h.candles, 'NSE');
        if (!quote && res1h.quote) quote = res1h.quote;
      }
    }
  }

  return { candles, quote, feedSource, priceCurrency, mcxInrLtp, mcxDayChangePct, inrScaleFactor: 1, candles1hCache };
}

/**
 * Evaluates Rule 3 on 15m candles after the current BUY/SELL Supertrend regime starts:
 * - BUY: a bar strictly after `flipIndex` (or live price on latest bar) touches or dips within
 *   `tolerancePct` above the 15m Supertrend Support line without closing below / flipping trend.
 * - SELL: a bar strictly after `flipIndex` (or live price on latest bar) touches or spikes within
 *   `tolerancePct` below the 15m Supertrend Resistance line without closing above / flipping trend.
 */
export function evaluateSupertrendTouchRule3({
  st15Series,
  livePrice = null,
  tolerancePct = 0.1,
  dateKey = null,
  isLiveSessionToday = null,
  nowSec = null,
}) {
  const targetDateKey = dateKey || getIstClock().dateKey;
  if (!st15Series?.series?.length || st15Series.value == null) {
    return {
      passed: false,
      touchingNow: false,
      touchedSinceFlip: false,
      touchedToday: false,
      touchedTodayDateKey: targetDateKey,
      touchCountToday: 0,
      touchedTodayTimeIst: null,
      touchedTodayTimeSec: 0,
      todayTouches: [],
      isFirstTouchAfterSignal: false,
      lastTouchBarAge: null,
      exactTouch: false,
      touchCount: 0,
      priorTouchCount: 0,
      priorTouches: [],
      lastTouch: null,
      liveDistancePct: null,
      supportOrResistanceLevel: null,
      flipStartLevel: null,
    };
  }

  const series = st15Series.series;
  const lastIdx = series.length - 1;
  const lastBar = series[lastIdx];
  const isBuy = st15Series.trend === 1;
  const tolFrac = Math.max(0, Number(tolerancePct) || 0) / 100;
  const activeSt = round2(st15Series.value);
  const flipIdx = st15Series.flipIndex;
  const flipStartLevel = round2(series[flipIdx]?.supertrend ?? activeSt);
  const cmp = Number(livePrice) > 0 ? Number(livePrice) : Number(lastBar.close);
  const lastBarDateKey = getIstDateKeyFromSec(lastBar?.time);
  const liveTodayAllowed =
    typeof isLiveSessionToday === 'boolean' ? isLiveSessionToday : lastBarDateKey === targetDateKey;

  const touchEvents = [];
  for (let i = flipIdx + 1; i <= lastIdx; i += 1) {
    const row = series[i];
    const st = Number(row?.supertrend);
    if (!Number.isFinite(st) || st <= 0) continue;
    const candleDateKey = getIstDateKeyFromSec(row.time);

    if (isBuy) {
      const exactTouch = row.low <= st;
      const withinBuffer = row.low <= st * (1 + tolFrac);
      if (withinBuffer) {
        const distPct = round2(((row.low - st) / st) * 100);
        touchEvents.push({
          barIndex: i,
          candleTimeSec: row.time,
          candleDateKey,
          timeIst: formatIstSec(row.time),
          touchPrice: round2(row.low),
          supertrendAtTouch: round2(st),
          distancePct: distPct,
          exactTouch,
          isLatestBar: i === lastIdx,
        });
      }
    } else {
      const exactTouch = row.high >= st;
      const withinBuffer = row.high >= st * (1 - tolFrac);
      if (withinBuffer) {
        const distPct = round2(((st - row.high) / st) * 100);
        touchEvents.push({
          barIndex: i,
          candleTimeSec: row.time,
          candleDateKey,
          timeIst: formatIstSec(row.time),
          touchPrice: round2(row.high),
          supertrendAtTouch: round2(st),
          distancePct: distPct,
          exactTouch,
          isLatestBar: i === lastIdx,
        });
      }
    }
  }

  const lastBarTouched = touchEvents.some((ev) => ev.isLatestBar);
  const liveTouchNearLine =
    cmp > 0 &&
    activeSt > 0 &&
    (isBuy
      ? cmp >= activeSt * (1 - 0.0005) && cmp <= activeSt * (1 + tolFrac)
      : cmp <= activeSt * (1 + 0.0005) && cmp >= activeSt * (1 - tolFrac));

  const touchingNow = Boolean(lastBarTouched || liveTouchNearLine);
  const effectiveLiveSec = Number(nowSec) > 0 && liveTodayAllowed ? Number(nowSec) : Number(lastBar?.time || 0);
  const liveTouchTimeIst = `${formatIstSec(effectiveLiveSec)} (Live)`;
  if (liveTouchNearLine && !lastBarTouched) {
    const liveDist = isBuy
      ? round2(((cmp - activeSt) / activeSt) * 100)
      : round2(((activeSt - cmp) / activeSt) * 100);
    touchEvents.push({
      barIndex: lastIdx,
      candleTimeSec: effectiveLiveSec,
      candleDateKey: liveTodayAllowed ? targetDateKey : lastBarDateKey,
      timeIst: liveTouchTimeIst,
      touchPrice: round2(cmp),
      supertrendAtTouch: activeSt,
      distancePct: liveDist,
      exactTouch: isBuy ? cmp <= activeSt : cmp >= activeSt,
      isLatestBar: true,
      liveQuoteTouch: true,
    });
  }

  const todayBarTouchEvents = touchEvents.filter((ev) => ev.candleDateKey === targetDateKey);
  const liveTouchTodayBeyondBar = Boolean(
    liveTouchNearLine && liveTodayAllowed && !todayBarTouchEvents.some((ev) => ev.isLatestBar)
  );
  const touchedToday = Boolean(todayBarTouchEvents.length > 0 || (liveTouchNearLine && liveTodayAllowed));
  const touchCountToday = todayBarTouchEvents.length + (liveTouchTodayBeyondBar ? 1 : 0);
  const lastTodayBarEv =
    todayBarTouchEvents.length > 0 ? todayBarTouchEvents[todayBarTouchEvents.length - 1] : null;
  const touchedTodayTimeSec = liveTouchTodayBeyondBar
    ? effectiveLiveSec
    : Number(lastTodayBarEv?.candleTimeSec || 0);
  const touchedTodayTimeIst = liveTouchTodayBeyondBar
    ? liveTouchTimeIst
    : lastTodayBarEv?.timeIst || null;
  const todayTouches = [
    ...todayBarTouchEvents.map((ev) => ({
      timeIst: ev.timeIst,
      touchPrice: ev.touchPrice,
      supertrendAtTouch: ev.supertrendAtTouch,
      distancePct: ev.distancePct,
      exactTouch: ev.exactTouch,
      liveQuoteTouch: Boolean(ev.liveQuoteTouch),
    })),
    ...(liveTouchTodayBeyondBar
      ? [
          {
            timeIst: liveTouchTimeIst,
            touchPrice: round2(cmp),
            supertrendAtTouch: activeSt,
            distancePct: round2(
              isBuy ? ((cmp - activeSt) / activeSt) * 100 : ((activeSt - cmp) / activeSt) * 100
            ),
            exactTouch: isBuy ? cmp <= activeSt : cmp >= activeSt,
            liveQuoteTouch: true,
          },
        ]
      : []),
  ].slice(-5);

  const touchedSinceFlip = touchEvents.length > 0;
  const lastTouch = touchEvents.length > 0 ? touchEvents[touchEvents.length - 1] : null;
  const lastTouchBarAge = lastTouch ? Math.max(0, lastIdx - Number(lastTouch.barIndex ?? lastIdx)) : null;
  const isFirstTouchAfterSignal = Boolean(
    touchedSinceFlip && touchEvents.length === 1 && (touchingNow || (lastTouchBarAge !== null && lastTouchBarAge <= 1))
  );
  const priorTouchEvents = touchEvents.filter((ev) => !ev.isLatestBar);
  const priorTouchCount = priorTouchEvents.length;
  const priorTouches = priorTouchEvents.slice(-5).map((ev) => ({
    timeIst: ev.timeIst,
    touchPrice: ev.touchPrice,
    supertrendAtTouch: ev.supertrendAtTouch,
    distancePct: ev.distancePct,
    exactTouch: ev.exactTouch,
  }));
  const exactTouch = touchEvents.some((ev) => ev.exactTouch);
  const liveDistancePct =
    cmp > 0 && activeSt > 0
      ? round2(isBuy ? ((cmp - activeSt) / activeSt) * 100 : ((activeSt - cmp) / activeSt) * 100)
      : null;

  return {
    passed: touchedSinceFlip,
    touchingNow,
    touchedSinceFlip,
    touchedToday,
    touchedTodayDateKey: targetDateKey,
    touchCountToday,
    touchedTodayTimeIst,
    touchedTodayTimeSec,
    todayTouches,
    isFirstTouchAfterSignal,
    lastTouchBarAge,
    exactTouch,
    touchCount: touchEvents.length,
    priorTouchCount,
    priorTouches,
    lastTouch,
    liveDistancePct,
    supportOrResistanceLevel: activeSt,
    flipStartLevel,
  };
}

/**
 * Maintains today's live-entering Scanner notification batch ledger (`LIVE_ENTERED`,
 * `SIGNAL_FLIP_ENTRY`, `RETOUCH_LIVE_ENTRY`) AND continuously monitors `0.5% SL` /
 * `1.0% Target` hits (`TARGET_HIT`, `SL_HIT`) for every entered Rule 3 setup.
 */
export function updateScannerEntryLedger({
  prevDoc = null,
  finalMatches = [],
  latestByKey = {},
  dateKey,
  presetCfg = SCANNER_PRESETS['1h_15m'],
  includeMcx = true,
  now = new Date(),
}) {
  const idTag =
    presetCfg?.id === '4h_1h' ? '4H1H-' : presetCfg?.id === '1d_4h' ? '1D4H-' : '';
  const validPrevLedger =
    prevDoc?.schemaVersion === SCANNER_SCHEMA_VERSION &&
    prevDoc?.entryLedger?.dateKey === dateKey;
  const prevLedger = validPrevLedger
    ? prevDoc.entryLedger
    : {
        dateKey,
        seenByKey: {},
        tradeMonitors: {},
        notificationBatch: [],
        liveEntryBatches: [],
      };

  const keepKey = (symKey = '', entry = null) =>
    includeMcx || (!String(symKey).startsWith('MCX:') && entry?.exchange !== 'MCX');
  const seenByKey = Object.fromEntries(
    Object.entries(prevLedger.seenByKey || {}).filter(([k, v]) => keepKey(k, v))
  );
  const tradeMonitors = Object.fromEntries(
    Object.entries(prevLedger.tradeMonitors || {}).filter(([k, v]) => keepKey(k, v))
  );
  const prevBatchList = (Array.isArray(prevLedger.notificationBatch) ? prevLedger.notificationBatch : []).filter(
    (item) => includeMcx || item?.exchange !== 'MCX'
  );
  const prevBatches = (Array.isArray(prevLedger.liveEntryBatches) ? prevLedger.liveEntryBatches : []).filter(
    (b) => includeMcx || (Array.isArray(b?.items) ? b.items.some((x) => x?.exchange !== 'MCX') : true)
  );
  const nextBatchNum = prevBatches.length + 1;
  const nowIso = now.toISOString();
  const nowIst = `${IST_DT_FMT.format(now)} IST`;
  const nowSec = Math.floor(now.getTime() / 1000);
  const newEvents = [];

  // 1) Ensure every currently qualified Rule 3 match has a frozen Entry / 0.5% SL / 1.0% Target monitor
  for (const item of finalMatches) {
    const symKey = `${item.exchange || 'NSE'}:${item.symbol}`;
    const tradeKey = `${symKey}:${item.signal}`;
    if (!tradeMonitors[tradeKey]) {
      const levels = computeScannerTradeLevels(item.ltp, item.signal, SCANNER_SL_PCT, SCANNER_TARGET_PCT);
      if (levels) {
        tradeMonitors[tradeKey] = {
          tradeKey,
          symbol: item.symbol,
          label: item.label || item.symbol,
          exchange: item.exchange || 'NSE',
          assetClass: item.assetClass || (item.exchange === 'MCX' ? 'MCX_COMMODITY' : 'NIFTY_50'),
          sector: item.sector || (item.exchange === 'MCX' ? 'MCX Commodities' : 'NIFTY 50'),
          signal: item.signal,
          ...levels,
          enteredAt: nowIso,
          enteredAtIst: nowIst,
          enteredSec: nowSec,
          status: 'ACTIVE',
          completed: false,
          exitPrice: null,
          exitTime: null,
          exitTimeIst: null,
          pnlPct: 0,
          currentLtp: round2(item.ltp),
          popPct: item.pop?.popPct ?? null,
          smcSignal: item.smc?.available ? item.smc.signal : null,
          preset: presetCfg.id,
          presetLabel: presetCfg.label,
          rule1Timeframe: presetCfg.rule1Label,
          rule2Timeframe: presetCfg.rule2Label,
        };
      }
    }
  }

  // 2) Monitor ALL active trades today (even if later bars moved away from Supertrend or flipped it!)
  for (const [tradeKey, rawMon] of Object.entries(tradeMonitors)) {
    const mon = { ...rawMon };
    if (mon.status === 'ACTIVE') {
      const liveQuoteInfo = latestByKey[`${mon.exchange || 'NSE'}:${mon.symbol}`];
      const livePx = Number(liveQuoteInfo?.ltp || mon.currentLtp || mon.entryPrice);
      const barsSinceEntry = (liveQuoteInfo?.candlesRule2 || liveQuoteInfo?.candles15m || []).filter(
        (b) => Number(b?.[0] || 0) > Number(mon.enteredSec || 0)
      );
      const isBuy = mon.signal === 'BUY';

      let resolvedHit = null;
      // Check post-entry bars first (conservative SL-first ordering)
      for (const bar of barsSinceEntry) {
        const hi = Number(bar[2]);
        const lo = Number(bar[3]);
        if (isBuy) {
          if (lo <= mon.stopLoss) {
            resolvedHit = { status: 'SL_HIT', exitPrice: mon.stopLoss, pnlPct: -SCANNER_SL_PCT };
            break;
          }
          if (hi >= mon.target) {
            resolvedHit = { status: 'TARGET_HIT', exitPrice: mon.target, pnlPct: SCANNER_TARGET_PCT };
            break;
          }
        } else {
          if (hi >= mon.stopLoss) {
            resolvedHit = { status: 'SL_HIT', exitPrice: mon.stopLoss, pnlPct: -SCANNER_SL_PCT };
            break;
          }
          if (lo <= mon.target) {
            resolvedHit = { status: 'TARGET_HIT', exitPrice: mon.target, pnlPct: SCANNER_TARGET_PCT };
            break;
          }
        }
      }

      // Also check live quote directly when intraday tick breached SL/Target before bar close
      if (!resolvedHit && livePx > 0) {
        if (isBuy) {
          if (livePx <= mon.stopLoss) {
            resolvedHit = { status: 'SL_HIT', exitPrice: round2(livePx), pnlPct: round2(((livePx - mon.entryPrice) / mon.entryPrice) * 100) };
          } else if (livePx >= mon.target) {
            resolvedHit = { status: 'TARGET_HIT', exitPrice: round2(livePx), pnlPct: round2(((livePx - mon.entryPrice) / mon.entryPrice) * 100) };
          }
        } else {
          if (livePx >= mon.stopLoss) {
            resolvedHit = { status: 'SL_HIT', exitPrice: round2(livePx), pnlPct: round2(((mon.entryPrice - livePx) / mon.entryPrice) * 100) };
          } else if (livePx <= mon.target) {
            resolvedHit = { status: 'TARGET_HIT', exitPrice: round2(livePx), pnlPct: round2(((mon.entryPrice - livePx) / mon.entryPrice) * 100) };
          }
        }
      }

      if (resolvedHit) {
        mon.status = resolvedHit.status;
        mon.completed = true;
        mon.exitPrice = resolvedHit.exitPrice;
        mon.exitTime = nowIso;
        mon.exitTimeIst = nowIst;
        mon.pnlPct = resolvedHit.pnlPct;
        mon.currentLtp = round2(livePx || resolvedHit.exitPrice);

        newEvents.push({
          id: `SCAN-${idTag}${resolvedHit.status}-${dateKey}-${mon.exchange || 'NSE'}-${mon.symbol}-${mon.signal}-B${nextBatchNum}`,
          batchId: `SCAN-${idTag}BATCH-${dateKey}-${nextBatchNum}`,
          batchNumber: nextBatchNum,
          eventType: resolvedHit.status,
          preset: presetCfg.id,
          presetLabel: presetCfg.label,
          rule1Timeframe: presetCfg.rule1Label,
          rule2Timeframe: presetCfg.rule2Label,
          symbol: mon.symbol,
          label: mon.label || mon.symbol,
          exchange: mon.exchange || 'NSE',
          assetClass: mon.assetClass,
          sector: mon.sector,
          signal: mon.signal,
          ltp: mon.currentLtp,
          entryPrice: mon.entryPrice,
          stopLoss: mon.stopLoss,
          target: mon.target,
          exitPrice: mon.exitPrice,
          pnlPct: mon.pnlPct,
          tradeStatus: mon.status,
          priceCurrency: 'INR',
          popPct: mon.popPct ?? null,
          smcSignal: mon.smcSignal ?? null,
          enteredAt: nowIso,
          enteredAtIst: nowIst,
        });
      } else if (livePx > 0 && mon.entryPrice > 0) {
        mon.currentLtp = round2(livePx);
        mon.pnlPct = round2(
          isBuy
            ? ((livePx - mon.entryPrice) / mon.entryPrice) * 100
            : ((mon.entryPrice - livePx) / mon.entryPrice) * 100
        );
      }
    }
    tradeMonitors[tradeKey] = mon;
  }

  // 3) Emit entry / retouch events and bind `tradePlan` directly onto Rule 3 cards
  for (const item of finalMatches) {
    const symKey = `${item.exchange || 'NSE'}:${item.symbol}`;
    const tradeKey = `${symKey}:${item.signal}`;
    const mon = tradeMonitors[tradeKey];
    if (mon) {
      item.tradePlan = { ...mon };
    }

    const prev = seenByKey[symKey];
    let eventType = null;
    if (!prev) {
      eventType = 'LIVE_ENTERED';
    } else if (prev.signal !== item.signal) {
      eventType = 'SIGNAL_FLIP_ENTRY';
    } else if (!prev.touchingNow && item.touchingNow) {
      eventType = 'RETOUCH_LIVE_ENTRY';
    }

    if (eventType) {
      newEvents.push({
        id: `SCAN-${idTag}ENT-${dateKey}-${item.exchange || 'NSE'}-${item.symbol}-${item.signal}-B${nextBatchNum}`,
        batchId: `SCAN-${idTag}BATCH-${dateKey}-${nextBatchNum}`,
        batchNumber: nextBatchNum,
        eventType,
        preset: presetCfg.id,
        presetLabel: presetCfg.label,
        rule1Timeframe: presetCfg.rule1Label,
        rule2Timeframe: presetCfg.rule2Label,
        symbol: item.symbol,
        label: item.label || item.symbol,
        exchange: item.exchange || 'NSE',
        assetClass: item.assetClass || (item.exchange === 'MCX' ? 'MCX_COMMODITY' : 'NIFTY_50'),
        sector: item.sector || (item.exchange === 'MCX' ? 'MCX Commodities' : 'NIFTY 50'),
        signal: item.signal,
        ltp: item.ltp,
        entryPrice: mon?.entryPrice ?? round2(item.ltp),
        stopLoss: mon?.stopLoss ?? null,
        target: mon?.target ?? null,
        tradeStatus: mon?.status ?? 'ACTIVE',
        pnlPct: mon?.pnlPct ?? 0,
        benchmarkSymbol: item.benchmarkSymbol || null,
        priceCurrency: 'INR',
        dayChangePct: item.dayChangePct ?? null,
        supertrendRule1: item.supertrendRule1,
        supertrendRule2: item.supertrendRule2,
        supertrend1h: item.supertrend1h,
        supertrend15m: item.supertrend15m,
        touchingNow: Boolean(item.touchingNow),
        touchedSinceFlip: Boolean(item.touchedSinceFlip),
        touchedToday: Boolean(item.touchedToday),
        touchedTodayDateKey: item.touchedTodayDateKey || dateKey,
        touchCountToday: item.touchCountToday ?? 0,
        touchedTodayTimeIst: item.touchedTodayTimeIst || null,
        priorTouchCount: item.priorTouchCount ?? 0,
        touchCount: item.touchCount ?? 0,
        liveDistancePct: item.liveDistancePct ?? null,
        supportOrResistanceLabel: item.supportOrResistanceLabel || `${presetCfg.rule2Label} Supertrend`,
        popPct: item.pop?.popPct ?? null,
        smcSignal: item.smc?.available ? item.smc.signal : null,
        enteredAt: nowIso,
        enteredAtIst: nowIst,
      });
    }

    seenByKey[symKey] = {
      signal: item.signal,
      touchingNow: Boolean(item.touchingNow),
      touchCount: item.touchCount ?? 0,
      priorTouchCount: item.priorTouchCount ?? 0,
      ltp: item.ltp,
      enteredAt: prev?.enteredAt || nowIso,
      enteredAtIst: prev?.enteredAtIst || nowIst,
      lastSeenAt: nowIso,
    };
  }

  let notificationBatch = prevBatchList;
  let liveEntryBatches = prevBatches;
  if (newEvents.length > 0) {
    notificationBatch = [...newEvents, ...prevBatchList].slice(0, 150);
    const batchSummary = {
      batchId: `SCAN-${idTag}BATCH-${dateKey}-${nextBatchNum}`,
      batchNumber: nextBatchNum,
      preset: presetCfg.id,
      presetLabel: presetCfg.label,
      rule1Timeframe: presetCfg.rule1Label,
      rule2Timeframe: presetCfg.rule2Label,
      enteredAt: nowIso,
      enteredAtIst: nowIst,
      count: newEvents.length,
      buyCount: newEvents.filter((x) => x.signal === 'BUY').length,
      sellCount: newEvents.filter((x) => x.signal === 'SELL').length,
      niftyCount: newEvents.filter((x) => x.exchange !== 'MCX').length,
      mcxCount: newEvents.filter((x) => x.exchange === 'MCX').length,
      targetHitCount: newEvents.filter((x) => x.eventType === 'TARGET_HIT').length,
      slHitCount: newEvents.filter((x) => x.eventType === 'SL_HIT').length,
      symbols: newEvents.map((x) => x.symbol),
      items: newEvents,
    };
    liveEntryBatches = [batchSummary, ...prevBatches].slice(0, 30);
  }

  const monitoredTrades = Object.values(tradeMonitors).sort(
    (a, b) => (b.enteredSec || 0) - (a.enteredSec || 0)
  );
  const targetHitCount = monitoredTrades.filter((m) => m.status === 'TARGET_HIT').length;
  const slHitCount = monitoredTrades.filter((m) => m.status === 'SL_HIT').length;
  const activeCount = monitoredTrades.filter((m) => m.status === 'ACTIVE').length;
  const resolvedCount = targetHitCount + slHitCount;
  const tradeSummary = {
    totalMonitored: monitoredTrades.length,
    activeCount,
    targetHitCount,
    slHitCount,
    resolvedCount,
    winRatePct: resolvedCount > 0 ? round2((targetHitCount / resolvedCount) * 100) : null,
  };

  return {
    entryLedger: {
      dateKey,
      seenByKey,
      tradeMonitors,
      notificationBatch,
      liveEntryBatches,
    },
    newEntries: newEvents,
    notificationBatch,
    liveEntryBatches,
    latestEntryBatch: liveEntryBatches[0] || null,
    monitoredTrades,
    tradeSummary,
  };
}

function buildScannerUniverse({
  symbols = null,
  includeMcx = false,
  mcxSymbols = null,
  presetCfg = SCANNER_PRESETS['1h_15m'],
}) {
  const isFnoDefault = presetCfg?.defaultUniverse === 'NSE_FNO';
  const eqSymbols =
    Array.isArray(symbols) && symbols.length > 0
      ? symbols.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
      : isFnoDefault
        ? NSE_FNO_SYMBOLS
        : NIFTY_50_UNIVERSE.map((x) => x.symbol);

  const equityItems = eqSymbols.map((sym) => {
    const mappedSector = getNiftyStockSector(sym);
    return {
      symbol: sym,
      label: sym,
      sector: mappedSector === 'OTHER' && isFnoDefault ? 'NSE F&O' : mappedSector,
      exchange: 'NSE',
      assetClass: presetCfg?.assetClass || 'NIFTY_50',
      searchId: null,
      benchmarkSymbol: null,
    };
  });

  let mcxItems = [];
  if (includeMcx && Array.isArray(mcxSymbols) && mcxSymbols.length > 0) {
    mcxItems = mcxSymbols
      .map((raw) => {
        if (raw && typeof raw === 'object' && raw.symbol) {
          return {
            exchange: 'MCX',
            assetClass: 'MCX_COMMODITY',
            sector: 'MCX Commodities',
            label: `${raw.symbol} (MCX)`,
            benchmarkSymbol: `${raw.symbol}=F`,
            searchId: `mcx_${String(raw.symbol).toLowerCase()}`,
            ...raw,
          };
        }
        const sym = String(raw || '').trim().toUpperCase();
        const found = MCX_SCANNER_UNIVERSE.find((c) => c.symbol === sym);
        return (
          found || {
            symbol: sym,
            label: `${sym} (MCX)`,
            sector: 'MCX Commodities',
            exchange: 'MCX',
            assetClass: 'MCX_COMMODITY',
            searchId: `mcx_${sym.toLowerCase()}`,
            benchmarkSymbol: `${sym}=F`,
          }
        );
      })
      .filter((x) => x.symbol);
  } else if (includeMcx && !symbols) {
    mcxItems = MCX_SCANNER_UNIVERSE;
  }

  return [...equityItems, ...mcxItems];
}

/**
 * Runs the 3-rule NIFTY 50 Supertrend Live Scanner (with optional MCX when explicitly enabled).
 * Supports two timeframe presets cleanly using the exact same rules:
 *   - `'1h_15m'` (default): Rule 1 = 1H, Rule 2 = 15m, Rule 3 = 15m S/R Touch
 *   - `'4h_1h'`          : Rule 1 = 4H, Rule 2 = 1H,  Rule 3 = 1H S/R Touch
 */
export async function runNifty50SupertrendScanner({
  preset = '1h_15m',
  period = 10,
  multiplier = 3,
  tolerancePct = 0.1,
  force = false,
  accessToken = '',
  fetchImpl = fetch,
  symbols = null,
  mcxSymbols = null,
  includeMcx = Boolean(config.features?.scannerIncludeMcx),
  scannerFile = null,
  isMarketOpenFn = isNseMarketOpen,
  isMcxOpenFn = () => getMcxMarketHoursStatus('NON_AGRI').isOpen,
  concurrency = 12,
} = {}) {
  const presetCfg = resolveScannerPreset(preset);
  const resolvedScannerFile = scannerFile || presetCfg.defaultFile;
  const safePeriod = Math.max(2, Math.min(50, Math.round(Number(period) || 10)));
  const safeMultiplier = Math.max(0.5, Math.min(10, Number(Number(multiplier) || 3).toFixed(2)));
  const safeTolerancePct = Math.max(0, Math.min(2, Number(Number(tolerancePct ?? 0.1).toFixed(2))));
  const effectiveConcurrency =
    !symbols && presetCfg.defaultUniverse === 'NSE_FNO' && concurrency === 12 ? 8 : concurrency;
  const includeIntradayCharts = presetCfg.defaultUniverse !== 'NSE_FNO';

  const universeItems = buildScannerUniverse({ symbols, includeMcx, mcxSymbols, presetCfg });
  const hasMcx = universeItems.some((x) => x.exchange === 'MCX');
  const niftyUniverseCount = universeItems.filter((x) => x.exchange !== 'MCX').length;
  const mcxUniverseCount = universeItems.filter((x) => x.exchange === 'MCX').length;

  const isDefaultRuntime =
    fetchImpl === fetch &&
    !symbols &&
    !mcxSymbols &&
    includeMcx === Boolean(config.features?.scannerIncludeMcx) &&
    resolvedScannerFile === presetCfg.defaultFile;
  const nseMarketOpen = Boolean(isMarketOpenFn());
  const mcxMarketOpen = hasMcx ? Boolean(isMcxOpenFn()) : false;
  const marketOpen = nseMarketOpen || mcxMarketOpen;
  const cacheKey = `${presetCfg.id}:${safePeriod}:${safeMultiplier}:${safeTolerancePct}:${niftyUniverseCount}:${mcxUniverseCount}:${hasMcx ? 'mcx' : 'nse'}`;
  const cachedEntry = scannerCacheByPreset.get(presetCfg.id);
  const cacheTtlMs = presetCfg.cacheTtlMs || SCANNER_CACHE_TTL_MS;

  if (
    isDefaultRuntime &&
    !force &&
    cachedEntry?.payload &&
    cachedEntry.key === cacheKey &&
    (!marketOpen || Date.now() - cachedEntry.timestamp < cacheTtlMs)
  ) {
    const normalizedCached = normalizeSnapshotTodayTouches(cachedEntry.payload, getIstClock().dateKey);
    return {
      ...normalizedCached,
      cached: true,
      newEntriesCount: 0,
      newEntries: [],
    };
  }

  // Single-flight deduplication: concurrent callers for the same preset share ONE scan
  if (isDefaultRuntime && inFlightScannerByKey.has(cacheKey)) {
    const shared = await inFlightScannerByKey.get(cacheKey);
    const normalizedShared = normalizeSnapshotTodayTouches(shared, getIstClock().dateKey);
    return {
      ...normalizedShared,
      cached: true,
      deduped: true,
      newEntriesCount: 0,
      newEntries: [],
    };
  }

  const runCore = async () => {

  let prevDoc = null;
  try {
    prevDoc = await mongoStore.readJsonWithFallback(
      resolvedScannerFile,
      docKeyFromFile(resolvedScannerFile)
    );
  } catch {
    prevDoc = null;
  }

  const isSavedSnapshotValid =
    prevDoc?.schemaVersion === SCANNER_SCHEMA_VERSION &&
    (prevDoc?.preset || '1h_15m') === presetCfg.id &&
    Boolean(prevDoc?.params?.includeMcx) === hasMcx &&
    prevDoc?.params?.period === safePeriod &&
    prevDoc?.params?.multiplier === safeMultiplier &&
    prevDoc?.params?.tolerancePct === safeTolerancePct &&
    Array.isArray(prevDoc?.rule1Matches) &&
    (!symbols
      ? presetCfg.defaultUniverse !== 'NSE_FNO' ||
        (prevDoc?.universe?.includes('NSE F&O') &&
          Number(prevDoc?.summary?.universeCount || 0) >= NSE_FNO_SYMBOLS.length)
      : prevDoc?.summary?.universeCount === universeItems.length) &&
    (hasMcx
      ? prevDoc.rule1Matches.some((m) => m.exchange === 'MCX') &&
        prevDoc.rule1Matches.every(
          (m) =>
            m.exchange !== 'MCX' ||
            (m.priceCurrency === 'INR' && m.feedSource !== 'mcx_benchmark_chart')
        )
      : !prevDoc.rule1Matches.some((m) => m.exchange === 'MCX') &&
        !(prevDoc.finalMatches || []).some((m) => m.exchange === 'MCX'));

  if (
    !force &&
    !marketOpen &&
    (!symbols || resolvedScannerFile !== presetCfg.defaultFile) &&
    isSavedSnapshotValid
  ) {
    const normalizedSaved = normalizeSnapshotTodayTouches(prevDoc, getIstClock().dateKey);
    return {
      ...normalizedSaved,
      marketOpen: false,
      marketClosed: true,
      nseMarketOpen,
      mcxMarketOpen,
      cachedSnapshot: true,
      newEntriesCount: 0,
      newEntries: [],
    };
  }

  const startedAtMs = Date.now();
  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const clock = getIstClock(now);
  const nseRegularSessionToday = isNseRegularSessionOpen(now);
  const { rule1Interval, rule1Label, rule2Interval, rule2Label } = presetCfg;

  // Stage 1: Scan universe on Rule 1 timeframe (1H, 4H, or 1D)
  const stage1Results = await mapWithConcurrency(universeItems, effectiveConcurrency, async (item) => {
    const {
      candles,
      quote,
      feedSource,
      mcxInrLtp,
      mcxDayChangePct,
      inrScaleFactor,
      candles1hCache,
    } = await fetchInstrumentCandles({
      item,
      intervalInMinutes: rule1Interval,
      accessToken,
      fetchImpl,
      includeMcxQuote: true,
      includeIntraday: includeIntradayCharts,
    });
    const stRule1 = calcSupertrendSeries(candles, safePeriod, safeMultiplier);
    if (!stRule1 || stRule1.value == null || (stRule1.trend !== 1 && stRule1.trend !== -1)) {
      return {
        symbol: item.symbol,
        exchange: item.exchange,
        eligibleRule1: false,
        error: `Insufficient ${rule1Label} candles`,
      };
    }

    const lastBar1 = candles[candles.length - 1];
    const prevClose1d = rule1Interval === 1440 && candles.length >= 2 ? Number(candles[candles.length - 2]?.[4] || 0) : null;
    const evalPrice1 = round2(quote?.last_price || lastBar1?.[4] || 0);
    const ltp = item.exchange === 'MCX' && mcxInrLtp ? mcxInrLtp : evalPrice1;
    const dayChangePct =
      item.exchange === 'MCX' && mcxDayChangePct != null
        ? mcxDayChangePct
        : prevClose1d > 0 && evalPrice1 > 0
          ? round2(((evalPrice1 - prevClose1d) / prevClose1d) * 100)
          : Number.isFinite(Number(quote?.day_change_perc))
            ? round2(quote.day_change_perc)
            : null;
    const rule1Signal = stRule1.trend === 1 ? 'BUY' : 'SELL';
    const rule1Level = round2(stRule1.value);
    const rule1FlipIst = formatIstSec(stRule1.flipTimeSec);
    const rule1Close = round2(lastBar1?.[4] || evalPrice1);

    return {
      symbol: item.symbol,
      label: item.label,
      exchange: item.exchange,
      assetClass: item.assetClass,
      sector: item.sector,
      preset: presetCfg.id,
      presetLabel: presetCfg.label,
      rule1Timeframe: rule1Label,
      rule2Timeframe: rule2Label,
      benchmarkSymbol: item.benchmarkSymbol || null,
      mcxInrLtp: mcxInrLtp ?? null,
      mcxDayChangePct: mcxDayChangePct ?? null,
      inrScaleFactor,
      priceCurrency: 'INR',
      searchId: item.searchId || null,
      eligibleRule1: true,
      feedSource,
      ltp,
      evalLivePrice: evalPrice1,
      dayChangePct,
      trendRule1: stRule1.trend,
      signalRule1: rule1Signal,
      supertrendRule1: rule1Level,
      flipTimeRule1Sec: stRule1.flipTimeSec,
      flipTimeRule1Ist: rule1FlipIst,
      barsInTrendRule1: stRule1.barsInTrend,
      closeRule1: rule1Close,
      // Keep explicit timeframe keys (1H for 1h_15m; 4H for 4h_1h; 1D for 1d_4h)
      ...(rule1Interval === 60
        ? {
            trend1h: stRule1.trend,
            signal1h: rule1Signal,
            supertrend1h: rule1Level,
            flipTime1hSec: stRule1.flipTimeSec,
            flipTime1hIst: rule1FlipIst,
            barsInTrend1h: stRule1.barsInTrend,
            close1h: rule1Close,
          }
        : rule1Interval === 240
          ? {
              trend4h: stRule1.trend,
              signal4h: rule1Signal,
              supertrend4h: rule1Level,
              flipTime4hSec: stRule1.flipTimeSec,
              flipTime4hIst: rule1FlipIst,
              barsInTrend4h: stRule1.barsInTrend,
              close4h: rule1Close,
            }
          : {
              trend1d: stRule1.trend,
              signal1d: rule1Signal,
              supertrend1d: rule1Level,
              flipTime1dSec: stRule1.flipTimeSec,
              flipTime1dIst: rule1FlipIst,
              barsInTrend1d: stRule1.barsInTrend,
              close1d: rule1Close,
            }),
      _prevClose1d: prevClose1d,
      _candlesRule1: candles,
      _stRule1: stRule1,
      _candles1hPrefetched: candles1hCache || (rule1Interval === 60 ? candles : null),
    };
  });

  const failedSymbols = [];
  const rule1Matches = [];
  for (let i = 0; i < stage1Results.length; i += 1) {
    const res = stage1Results[i];
    const meta = universeItems[i];
    if (res.status === 'fulfilled' && res.value?.eligibleRule1) {
      rule1Matches.push(res.value);
    } else if (res.status === 'fulfilled' && !res.value?.eligibleRule1) {
      failedSymbols.push({
        symbol: meta.symbol,
        exchange: meta.exchange,
        reason: res.value?.error || `Insufficient ${rule1Label} data`,
      });
    } else {
      failedSymbols.push({
        symbol: meta.symbol,
        exchange: meta.exchange,
        reason: res.reason?.message || `${rule1Label} fetch error`,
      });
    }
  }

  // Stage 2: Re-scan ONLY Rule 1 items on Rule 2 timeframe (15m, 1H, or 4H) and keep matching BUY/SELL
  const stage2Results = await mapWithConcurrency(rule1Matches, effectiveConcurrency, async (itemRule1) => {
    let candlesRule2 = [];
    let quoteRule2 = null;
    if (rule2Interval === 60 && Array.isArray(itemRule1._candles1hPrefetched) && itemRule1._candles1hPrefetched.length > 0) {
      candlesRule2 = itemRule1._candles1hPrefetched;
    } else {
      const res2 = await fetchInstrumentCandles({
        item: itemRule1,
        intervalInMinutes: rule2Interval,
        accessToken,
        fetchImpl,
        includeMcxQuote: false,
        includeIntraday: includeIntradayCharts,
      });
      candlesRule2 = res2.candles;
      quoteRule2 = res2.quote;
    }

    const stRule2 = calcSupertrendSeries(candlesRule2, safePeriod, safeMultiplier);
    if (!stRule2 || stRule2.value == null || (stRule2.trend !== 1 && stRule2.trend !== -1)) {
      return { ...itemRule1, rule2Passed: false, rule3Passed: false };
    }

    const lastBar2 = candlesRule2[candlesRule2.length - 1];
    const evalPrice2 = round2(quoteRule2?.last_price || lastBar2?.[4] || itemRule1.evalLivePrice || 0);
    const ltp =
      itemRule1.exchange === 'MCX' && itemRule1.mcxInrLtp
        ? itemRule1.mcxInrLtp
        : round2(quoteRule2?.last_price || itemRule1.ltp || lastBar2?.[4] || 0);
    let priorDayClose1h = null;
    if (!includeIntradayCharts && rule2Interval === 60 && candlesRule2.length >= 2) {
      const lastDateKey2 = getIstDateKeyFromSec(lastBar2?.[0]);
      for (let k = candlesRule2.length - 2; k >= 0; k -= 1) {
        if (getIstDateKeyFromSec(candlesRule2[k]?.[0]) < lastDateKey2) {
          priorDayClose1h = Number(candlesRule2[k]?.[4] || 0) || null;
          break;
        }
      }
    }
    const dayChangePct =
      itemRule1.exchange === 'MCX' && itemRule1.dayChangePct != null
        ? itemRule1.dayChangePct
        : itemRule1._prevClose1d > 0 && ltp > 0 && !includeIntradayCharts
          ? round2(((ltp - itemRule1._prevClose1d) / itemRule1._prevClose1d) * 100)
          : priorDayClose1h > 0 && ltp > 0
            ? round2(((ltp - priorDayClose1h) / priorDayClose1h) * 100)
            : quoteRule2?.day_change_perc != null
              ? round2(quoteRule2.day_change_perc)
              : itemRule1.dayChangePct;
    const aligned = stRule2.trend === itemRule1.trendRule1;
    const rule2Signal = stRule2.trend === 1 ? 'BUY' : 'SELL';
    const rule2Level = round2(stRule2.value);
    const rule2FlipIst = formatIstSec(stRule2.flipTimeSec);
    const rule2Close = round2(lastBar2?.[4] || evalPrice2);

    const rule2TfFields =
      rule2Interval === 15
        ? {
            trend15m: stRule2.trend,
            signal15m: rule2Signal,
            supertrend15m: rule2Level,
            flipTime15mSec: stRule2.flipTimeSec,
            flipTime15mIst: rule2FlipIst,
            barsInTrend15m: stRule2.barsInTrend,
            close15m: rule2Close,
          }
        : rule2Interval === 60
          ? {
              trend1h: stRule2.trend,
              signal1h: rule2Signal,
              supertrend1h: rule2Level,
              flipTime1hSec: stRule2.flipTimeSec,
              flipTime1hIst: rule2FlipIst,
              barsInTrend1h: stRule2.barsInTrend,
              close1h: rule2Close,
            }
          : {
              trend4h: stRule2.trend,
              signal4h: rule2Signal,
              supertrend4h: rule2Level,
              flipTime4hSec: stRule2.flipTimeSec,
              flipTime4hIst: rule2FlipIst,
              barsInTrend4h: stRule2.barsInTrend,
              close4h: rule2Close,
            };

    if (!aligned) {
      return {
        ...itemRule1,
        ltp,
        dayChangePct,
        trendRule2: stRule2.trend,
        signalRule2: rule2Signal,
        supertrendRule2: rule2Level,
        flipTimeRule2Sec: stRule2.flipTimeSec,
        flipTimeRule2Ist: rule2FlipIst,
        barsInTrendRule2: stRule2.barsInTrend,
        ...rule2TfFields,
        rule2Passed: false,
        rule3Passed: false,
      };
    }

    // Stage 3: Check Rule 2 Supertrend Support/Resistance touch after entering BUY/SELL
    const isLiveInstrumentSessionToday =
      itemRule1.exchange === 'MCX' ? mcxMarketOpen : nseRegularSessionToday;
    const touch = evaluateSupertrendTouchRule3({
      st15Series: stRule2,
      livePrice: evalPrice2,
      tolerancePct: safeTolerancePct,
      dateKey: clock.dateKey,
      isLiveSessionToday: isLiveInstrumentSessionToday,
      nowSec,
    });

    return {
      ...itemRule1,
      ltp,
      dayChangePct,
      signal: itemRule1.signalRule1,
      trendRule2: stRule2.trend,
      signalRule2: rule2Signal,
      supertrendRule2: rule2Level,
      flipTimeRule2Sec: stRule2.flipTimeSec,
      flipTimeRule2Ist: rule2FlipIst,
      barsInTrendRule2: stRule2.barsInTrend,
      closeRule2: rule2Close,
      ...rule2TfFields,
      supportOrResistanceType: stRule2.trend === 1 ? 'MAX_SUPPORT' : 'MAX_RESISTANCE',
      supportOrResistanceLabel:
        stRule2.trend === 1 ? `${rule2Label} Supertrend Support` : `${rule2Label} Supertrend Resistance`,
      rule2Passed: true,
      rule3Passed: touch.passed,
      touchingNow: touch.touchingNow,
      touchedSinceFlip: touch.touchedSinceFlip,
      touchedToday: touch.touchedToday,
      touchedTodayDateKey: touch.touchedTodayDateKey,
      touchCountToday: touch.touchCountToday,
      touchedTodayTimeIst: touch.touchedTodayTimeIst,
      touchedTodayTimeSec: touch.touchedTodayTimeSec,
      todayTouches: touch.todayTouches,
      isFirstTouchAfterSignal: touch.isFirstTouchAfterSignal,
      lastTouchBarAge: touch.lastTouchBarAge,
      exactTouch: touch.exactTouch,
      touchCount: touch.touchCount,
      priorTouchCount: touch.priorTouchCount,
      priorTouches: touch.priorTouches,
      lastTouch: touch.lastTouch,
      liveDistancePct: touch.liveDistancePct,
      flipStartLevel15m: touch.flipStartLevel,
      flipStartLevelRule2: touch.flipStartLevel,
      _candlesRule2: candlesRule2,
      _stRule2: stRule2,
    };
  });

  const enrichedRule1 = [];
  const rule2Matches = [];
  const finalMatches = [];
  const latestByKey = {};

  for (let i = 0; i < stage2Results.length; i += 1) {
    const res = stage2Results[i];
    const row =
      res.status === 'fulfilled'
        ? res.value
        : { ...rule1Matches[i], rule2Passed: false, rule3Passed: false };
    latestByKey[`${row.exchange || 'NSE'}:${row.symbol}`] = {
      ltp: row.ltp,
      candles15m: row._candlesRule2 || [],
      candlesRule2: row._candlesRule2 || [],
    };
    enrichedRule1.push(row);
    if (row.rule2Passed) {
      rule2Matches.push(row);
      if (row.rule3Passed) {
        finalMatches.push(row);
      }
    }
  }

  // Enrich Rule 3 filtered matches ONLY with 1-hour SMC indicator + historical walk-forward POP %
  await mapWithConcurrency(finalMatches, Math.min(6, effectiveConcurrency), async (item) => {
    let candlesFor1hSmc =
      rule1Interval === 60
        ? item._candlesRule1
        : rule2Interval === 60
          ? item._candlesRule2
          : item._candles1hPrefetched;
    let smcTimeframe = '1H';

    if ((!candlesFor1hSmc || candlesFor1hSmc.length < 8) && item.symbol) {
      const res1h = await fetchInstrumentCandles({
        item,
        intervalInMinutes: 60,
        accessToken,
        fetchImpl,
        includeMcxQuote: false,
        includeIntraday: false,
      }).catch(() => null);
      if (res1h?.candles?.length >= 8) {
        candlesFor1hSmc = res1h.candles;
      } else if (item._candlesRule2?.length >= 8) {
        candlesFor1hSmc = item._candlesRule2;
        smcTimeframe = rule2Label;
      }
    }

    if (candlesFor1hSmc?.length >= 8) {
      const smcAnalysis = analyzeSmartMoneyConcepts({
        intradayCandles: candlesFor1hSmc,
        dailyCandles: rule1Interval === 1440 ? item._candlesRule1 : null,
        livePrice: item.ltp,
        tradeDirection: item.signal,
      });
      item.smc = { ...smcAnalysis, timeframe: smcTimeframe };
    } else {
      item.smc = null;
    }

    item.pop = computeRule3PopStats({
      candlesHigher: item._candlesRule1 || [],
      candlesLower: item._candlesRule2 || [],
      stHigher: item._stRule1 || null,
      stLower: item._stRule2 || null,
      primaryTimeframe: presetCfg.popPrimaryLabel,
      fallbackTimeframe: presetCfg.popFallbackLabel,
      tolerancePct: safeTolerancePct,
      slPct: SCANNER_SL_PCT,
      targetPct: SCANNER_TARGET_PCT,
    });
  });

  // Strip heavy transient candle/series arrays before caching & returning JSON
  for (const row of enrichedRule1) {
    delete row._candlesRule1;
    delete row._candlesRule2;
    delete row._stRule1;
    delete row._stRule2;
    delete row._candles1hPrefetched;
    delete row._prevClose1d;
  }

  finalMatches.sort((a, b) => {
    if (Boolean(a.touchedToday) !== Boolean(b.touchedToday)) return a.touchedToday ? -1 : 1;
    if (a.touchingNow !== b.touchingNow) return a.touchingNow ? -1 : 1;
    if (a.touchedToday && b.touchedToday) {
      const timeDiff = (b.touchedTodayTimeSec ?? 0) - (a.touchedTodayTimeSec ?? 0);
      if (timeDiff !== 0) return timeDiff;
    }
    if (a.exactTouch !== b.exactTouch) return a.exactTouch ? -1 : 1;
    return Math.abs(a.liveDistancePct ?? 999) - Math.abs(b.liveDistancePct ?? 999);
  });

  rule2Matches.sort((a, b) => {
    if (a.rule3Passed !== b.rule3Passed) return a.rule3Passed ? -1 : 1;
    return Math.abs(a.liveDistancePct ?? 999) - Math.abs(b.liveDistancePct ?? 999);
  });

  const ledgerUpdate = updateScannerEntryLedger({
    prevDoc,
    finalMatches,
    latestByKey,
    dateKey: clock.dateKey,
    presetCfg,
    includeMcx: hasMcx,
    now,
  });

  const scannedAtIso = now.toISOString();
  const scannedAtIst = `${IST_DT_FMT.format(now)} IST`;
  const radarFirstTouchAlerts = finalMatches
    .filter((item) => item.rule3Passed && item.isFirstTouchAfterSignal)
    .map((item) => ({
      id: `SCANNER-1ST-${presetCfg.id}-${item.exchange || 'NSE'}-${item.symbol}-${item.signal}-${
        item.flipTimeRule2Sec || item.lastTouch?.candleTimeSec || clock.dateKey
      }`,
      kind: 'SCANNER_FIRST_TOUCH',
      severity: 'HIGH',
      preset: presetCfg.id,
      presetLabel: presetCfg.label,
      rule1Timeframe: rule1Label,
      rule2Timeframe: rule2Label,
      symbol: item.symbol,
      label: item.label || item.symbol,
      exchange: item.exchange || 'NSE',
      sector: item.sector || 'NIFTY 50',
      signal: item.signal,
      direction: `${item.signal} · 1ST TOUCH`,
      ltp: item.ltp,
      dayChangePct: item.dayChangePct ?? null,
      supertrendRule1: item.supertrendRule1,
      supertrendRule2: item.supertrendRule2,
      supportOrResistanceLabel: item.supportOrResistanceLabel,
      touchingNow: Boolean(item.touchingNow),
      touchedToday: Boolean(item.touchedToday),
      touchedTodayDateKey: item.touchedTodayDateKey || clock.dateKey,
      touchCountToday: item.touchCountToday ?? 0,
      touchedTodayTimeIst: item.touchedTodayTimeIst || null,
      priorTouchCount: item.priorTouchCount ?? 0,
      touchCount: item.touchCount ?? 1,
      liveDistancePct: item.liveDistancePct ?? null,
      entryPrice: item.tradePlan?.entryPrice ?? item.ltp,
      stopLoss: item.tradePlan?.stopLoss ?? null,
      target: item.tradePlan?.target ?? null,
      popPct: item.pop?.popPct ?? null,
      smcSignal: item.smc?.available ? item.smc.signal : null,
      flipTimeRule2Ist: item.flipTimeRule2Ist || '—',
      triggeredAtIst: item.lastTouch?.timeIst || scannedAtIst,
      touchedAtIst: item.lastTouch?.timeIst || scannedAtIst,
      catalyst: `${rule1Label} ${item.signal} + ${rule2Label} ${item.signal} · 1st touch at ${
        item.supportOrResistanceLabel || `${rule2Label} Supertrend`
      } (${item.liveDistancePct != null ? `${item.liveDistancePct}% gap` : 'Live'})${
        item.pop?.popPct != null ? ` · POP ${item.pop.popPct}%` : ''
      }${item.smc?.available ? ` · 1H ${item.smc.signal}` : ''}`,
    }));

  const payload = {
    schemaVersion: SCANNER_SCHEMA_VERSION,
    preset: presetCfg.id,
    presetLabel: presetCfg.label,
    rule1Timeframe: rule1Label,
    rule2Timeframe: rule2Label,
    universe: hasMcx ? `${presetCfg.universeLabel} + MCX` : presetCfg.universeLabel,
    exchange: hasMcx ? 'NSE+MCX' : 'NSE',
    nseMarketOpen,
    mcxMarketOpen,
    marketOpen,
    marketClosed: !marketOpen,
    scannedAt: scannedAtIso,
    scannedAtIst,
    dateKey: clock.dateKey,
    scanDurationMs: Date.now() - startedAtMs,
    params: {
      preset: presetCfg.id,
      period: safePeriod,
      multiplier: safeMultiplier,
      tolerancePct: safeTolerancePct,
      slPct: SCANNER_SL_PCT,
      targetPct: SCANNER_TARGET_PCT,
      rule1Interval,
      rule2Interval,
      rule1Label,
      rule2Label,
      includeMcx: hasMcx,
    },
    summary: {
      universeCount: universeItems.length,
      niftyCount: niftyUniverseCount,
      fnoCount: presetCfg.defaultUniverse === 'NSE_FNO' ? niftyUniverseCount : 0,
      mcxCount: mcxUniverseCount,
      evaluatedRule1Count: rule1Matches.length,
      evaluated1hCount: rule1Matches.length,
      failedCount: failedSymbols.length,
      rule1Count: rule1Matches.length,
      rule1BuyCount: rule1Matches.filter((x) => x.signalRule1 === 'BUY').length,
      rule1SellCount: rule1Matches.filter((x) => x.signalRule1 === 'SELL').length,
      rule2Count: rule2Matches.length,
      rule2BuyCount: rule2Matches.filter((x) => x.signalRule2 === 'BUY').length,
      rule2SellCount: rule2Matches.filter((x) => x.signalRule2 === 'SELL').length,
      finalCount: finalMatches.length,
      finalNiftyCount: finalMatches.filter((x) => x.exchange !== 'MCX').length,
      finalMcxCount: finalMatches.filter((x) => x.exchange === 'MCX').length,
      finalBuyCount: finalMatches.filter((x) => x.signal === 'BUY').length,
      finalSellCount: finalMatches.filter((x) => x.signal === 'SELL').length,
      touchingNowCount: finalMatches.filter((x) => x.touchingNow).length,
      touchedTodayCount: finalMatches.filter((x) => x.touchedToday).length,
      firstTouchCount: radarFirstTouchAlerts.length,
      exactTouchCount: finalMatches.filter((x) => x.exactTouch).length,
      liveNotificationCount: ledgerUpdate.notificationBatch.length,
      newEntriesCount: ledgerUpdate.newEntries.length,
      liveBatchCount: ledgerUpdate.liveEntryBatches.length,
      ...ledgerUpdate.tradeSummary,
    },
    finalMatches,
    radarFirstTouchAlerts,
    rule2Matches,
    rule1Matches: enrichedRule1,
    failedSymbols,
    newEntries: ledgerUpdate.newEntries,
    notificationBatch: ledgerUpdate.notificationBatch,
    liveEntryBatches: ledgerUpdate.liveEntryBatches,
    latestEntryBatch: ledgerUpdate.latestEntryBatch,
    monitoredTrades: ledgerUpdate.monitoredTrades,
    tradeSummary: ledgerUpdate.tradeSummary,
    entryLedger: ledgerUpdate.entryLedger,
  };

  if (presetCfg.id === '4h_1h' || presetCfg.id === '1d_4h') {
    try {
      payload.dailyExcelExport = await recordAndSaveScanner2DailyExcel({
        payload,
        dataDir: path.dirname(resolvedScannerFile),
        exportsDir: path.join(path.dirname(resolvedScannerFile), 'exports'),
      });
    } catch {
      // Non-fatal daily Excel archival error
    }
  }

  if (isDefaultRuntime) {
    scannerCacheByPreset.set(presetCfg.id, {
      key: cacheKey,
      timestamp: Date.now(),
      payload,
    });
  }

  try {
    await mongoStore.writeJsonAndSync(
      resolvedScannerFile,
      payload,
      docKeyFromFile(resolvedScannerFile)
    );
  } catch {
    // Non-fatal persistence cache write failure
  }

  return payload;
  };

  if (!isDefaultRuntime) {
    return runCore();
  }

  const scanPromise = runCore().finally(() => {
    inFlightScannerByKey.delete(cacheKey);
  });
  inFlightScannerByKey.set(cacheKey, scanPromise);
  return scanPromise;
}

export async function readSavedScannerSnapshot({
  preset = '1h_15m',
  scannerFile = null,
  includeMcx = false,
} = {}) {
  const presetCfg = resolveScannerPreset(preset);
  const resolvedScannerFile = scannerFile || presetCfg.defaultFile;
  let saved = null;
  try {
    saved = await mongoStore.readJsonWithFallback(
      resolvedScannerFile,
      docKeyFromFile(resolvedScannerFile)
    );
  } catch {
    saved = null;
  }

  if (!saved || typeof saved !== 'object') {
    const defaultCount = presetCfg.defaultUniverse === 'NSE_FNO' ? NSE_FNO_SYMBOLS.length : NIFTY_50_UNIVERSE.length;
    return {
      schemaVersion: SCANNER_SCHEMA_VERSION,
      preset: presetCfg.id,
      presetLabel: presetCfg.label,
      rule1Timeframe: presetCfg.rule1Label,
      rule2Timeframe: presetCfg.rule2Label,
      universe: presetCfg.universeLabel,
      exchange: 'NSE',
      marketOpen: false,
      marketClosed: true,
      cachedSnapshot: true,
      hasSavedSnapshot: false,
      dateKey: getIstClock().dateKey,
      summary: {
        universeCount: defaultCount,
        niftyCount: presetCfg.defaultUniverse === 'NSE_FNO' ? 0 : defaultCount,
        fnoCount: presetCfg.defaultUniverse === 'NSE_FNO' ? defaultCount : 0,
        mcxCount: 0,
        evaluatedRule1Count: 0,
        evaluated1hCount: 0,
        failedCount: 0,
        rule1Count: 0,
        rule2Count: 0,
        finalCount: 0,
        touchingNowCount: 0,
        touchedTodayCount: 0,
      },
      finalMatches: [],
      radarFirstTouchAlerts: [],
      rule2Matches: [],
      rule1Matches: [],
      failedSymbols: [],
      newEntries: [],
      notificationBatch: [],
      liveEntryBatches: [],
      latestEntryBatch: null,
      monitoredTrades: [],
      tradeSummary: {
        totalMonitored: 0,
        activeCount: 0,
        targetHitCount: 0,
        slHitCount: 0,
        resolvedCount: 0,
        winRatePct: null,
      },
    };
  }

  const normalized = normalizeSnapshotTodayTouches(saved, getIstClock().dateKey);
  const stripMcx = (arr) =>
    includeMcx || !Array.isArray(arr) ? arr || [] : arr.filter((x) => (x?.exchange || 'NSE') !== 'MCX');

  const finalMatches = stripMcx(normalized.finalMatches);
  const rule2Matches = stripMcx(normalized.rule2Matches);
  const rule1Matches = stripMcx(normalized.rule1Matches);
  const notificationBatch = stripMcx(normalized.notificationBatch);
  const monitoredTrades = stripMcx(normalized.monitoredTrades);
  const radarFirstTouchAlerts = stripMcx(normalized.radarFirstTouchAlerts);

  return {
    ...normalized,
    preset: normalized.preset || presetCfg.id,
    presetLabel: normalized.presetLabel || presetCfg.label,
    rule1Timeframe: normalized.rule1Timeframe || presetCfg.rule1Label,
    rule2Timeframe: normalized.rule2Timeframe || presetCfg.rule2Label,
    universe: includeMcx ? normalized.universe || presetCfg.universeLabel : presetCfg.universeLabel,
    marketOpen: false,
    marketClosed: true,
    cachedSnapshot: true,
    hasSavedSnapshot: true,
    newEntries: [],
    newEntriesCount: 0,
    finalMatches,
    rule2Matches,
    rule1Matches,
    notificationBatch,
    monitoredTrades,
    radarFirstTouchAlerts,
    summary: {
      ...(normalized.summary || {}),
      mcxCount: includeMcx ? normalized.summary?.mcxCount ?? 0 : 0,
      finalMcxCount: includeMcx ? normalized.summary?.finalMcxCount ?? 0 : 0,
      finalCount: finalMatches.length,
      rule2Count: rule2Matches.length,
      rule1Count: rule1Matches.length,
      touchedTodayCount: finalMatches.filter((x) => x.touchedToday).length,
      touchingNowCount: finalMatches.filter((x) => x.touchingNow).length,
      liveNotificationCount: notificationBatch.length,
    },
  };
}

export function run4h1hSupertrendScanner(options = {}) {
  return runNifty50SupertrendScanner({
    ...options,
    preset: '4h_1h',
  });
}

export function run1d4hSupertrendScanner(options = {}) {
  return runNifty50SupertrendScanner({
    ...options,
    preset: '1d_4h',
  });
}

export function startScannerAutoScheduler({
  preset = '1h_15m',
  getAccessToken = () => '',
  startupDelayMs = 25_000,
  intervalMs = 180_000,
  includeMcx = Boolean(config.features?.scannerIncludeMcx),
  isMarketOpenFn = isNseMarketOpen,
} = {}) {
  const presetCfg = resolveScannerPreset(preset);
  let enabled = true;

  const executeTick = async () => {
    const nseOpen = Boolean(isMarketOpenFn());
    const mcxOpen = includeMcx ? getMcxMarketHoursStatus('NON_AGRI').isOpen : false;
    if (!nseOpen && !mcxOpen) return null;
    try {
      return await runNifty50SupertrendScanner({
        preset: presetCfg.id,
        force: true,
        accessToken: typeof getAccessToken === 'function' ? getAccessToken() : '',
        includeMcx,
        isMarketOpenFn,
      });
    } catch {
      return null;
    }
  };

  const tick = createNonDropTick(executeTick, { isEnabledFn: () => enabled });

  const bootTimer = startupDelayMs > 0 ? setTimeout(() => void tick(), startupDelayMs) : null;
  bootTimer?.unref?.();
  const loopTimer = intervalMs > 0 ? setInterval(() => void tick(), intervalMs) : null;
  loopTimer?.unref?.();

  return {
    tick,
    stop() {
      enabled = false;
      if (bootTimer) clearTimeout(bootTimer);
      if (loopTimer) clearInterval(loopTimer);
    },
  };
}

export function startScanner2AutoScheduler(options = {}) {
  return startScannerAutoScheduler({
    preset: '4h_1h',
    startupDelayMs: 65_000,
    intervalMs: 300_000,
    ...options,
  });
}

export function startScanner3AutoScheduler(options = {}) {
  return startScannerAutoScheduler({
    preset: '1d_4h',
    startupDelayMs: 42_000,
    intervalMs: 300_000,
    ...options,
  });
}
