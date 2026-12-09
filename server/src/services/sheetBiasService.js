import path from 'node:path';
import { config } from '../config/env.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import { NIFTY_50_UNIVERSE } from '../config/niftyUniverse.js';
import { calculateExcelNiftyBias } from './excelBiasCalculator.js';
import { fetchHistoricalCandles, fetchLtp, fetchOhlc } from './growwClient.js';
import { isNseMarketOpen, upsertDailyHistory } from './historyService.js';
import {
  fetchGrowwPublicBatchOhlc,
  fetchIndiaVix,
  fetchNiftyFutureVolumeCandles,
  fetchNiftyIndicatorCandles,
  fetchPublicBatchOhlc,
  fetchTradingViewTickers,
} from './publicMarketFeed.js';
import {
  evaluateNifty10Indicators,
} from './technicalIndicators.js';

const LIVE_BIAS_CACHE_TTL_MS = 10_000;
export const DEFAULT_LIVE_BIAS_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'live-bias-snapshot.json'
);
export const DEFAULT_MANUAL_BIAS_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'manual-bias.json'
);
let lastComputedMemory = { key: '', timestamp: 0, payload: null };
let manualBiasRevision = 0;

export function normalizeBiasPct(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'string') {
    const cleaned = value.replace(/%/g, '').trim();
    const num = Number(cleaned);
    return Number.isFinite(num) ? Number(num.toFixed(2)) : 0;
  }
  const num = Number(value);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : 0;
}

export function clampManualValue(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  if (num > 25) return 25;
  return Number(num.toFixed(2));
}

export async function loadSavedSheetData(dataFile = config.sheet.dataFile) {
  return mongoStore.readJsonWithFallback(dataFile, docKeyFromFile(dataFile));
}

export async function saveSheetData(snapshot, dataFile = config.sheet.dataFile) {
  await mongoStore.writeJsonAndSync(dataFile, snapshot, docKeyFromFile(dataFile));
  return snapshot;
}

export async function loadManualBias(manualFile = DEFAULT_MANUAL_BIAS_FILE) {
  const saved = await loadSavedSheetData(manualFile);
  return {
    sellPct: clampManualValue(saved?.sellPct ?? 0),
    buyPct: clampManualValue(saved?.buyPct ?? 0),
    updatedAt: saved?.updatedAt || null,
  };
}

export async function saveManualBias(
  { manualSell = 0, manualBuy = 0 },
  manualFile = DEFAULT_MANUAL_BIAS_FILE
) {
  manualBiasRevision += 1;
  const next = {
    sellPct: clampManualValue(manualSell),
    buyPct: clampManualValue(manualBuy),
    updatedAt: new Date().toISOString(),
  };
  await saveSheetData(next, manualFile);
  lastComputedMemory = { key: '', timestamp: 0, payload: null };
  return next;
}

export function composeWeightedNiftyBias({ excelRawBias, indicatorsResult }) {
  const rawSellPct = Number(excelRawBias?.sellPct ?? 0);
  const rawBuyPct = Number(excelRawBias?.buyPct ?? 0);

  // 50% weightage for Excel 50-stock formula (raw % / 2)
  const excelWeightedSell = Number((rawSellPct / 2).toFixed(2));
  const excelWeightedBuy = Number((rawBuyPct / 2).toFixed(2));

  // 50% weightage for 10 live NIFTY indicators (5% each)
  const indSell = Number(indicatorsResult?.sellPct ?? 0);
  const indBuy = Number(indicatorsResult?.buyPct ?? 0);

  const finalSellPct = Number(Math.min(100, excelWeightedSell + indSell).toFixed(2));
  const finalBuyPct = Number(Math.min(100, excelWeightedBuy + indBuy).toFixed(2));
  const diff = Number((finalBuyPct - finalSellPct).toFixed(2));
  const dominant = Math.abs(diff) < 0.01 ? 'BALANCED' : finalBuyPct > finalSellPct ? 'BUY' : 'SELL';

  return {
    niftyBias: {
      sellPct: finalSellPct,
      buyPct: finalBuyPct,
      dominant,
      leadPct: Number(Math.abs(diff).toFixed(2)),
    },
    weights: {
      excel: {
        rawSellPct,
        rawBuyPct,
        sellPct: excelWeightedSell,
        buyPct: excelWeightedBuy,
        maxWeight: 50,
      },
      indicators: {
        ...(indicatorsResult || {
          timeframe: '15m',
          candleCount: 0,
          livePrice: 0,
          buyCount: 0,
          sellCount: 0,
          neutralCount: 10,
          buyPct: 0,
          sellPct: 0,
          maxWeight: 50,
          items: [],
        }),
        maxWeight: 50,
      },
    },
  };
}

export async function syncSheetData({
  webUrl = config.sheet.webUrl,
  deploymentId = config.sheet.deploymentId,
  dataFile = config.sheet.dataFile,
  fetchImpl = fetch,
} = {}) {
  if (!webUrl) {
    throw new Error('SHEET_WEB_URL is not configured in server/.env');
  }

  const url = new URL(webUrl);
  url.searchParams.set('tab', 'all');
  url.searchParams.set('_', String(Date.now()));

  const res = await fetchImpl(url.toString(), {
    redirect: 'follow',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Cache-Control': 'no-cache',
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    throw new Error(`Apps Script responded with HTTP ${res.status}`);
  }

  const json = await res.json();
  if (json?.status !== 'success' || !json?.data) {
    throw new Error('Unexpected response payload from Google Apps Script');
  }

  const snapshot = {
    deploymentId: deploymentId || null,
    webUrl,
    syncedAt: new Date().toISOString(),
    data: json.data,
  };

  await saveSheetData(snapshot, dataFile);
  return snapshot;
}

function buildBiasPair(rawPair) {
  const sellPct = normalizeBiasPct(rawPair?.sellPct);
  const buyPct = normalizeBiasPct(rawPair?.buyPct);
  const diff = Number((buyPct - sellPct).toFixed(2));
  const dominant =
    Math.abs(diff) < 0.01 ? 'BALANCED' : buyPct > sellPct ? 'BUY' : 'SELL';

  return {
    sellPct,
    buyPct,
    dominant,
    leadPct: Number(Math.abs(diff).toFixed(2)),
  };
}

export function computeNiftyBias(summary = {}, totalStocks = 50) {
  const entries = summary?.entries;
  const countBase = totalStocks > 0 ? totalStocks : 50;

  if (
    entries &&
    (entries.sellTarget !== undefined ||
      entries.sellStoploss !== undefined ||
      entries.buyTarget !== undefined ||
      entries.buyStoploss !== undefined)
  ) {
    const sellCount = Number(entries.sellTarget ?? 0) + Number(entries.sellStoploss ?? 0);
    const buyCount = Number(entries.buyTarget ?? 0) + Number(entries.buyStoploss ?? 0);
    const sellPct = Number(((sellCount / countBase) * 100).toFixed(2));
    const buyPct = Number(((buyCount / countBase) * 100).toFixed(2));
    return buildBiasPair({ sellPct, buyPct });
  }

  return buildBiasPair(summary?.biasByStocks);
}

export function extractBuySellBias(snapshot, source = 'saved') {
  const summary = snapshot?.data?.summary || {};
  const data = snapshot?.data || {};
  const totalStocks = Array.isArray(data.stocks) && data.stocks.length > 0 ? data.stocks.length : 50;

  return {
    source,
    engine: 'local_excel_formula',
    hasSavedData: Boolean(snapshot),
    syncedAt: snapshot?.syncedAt || null,
    deploymentId: snapshot?.deploymentId || config.sheet.deploymentId || null,
    savedFile: 'server/data/live-bias-snapshot.json',
    savedCounts: {
      stocks: Array.isArray(data.stocks) ? data.stocks.length : 0,
      marketCap: Array.isArray(data.marketCap) ? data.marketCap.length : 0,
      dashboardStocks: Array.isArray(data.dashboardStocks) ? data.dashboardStocks.length : 0,
      history: Array.isArray(data.history) ? data.history.length : 0,
    },
    niftyBias: computeNiftyBias(summary, totalStocks),
  };
}

async function fetchUniverseViaGrowwApi(accessToken, symbols, fetchImpl, savedSheetFallback) {
  const exchangeSymbols = symbols.map((s) => `NSE_${s}`);
  const [ohlcRes, ltpRes] = await Promise.all([
    fetchOhlc(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
    fetchLtp(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
  ]);

  const ohlcMap = ohlcRes?.payload || {};
  const ltpMap = ltpRes?.payload || {};

  const savedPcMap = new Map();
  for (const row of savedSheetFallback?.data?.stocks || []) {
    const sym = String(row['Trading Symbol'] || '').replace(/^NSE:/, '').trim().toUpperCase();
    if (sym && Number(row['Prev Close']) > 0) {
      savedPcMap.set(sym, Number(row['Prev Close']));
    }
  }

  const stocks = [];
  for (const sym of symbols) {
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
      stocks.push({
        symbol: sym,
        ltp,
        open: Number(bar.open ?? ltp),
        high: Number(bar.high ?? ltp),
        low: Number(bar.low ?? ltp),
        prevClose,
      });
    }
  }

  if (stocks.length === 0) {
    throw new Error('MONEY API returned empty OHLC/LTP payload for Nifty 50 symbols');
  }
  return stocks;
}

/**
 * Fetches exact NSE official Open/High/Low/PrevClose/LTP for NIFTY 50 stocks
 * via TradingView India scanner first, filling any gaps with Groww public CASH
 * live quotes and falling back to Yahoo Finance only if needed.
 * Avoids Yahoo 1m first-bar opening drift that can flip Open vs PrevClose signals.
 */
async function fetchPublicUniverseAccurateOhlc(symbols = [], fetchImpl = fetch) {
  const bySymbol = new Map();

  try {
    const tvSpecs = symbols.map((sym) => ({
      symbol: sym,
      ticker: `NSE:${sym.replace(/-/g, '_')}`,
    }));
    const tvRows = await fetchTradingViewTickers(tvSpecs, fetchImpl);
    for (const row of tvRows) {
      if (row?.symbol && Number(row.ltp) > 0 && Number(row.open) > 0 && Number(row.prevClose) > 0) {
        bySymbol.set(row.symbol, row);
      }
    }
  } catch {
    // Fall through to Groww public CASH for missing symbols
  }

  const afterTvMissing = symbols.filter((s) => !bySymbol.has(s));
  if (afterTvMissing.length > 0) {
    try {
      const growwRows = await fetchGrowwPublicBatchOhlc(afterTvMissing, fetchImpl, 10);
      for (const row of growwRows) {
        if (row?.symbol && Number(row.ltp) > 0 && Number(row.open) > 0 && Number(row.prevClose) > 0) {
          bySymbol.set(row.symbol, row);
        }
      }
    } catch {
      // Fall through to Yahoo fallback for remaining symbols
    }
  }

  const stillMissing = symbols.filter((s) => !bySymbol.has(s));
  if (stillMissing.length > 0) {
    const yahooRows = await fetchPublicBatchOhlc(stillMissing, fetchImpl, 15);
    for (const row of yahooRows) {
      if (row?.symbol && Number(row.ltp) > 0 && Number(row.prevClose) > 0) {
        bySymbol.set(row.symbol, row);
      }
    }
  }

  return symbols.map((sym) => bySymbol.get(sym)).filter(Boolean);
}

async function fetchNiftyCandlesWithGrowwFallback({
  accessToken,
  indicatorInterval = 5,
  fetchImpl,
}) {
  const intv = Number(indicatorInterval) === 15 ? 15 : 5;
  if (accessToken) {
    try {
      const now = new Date();
      const start30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const fmt = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
          d.getDate()
        ).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(
          d.getMinutes()
        ).padStart(2, '0')}:00`;
      const [intradayRes, hourlyRes, dailyRes, volumeCandles] = await Promise.all([
        fetchHistoricalCandles(
          accessToken,
          {
            exchange: 'NSE',
            segment: 'CASH',
            tradingSymbol: 'NIFTY',
            startTime: fmt(start30d),
            endTime: fmt(now),
            intervalInMinutes: intv,
          },
          fetchImpl
        ),
        fetchHistoricalCandles(
          accessToken,
          {
            exchange: 'NSE',
            segment: 'CASH',
            tradingSymbol: 'NIFTY',
            startTime: fmt(start30d),
            endTime: fmt(now),
            intervalInMinutes: 60,
          },
          fetchImpl
        ).catch(() => null),
        fetchHistoricalCandles(
          accessToken,
          {
            exchange: 'NSE',
            segment: 'CASH',
            tradingSymbol: 'NIFTY',
            startTime: fmt(start30d),
            endTime: fmt(now),
            intervalInMinutes: 1440,
          },
          fetchImpl
        ).catch(() => null),
        fetchNiftyFutureVolumeCandles(intv, fetchImpl).catch(() => []),
      ]);

      const intradayCandles = intradayRes?.payload?.candles || [];
      if (intradayCandles.length >= 30) {
        return {
          source: 'groww_api',
          intradayCandles,
          hourlyCandles: hourlyRes?.payload?.candles || [],
          dailyCandles: dailyRes?.payload?.candles || [],
          volumeCandles: Array.isArray(volumeCandles) ? volumeCandles : [],
          livePrice: Number(intradayCandles[intradayCandles.length - 1][4]),
          timeframeLabel: `${intv}m`,
        };
      }
    } catch {
      // Fall through cleanly to public NSE NIFTY candles
    }
  }

  const publicCandles = await fetchNiftyIndicatorCandles(intv, fetchImpl);
  return {
    source: 'public_nse_live',
    ...publicCandles,
  };
}

/**
 * Computes weighted NIFTY BIAS locally:
 *   50% Excel 50-stock NIFTY Bias (raw / 2)
 * + 50% 10 live NIFTY 50 technical indicators (weighted 7.5% / 5% / 2.5%, net -50..+50)
 */
export async function getBuySellBias({
  refresh = true,
  force = false,
  accessToken = '',
  indicatorInterval = 5,
  dataFile = config.sheet.dataFile,
  liveFile = path.join(path.dirname(dataFile), 'live-bias-snapshot.json'),
  historyFile = path.join(path.dirname(dataFile), 'bias-history.json'),
  symbols = NIFTY_50_UNIVERSE.map((s) => s.symbol),
  fetchImpl = fetch,
  isMarketOpenFn = isNseMarketOpen,
} = {}) {
  const intv = Number(indicatorInterval) === 15 ? 15 : 5;
  const cacheKey = `${accessToken ? 'auth' : 'anon'}:${symbols.length}:${intv}`;
  const allowMemCache = fetchImpl === fetch;
  const marketOpen = Boolean(isMarketOpenFn());

  if (
    allowMemCache &&
    !force &&
    refresh &&
    lastComputedMemory.payload &&
    lastComputedMemory.key === cacheKey &&
    (!marketOpen || Date.now() - lastComputedMemory.timestamp < LIVE_BIAS_CACHE_TTL_MS)
  ) {
    return {
      ...lastComputedMemory.payload,
      ...(marketOpen ? {} : { marketClosed: true }),
    };
  }

  if (!force && (!refresh || !marketOpen)) {
    const savedLive = await loadSavedSheetData(liveFile);
    if (savedLive?.niftyBias && savedLive?.weights) {
      const recomposed = composeWeightedNiftyBias({
        excelRawBias: savedLive.weights.excel
          ? {
              sellPct: savedLive.weights.excel.rawSellPct,
              buyPct: savedLive.weights.excel.rawBuyPct,
            }
          : savedLive.niftyBias,
        indicatorsResult: savedLive.weights.indicators,
      });
      return {
        ...savedLive,
        ...recomposed,
        engine: 'weighted_50_50',
        source: !refresh ? 'saved_cache' : 'market_closed_cache',
        marketClosed: !marketOpen,
      };
    }
  }

  const savedBackup = await loadSavedSheetData(dataFile);
  let liveStocks = [];
  let source = 'public_nse_live';
  let growwNotice = null;

  if (accessToken) {
    try {
      liveStocks = await fetchUniverseViaGrowwApi(accessToken, symbols, fetchImpl, savedBackup);
      source = 'groww_api';
    } catch (err) {
      growwNotice = `MONEY API returned "${err.message}" (Free API plan excludes Live Data). Fetched live NSE stocks & NIFTY candles and computed all weights locally.`;
    }
  } else {
    growwNotice = `Computed 50% Excel Bias (${symbols.length} NSE stocks) + 50% 10 NIFTY Indicators locally via real-time NSE feed. Connect a paid MONEY plan to pull market data from MONEY.`;
  }

  const [stocksSettled, candlesSettled, vixSettled] = await Promise.allSettled([
    liveStocks.length > 0
      ? Promise.resolve(liveStocks)
      : fetchPublicUniverseAccurateOhlc(symbols, fetchImpl),
    fetchNiftyCandlesWithGrowwFallback({ accessToken, indicatorInterval: intv, fetchImpl }),
    fetchIndiaVix(fetchImpl),
  ]);

  if (stocksSettled.status === 'fulfilled' && stocksSettled.value.length > 0) {
    liveStocks = stocksSettled.value;
  } else if (savedBackup?.data?.stocks?.length) {
    liveStocks = savedBackup.data.stocks.map((r) => ({
      symbol: String(r['Trading Symbol'] || '').replace(/^NSE:/, ''),
      ltp: r.LTP,
      open: r.Open,
      high: r.High,
      low: r.Low,
      prevClose: r['Prev Close'],
    }));
    source = 'saved_backup';
  } else {
    throw stocksSettled.reason || new Error('Unable to fetch stock OHLC data');
  }

  const excelComputed = calculateExcelNiftyBias(liveStocks);

  const vixData = vixSettled.status === 'fulfilled' ? vixSettled.value : null;

  let indicatorsResult;
  if (candlesSettled.status === 'fulfilled') {
    const cData = candlesSettled.value;
    indicatorsResult = {
      ...evaluateNifty10Indicators({
        intradayCandles: cData.intradayCandles,
        volumeCandles: cData.volumeCandles || [],
        hourlyCandles: cData.hourlyCandles || [],
        dailyCandles: cData.dailyCandles,
        livePrice: cData.livePrice,
        vix: vixData,
        timeframeLabel: cData.timeframeLabel,
      }),
      source: cData.source,
    };
  } else {
    const savedLive = await loadSavedSheetData(liveFile);
    indicatorsResult =
      savedLive?.weights?.indicators?.schemaVersion === 2
        ? savedLive.weights.indicators
        : evaluateNifty10Indicators({ vix: vixData, timeframeLabel: `${intv}m` });
  }

  const weighted = composeWeightedNiftyBias({
    excelRawBias: excelComputed.niftyBias,
    indicatorsResult,
  });

  const result = {
    source,
    engine: 'weighted_50_50',
    hasSavedData: true,
    syncedAt: new Date().toISOString(),
    savedFile: 'server/data/live-bias-snapshot.json',
    growwNotice,
    ...weighted,
    breakdown: excelComputed.breakdown,
    stocks: excelComputed.stocks,
  };

  await saveSheetData(result, liveFile);
  await upsertDailyHistory(result, { historyFile, captureMode: 'auto_live' });
  if (allowMemCache) {
    lastComputedMemory = { key: cacheKey, timestamp: Date.now(), payload: result };
  }
  return result;
}
