import path from 'node:path';
import { config } from '../config/env.js';
import { getNiftyStockSector } from '../config/niftySectorMap.js';
import { NIFTY_50_UNIVERSE } from '../config/niftyUniverse.js';
import { fetchHistoricalCandles, fetchQuote } from './growwClient.js';
import { getIstClock, isNseMarketOpen } from './historyService.js';
import { fetchGrowwCommoditySsrQuote, getMcxMarketHoursStatus } from './mcxCommodityService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import {
  dedupeAndSortCandles,
  fetchPublicMarketChart,
} from './publicMarketFeed.js';
import { calcSupertrendSeries } from './technicalIndicators.js';

export const DEFAULT_SCANNER_FILE = path.join(config.dataDir, 'scanner-nifty50.json');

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

const SCANNER_CACHE_TTL_MS = 10_000;
let lastScannerCache = { key: '', timestamp: 0, payload: null };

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
}) {
  const { symbol, exchange = 'NSE', benchmarkSymbol = null, searchId = null } = item;
  let candles = [];
  let quote = null;
  let feedSource = exchange === 'MCX' ? 'mcx_inr_parity' : 'public_nse_chart';
  let priceCurrency = 'INR';
  let mcxInrLtp = item.mcxInrLtp ?? null;
  let mcxDayChangePct = item.mcxDayChangePct ?? null;
  let inrScaleFactor = item.inrScaleFactor ?? 1;

  if (exchange === 'MCX') {
    if (accessToken) {
      try {
        const now = new Date();
        const lookbackDays = Number(intervalInMinutes) >= 60 ? 45 : 12;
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
          // Last-resort INR FX conversion if Groww SSR is unreachable (never output USD)
          try {
            const fxRes = await fetchPublicMarketChart(
              { tradingSymbol: 'INR=X', exchange: 'NSE', intervalInMinutes: 1440 },
              fetchImpl
            );
            const fxRate = Number(fxRes?.quote?.last_price || fxRes?.candles?.at(-1)?.[4] || 0);
            if (fxRate > 0) {
              scale = fxRate * (MCX_USD_UNIT_MULT[symbol] || 1);
              mcxInrLtp = round2(benchPx * scale);
            }
          } catch {
            scale = 0;
          }
        }
      }

      if (scale > 0 && rawBenchCandles.length > 0) {
        inrScaleFactor = scale;
        candles = scaleCandlesToInr(rawBenchCandles, scale);
        quote = rawBenchQuote
          ? {
              ...rawBenchQuote,
              last_price: mcxInrLtp && !item.inrScaleFactor ? mcxInrLtp : round2(benchPx * scale),
              currency: 'INR',
            }
          : null;
        priceCurrency = 'INR';
        feedSource = 'mcx_inr_parity';
      } else {
        candles = [];
      }
    }

    return { candles, quote, feedSource, priceCurrency, mcxInrLtp, mcxDayChangePct, inrScaleFactor };
  }

  if (accessToken) {
    try {
      const now = new Date();
      const lookbackDays = Number(intervalInMinutes) >= 60 ? 45 : 12;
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
      { tradingSymbol: symbol, exchange: 'NSE', intervalInMinutes },
      fetchImpl
    );
    if (candles.length === 0 && Array.isArray(pub?.candles)) {
      candles = dedupeAndSortCandles(pub.candles);
    }
    if (pub?.quote) {
      quote = pub.quote;
    }
  }

  return { candles, quote, feedSource, priceCurrency, mcxInrLtp, mcxDayChangePct, inrScaleFactor: 1 };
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
}) {
  if (!st15Series?.series?.length || st15Series.value == null) {
    return {
      passed: false,
      touchingNow: false,
      touchedSinceFlip: false,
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

  const touchEvents = [];
  for (let i = flipIdx + 1; i <= lastIdx; i += 1) {
    const row = series[i];
    const st = Number(row?.supertrend);
    if (!Number.isFinite(st) || st <= 0) continue;

    if (isBuy) {
      const exactTouch = row.low <= st;
      const withinBuffer = row.low <= st * (1 + tolFrac);
      if (withinBuffer) {
        const distPct = round2(((row.low - st) / st) * 100);
        touchEvents.push({
          barIndex: i,
          candleTimeSec: row.time,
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
  if (liveTouchNearLine && !lastBarTouched) {
    const liveDist = isBuy
      ? round2(((cmp - activeSt) / activeSt) * 100)
      : round2(((activeSt - cmp) / activeSt) * 100);
    touchEvents.push({
      barIndex: lastIdx,
      candleTimeSec: lastBar.time,
      timeIst: `${formatIstSec(lastBar.time)} (Live)`,
      touchPrice: round2(cmp),
      supertrendAtTouch: activeSt,
      distancePct: liveDist,
      exactTouch: isBuy ? cmp <= activeSt : cmp >= activeSt,
      isLatestBar: true,
      liveQuoteTouch: true,
    });
  }

  const touchedSinceFlip = touchEvents.length > 0;
  const lastTouch = touchEvents.length > 0 ? touchEvents[touchEvents.length - 1] : null;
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
 * Maintains today's live-entering Scanner notification batch ledger (`NEW_ENTRY`,
 * `SIGNAL_FLIP_ENTRY`, and `RETOUCH_LIVE_ENTRY`) across scan ticks without flooding duplicates.
 */
export function updateScannerEntryLedger({
  prevDoc = null,
  finalMatches = [],
  dateKey,
  now = new Date(),
}) {
  const prevLedger =
    prevDoc?.entryLedger?.dateKey === dateKey
      ? prevDoc.entryLedger
      : {
          dateKey,
          seenByKey: {},
          notificationBatch: [],
          liveEntryBatches: [],
        };

  const seenByKey = { ...(prevLedger.seenByKey || {}) };
  const prevBatchList = Array.isArray(prevLedger.notificationBatch) ? prevLedger.notificationBatch : [];
  const prevBatches = Array.isArray(prevLedger.liveEntryBatches) ? prevLedger.liveEntryBatches : [];
  const nextBatchNum = prevBatches.length + 1;
  const nowIso = now.toISOString();
  const nowIst = `${IST_DT_FMT.format(now)} IST`;
  const newEvents = [];

  for (const item of finalMatches) {
    const key = `${item.exchange || 'NSE'}:${item.symbol}`;
    const prev = seenByKey[key];
    let eventType = null;
    if (!prev) {
      eventType = 'LIVE_ENTERED';
    } else if (prev.signal !== item.signal) {
      eventType = 'SIGNAL_FLIP_ENTRY';
    } else if (!prev.touchingNow && item.touchingNow) {
      eventType = 'RETOUCH_LIVE_ENTRY';
    }

    if (eventType) {
      const ev = {
        id: `SCAN-ENT-${dateKey}-${item.exchange || 'NSE'}-${item.symbol}-${item.signal}-B${nextBatchNum}`,
        batchId: `SCAN-BATCH-${dateKey}-${nextBatchNum}`,
        batchNumber: nextBatchNum,
        eventType,
        symbol: item.symbol,
        label: item.label || item.symbol,
        exchange: item.exchange || 'NSE',
        assetClass: item.assetClass || (item.exchange === 'MCX' ? 'MCX_COMMODITY' : 'NIFTY_50'),
        sector: item.sector || (item.exchange === 'MCX' ? 'MCX Commodities' : 'NIFTY 50'),
        signal: item.signal,
        ltp: item.ltp,
        benchmarkSymbol: item.benchmarkSymbol || null,
        benchmarkLtp: item.benchmarkLtp ?? null,
        priceCurrency: item.priceCurrency || 'INR',
        dayChangePct: item.dayChangePct ?? null,
        supertrend1h: item.supertrend1h,
        supertrend15m: item.supertrend15m,
        touchingNow: Boolean(item.touchingNow),
        touchedSinceFlip: Boolean(item.touchedSinceFlip),
        priorTouchCount: item.priorTouchCount ?? 0,
        touchCount: item.touchCount ?? 0,
        liveDistancePct: item.liveDistancePct ?? null,
        supportOrResistanceLabel: item.supportOrResistanceLabel || '15m Supertrend',
        enteredAt: nowIso,
        enteredAtIst: nowIst,
      };
      newEvents.push(ev);
    }

    seenByKey[key] = {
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
      batchId: `SCAN-BATCH-${dateKey}-${nextBatchNum}`,
      batchNumber: nextBatchNum,
      enteredAt: nowIso,
      enteredAtIst: nowIst,
      count: newEvents.length,
      buyCount: newEvents.filter((x) => x.signal === 'BUY').length,
      sellCount: newEvents.filter((x) => x.signal === 'SELL').length,
      niftyCount: newEvents.filter((x) => x.exchange !== 'MCX').length,
      mcxCount: newEvents.filter((x) => x.exchange === 'MCX').length,
      symbols: newEvents.map((x) => x.symbol),
      items: newEvents,
    };
    liveEntryBatches = [batchSummary, ...prevBatches].slice(0, 30);
  }

  return {
    entryLedger: {
      dateKey,
      seenByKey,
      notificationBatch,
      liveEntryBatches,
    },
    newEntries: newEvents,
    notificationBatch,
    liveEntryBatches,
    latestEntryBatch: liveEntryBatches[0] || null,
  };
}

function buildScannerUniverse({ symbols = null, includeMcx = true, mcxSymbols = null }) {
  const eqSymbols =
    Array.isArray(symbols) && symbols.length > 0
      ? symbols.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
      : NIFTY_50_UNIVERSE.map((x) => x.symbol);

  const equityItems = eqSymbols.map((sym) => ({
    symbol: sym,
    label: sym,
    sector: getNiftyStockSector(sym),
    exchange: 'NSE',
    assetClass: 'NIFTY_50',
    searchId: null,
    benchmarkSymbol: null,
  }));

  let mcxItems = [];
  if (Array.isArray(mcxSymbols) && mcxSymbols.length > 0) {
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
 * Runs the 3-rule NIFTY 50 & MCX Commodities Supertrend Live Scanner:
 *   Rule 1: Scan all NIFTY 50 stocks & MCX commodities on 1H candles (Supertrend BUY/SELL).
 *   Rule 2: Re-scan Rule 1 results on 15m candles; keep only matching direction (1H == 15m).
 *   Rule 3: Filter Rule 2 items that touched 15m Supertrend Support (BUY) or Resistance (SELL)
 *           after entering the active 15m trend (within ±tolerancePct).
 */
export async function runNifty50SupertrendScanner({
  period = 10,
  multiplier = 3,
  tolerancePct = 0.1,
  force = false,
  accessToken = '',
  fetchImpl = fetch,
  symbols = null,
  mcxSymbols = null,
  includeMcx = true,
  scannerFile = DEFAULT_SCANNER_FILE,
  isMarketOpenFn = isNseMarketOpen,
  isMcxOpenFn = () => getMcxMarketHoursStatus('NON_AGRI').isOpen,
  concurrency = 12,
} = {}) {
  const safePeriod = Math.max(2, Math.min(50, Math.round(Number(period) || 10)));
  const safeMultiplier = Math.max(0.5, Math.min(10, Number(Number(multiplier) || 3).toFixed(2)));
  const safeTolerancePct = Math.max(0, Math.min(2, Number(Number(tolerancePct ?? 0.1).toFixed(2))));

  const universeItems = buildScannerUniverse({ symbols, includeMcx, mcxSymbols });
  const hasMcx = universeItems.some((x) => x.exchange === 'MCX');
  const niftyUniverseCount = universeItems.filter((x) => x.exchange !== 'MCX').length;
  const mcxUniverseCount = universeItems.filter((x) => x.exchange === 'MCX').length;

  const isDefaultRuntime =
    fetchImpl === fetch &&
    !symbols &&
    !mcxSymbols &&
    includeMcx === true &&
    scannerFile === DEFAULT_SCANNER_FILE;
  const nseMarketOpen = Boolean(isMarketOpenFn());
  const mcxMarketOpen = hasMcx ? Boolean(isMcxOpenFn()) : false;
  const marketOpen = nseMarketOpen || mcxMarketOpen;
  const cacheKey = `${safePeriod}:${safeMultiplier}:${safeTolerancePct}:${niftyUniverseCount}:${mcxUniverseCount}`;

  if (
    isDefaultRuntime &&
    !force &&
    lastScannerCache.payload &&
    lastScannerCache.key === cacheKey &&
    (!marketOpen || Date.now() - lastScannerCache.timestamp < SCANNER_CACHE_TTL_MS)
  ) {
    return {
      ...lastScannerCache.payload,
      cached: true,
      newEntriesCount: 0,
      newEntries: [],
    };
  }

  let prevDoc = null;
  try {
    prevDoc = await mongoStore.readJsonWithFallback(scannerFile, docKeyFromFile(scannerFile));
  } catch {
    prevDoc = null;
  }

  if (
    !force &&
    !marketOpen &&
    (!symbols || scannerFile !== DEFAULT_SCANNER_FILE) &&
    prevDoc?.params?.period === safePeriod &&
    prevDoc?.params?.multiplier === safeMultiplier &&
    prevDoc?.params?.tolerancePct === safeTolerancePct &&
    Array.isArray(prevDoc?.rule1Matches) &&
    (!symbols || prevDoc?.summary?.universeCount === universeItems.length)
  ) {
    return {
      ...prevDoc,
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
  const clock = getIstClock(now);

  // Stage 1: Scan all NIFTY 50 stocks & MCX commodities on 1H candles
  const stage1Results = await mapWithConcurrency(universeItems, concurrency, async (item) => {
    const { candles, quote, feedSource, mcxInrLtp, mcxDayChangePct, inrScaleFactor } =
      await fetchInstrumentCandles({
        item,
        intervalInMinutes: 60,
        accessToken,
        fetchImpl,
        includeMcxQuote: true,
      });
    const st1h = calcSupertrendSeries(candles, safePeriod, safeMultiplier);
    if (!st1h || st1h.value == null || (st1h.trend !== 1 && st1h.trend !== -1)) {
      return { symbol: item.symbol, exchange: item.exchange, eligible1h: false, error: 'Insufficient 1H candles' };
    }

    const lastBar1h = candles[candles.length - 1];
    const evalPrice1h = round2(quote?.last_price || lastBar1h?.[4] || 0);
    const ltp = item.exchange === 'MCX' && mcxInrLtp ? mcxInrLtp : evalPrice1h;
    const dayChangePct =
      item.exchange === 'MCX' && mcxDayChangePct != null
        ? mcxDayChangePct
        : Number.isFinite(Number(quote?.day_change_perc))
          ? round2(quote.day_change_perc)
          : null;

    return {
      symbol: item.symbol,
      label: item.label,
      exchange: item.exchange,
      assetClass: item.assetClass,
      sector: item.sector,
      benchmarkSymbol: item.benchmarkSymbol || null,
      mcxInrLtp: mcxInrLtp ?? null,
      mcxDayChangePct: mcxDayChangePct ?? null,
      inrScaleFactor,
      priceCurrency: 'INR',
      searchId: item.searchId || null,
      eligible1h: true,
      feedSource,
      ltp,
      evalLivePrice: evalPrice1h,
      dayChangePct,
      trend1h: st1h.trend,
      signal1h: st1h.trend === 1 ? 'BUY' : 'SELL',
      supertrend1h: round2(st1h.value),
      flipTime1hSec: st1h.flipTimeSec,
      flipTime1hIst: formatIstSec(st1h.flipTimeSec),
      barsInTrend1h: st1h.barsInTrend,
      close1h: round2(lastBar1h?.[4] || evalPrice1h),
    };
  });

  const failedSymbols = [];
  const rule1Matches = [];
  for (let i = 0; i < stage1Results.length; i += 1) {
    const res = stage1Results[i];
    const meta = universeItems[i];
    if (res.status === 'fulfilled' && res.value?.eligible1h) {
      rule1Matches.push(res.value);
    } else if (res.status === 'fulfilled' && !res.value?.eligible1h) {
      failedSymbols.push({
        symbol: meta.symbol,
        exchange: meta.exchange,
        reason: res.value?.error || 'Insufficient 1H data',
      });
    } else {
      failedSymbols.push({
        symbol: meta.symbol,
        exchange: meta.exchange,
        reason: res.reason?.message || '1H fetch error',
      });
    }
  }

  // Stage 2: Re-scan ONLY Rule 1 items on 15m candles and keep matching BUY/SELL direction
  const stage2Results = await mapWithConcurrency(rule1Matches, concurrency, async (item1h) => {
    const { candles: candles15m, quote: quote15m } =
      await fetchInstrumentCandles({
        item: item1h,
        intervalInMinutes: 15,
        accessToken,
        fetchImpl,
        includeMcxQuote: false,
      });
    const st15 = calcSupertrendSeries(candles15m, safePeriod, safeMultiplier);
    if (!st15 || st15.value == null || (st15.trend !== 1 && st15.trend !== -1)) {
      return { ...item1h, rule2Passed: false, rule3Passed: false };
    }

    const lastBar15m = candles15m[candles15m.length - 1];
    const evalPrice15m = round2(quote15m?.last_price || lastBar15m?.[4] || item1h.evalLivePrice || 0);
    const ltp =
      item1h.exchange === 'MCX' && item1h.mcxInrLtp
        ? item1h.mcxInrLtp
        : round2(quote15m?.last_price || item1h.ltp || lastBar15m?.[4] || 0);
    const dayChangePct =
      item1h.exchange === 'MCX' && item1h.dayChangePct != null
        ? item1h.dayChangePct
        : quote15m?.day_change_perc != null
          ? round2(quote15m.day_change_perc)
          : item1h.dayChangePct;
    const aligned = st15.trend === item1h.trend1h;

    if (!aligned) {
      return {
        ...item1h,
        ltp,
        dayChangePct,
        trend15m: st15.trend,
        signal15m: st15.trend === 1 ? 'BUY' : 'SELL',
        supertrend15m: round2(st15.value),
        flipTime15mSec: st15.flipTimeSec,
        flipTime15mIst: formatIstSec(st15.flipTimeSec),
        barsInTrend15m: st15.barsInTrend,
        rule2Passed: false,
        rule3Passed: false,
      };
    }

    // Stage 3: Check 15m Supertrend Support/Resistance touch after entering BUY/SELL
    const touch = evaluateSupertrendTouchRule3({
      st15Series: st15,
      livePrice: evalPrice15m,
      tolerancePct: safeTolerancePct,
    });

    return {
      ...item1h,
      ltp,
      dayChangePct,
      signal: item1h.signal1h,
      trend15m: st15.trend,
      signal15m: st15.trend === 1 ? 'BUY' : 'SELL',
      supertrend15m: round2(st15.value),
      supportOrResistanceType: st15.trend === 1 ? 'MAX_SUPPORT' : 'MAX_RESISTANCE',
      supportOrResistanceLabel:
        st15.trend === 1 ? '15m Supertrend Support' : '15m Supertrend Resistance',
      flipTime15mSec: st15.flipTimeSec,
      flipTime15mIst: formatIstSec(st15.flipTimeSec),
      barsInTrend15m: st15.barsInTrend,
      close15m: round2(lastBar15m?.[4] || evalPrice15m),
      rule2Passed: true,
      rule3Passed: touch.passed,
      touchingNow: touch.touchingNow,
      touchedSinceFlip: touch.touchedSinceFlip,
      exactTouch: touch.exactTouch,
      touchCount: touch.touchCount,
      priorTouchCount: touch.priorTouchCount,
      priorTouches: touch.priorTouches,
      lastTouch: touch.lastTouch,
      liveDistancePct: touch.liveDistancePct,
      flipStartLevel15m: touch.flipStartLevel,
    };
  });

  const enrichedRule1 = [];
  const rule2Matches = [];
  const finalMatches = [];

  for (let i = 0; i < stage2Results.length; i += 1) {
    const res = stage2Results[i];
    const row =
      res.status === 'fulfilled'
        ? res.value
        : { ...rule1Matches[i], rule2Passed: false, rule3Passed: false };
    enrichedRule1.push(row);
    if (row.rule2Passed) {
      rule2Matches.push(row);
      if (row.rule3Passed) {
        finalMatches.push(row);
      }
    }
  }

  finalMatches.sort((a, b) => {
    if (a.touchingNow !== b.touchingNow) return a.touchingNow ? -1 : 1;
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
    dateKey: clock.dateKey,
    now,
  });

  const payload = {
    universe: hasMcx ? 'NIFTY 50 + MCX' : 'NIFTY 50',
    exchange: hasMcx ? 'NSE+MCX' : 'NSE',
    nseMarketOpen,
    mcxMarketOpen,
    marketOpen,
    marketClosed: !marketOpen,
    scannedAt: now.toISOString(),
    scannedAtIst: `${IST_DT_FMT.format(now)} IST`,
    dateKey: clock.dateKey,
    scanDurationMs: Date.now() - startedAtMs,
    params: {
      period: safePeriod,
      multiplier: safeMultiplier,
      tolerancePct: safeTolerancePct,
      includeMcx: hasMcx,
    },
    summary: {
      universeCount: universeItems.length,
      niftyCount: niftyUniverseCount,
      mcxCount: mcxUniverseCount,
      evaluated1hCount: rule1Matches.length,
      failedCount: failedSymbols.length,
      rule1Count: rule1Matches.length,
      rule1BuyCount: rule1Matches.filter((x) => x.signal1h === 'BUY').length,
      rule1SellCount: rule1Matches.filter((x) => x.signal1h === 'SELL').length,
      rule2Count: rule2Matches.length,
      rule2BuyCount: rule2Matches.filter((x) => x.signal15m === 'BUY').length,
      rule2SellCount: rule2Matches.filter((x) => x.signal15m === 'SELL').length,
      finalCount: finalMatches.length,
      finalNiftyCount: finalMatches.filter((x) => x.exchange !== 'MCX').length,
      finalMcxCount: finalMatches.filter((x) => x.exchange === 'MCX').length,
      finalBuyCount: finalMatches.filter((x) => x.signal === 'BUY').length,
      finalSellCount: finalMatches.filter((x) => x.signal === 'SELL').length,
      touchingNowCount: finalMatches.filter((x) => x.touchingNow).length,
      exactTouchCount: finalMatches.filter((x) => x.exactTouch).length,
      liveNotificationCount: ledgerUpdate.notificationBatch.length,
      newEntriesCount: ledgerUpdate.newEntries.length,
      liveBatchCount: ledgerUpdate.liveEntryBatches.length,
    },
    finalMatches,
    rule2Matches,
    rule1Matches: enrichedRule1,
    failedSymbols,
    newEntries: ledgerUpdate.newEntries,
    notificationBatch: ledgerUpdate.notificationBatch,
    liveEntryBatches: ledgerUpdate.liveEntryBatches,
    latestEntryBatch: ledgerUpdate.latestEntryBatch,
    entryLedger: ledgerUpdate.entryLedger,
  };

  if (isDefaultRuntime) {
    lastScannerCache = {
      key: cacheKey,
      timestamp: Date.now(),
      payload,
    };
  }

  try {
    await mongoStore.writeJsonAndSync(scannerFile, payload, docKeyFromFile(scannerFile));
  } catch {
    // Non-fatal persistence cache write failure
  }

  return payload;
}
