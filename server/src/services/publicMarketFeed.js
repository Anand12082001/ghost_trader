import { createBoundedCache } from './boundedCache.js';

const YAHOO_SYMBOL_ALIASES = {
  NIFTY: '^NSEI',
  NIFTY50: '^NSEI',
  'NIFTY 50': '^NSEI',
  BANKNIFTY: '^NSEBANK',
  'NIFTY BANK': '^NSEBANK',
  SENSEX: '^BSESN',
  FINNIFTY: 'NIFTY_FIN_SERVICE.NS',
};

const INTERVAL_MAP = {
  1: { interval: '1m', range: '1d' },
  5: { interval: '5m', range: '5d' },
  15: { interval: '15m', range: '1mo' },
  60: { interval: '60m', range: '3mo' },
  240: { interval: '4h', range: '3mo' },
  1440: { interval: '1d', range: '1y' },
  10080: { interval: '1wk', range: '2y' },
};

const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

// Bounded LRU+TTL resilience cache used ONLY when upstream public endpoints transiently fail
// Keeps Vercel Fluid Compute heap lean even across 218+ F&O multi-timeframe scans
const lastGoodCache = createBoundedCache({ maxEntries: 120, ttlMs: 15 * 60_000 });

export function toYahooSymbol(tradingSymbol, exchange = 'NSE') {
  const clean = String(tradingSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/-EQ$/, '');
  if (!clean) return 'RELIANCE.NS';
  if (YAHOO_SYMBOL_ALIASES[clean]) return YAHOO_SYMBOL_ALIASES[clean];
  if (clean.startsWith('^') || clean.includes('=') || clean.endsWith('.NS') || clean.endsWith('.BO')) {
    return clean;
  }
  const suffix = String(exchange).toUpperCase() === 'BSE' ? '.BO' : '.NS';
  return `${clean}${suffix}`;
}

export function dedupeAndSortCandles(rawCandles) {
  const byTime = new Map();
  for (const row of rawCandles || []) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const t = Number(row[0]);
    const o = Number(row[1]);
    const h = Number(row[2]);
    const l = Number(row[3]);
    const c = Number(row[4]);
    const v = Number(row[5] ?? 0);
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(c)) continue;

    const existing = byTime.get(t);
    if (!existing) {
      byTime.set(t, [t, o, h, l, c, v]);
    } else {
      byTime.set(t, [
        t,
        existing[1],
        Math.max(existing[2], h),
        Math.min(existing[3], l),
        c,
        Math.max(existing[5], v),
      ]);
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a[0] - b[0]);
}

function extractCandlesFromYahooResult(result) {
  const timestamps = result?.timestamp || [];
  const quoteIndicator = result?.indicators?.quote?.[0] || {};
  const opens = quoteIndicator.open || [];
  const highs = quoteIndicator.high || [];
  const lows = quoteIndicator.low || [];
  const closes = quoteIndicator.close || [];
  const volumes = quoteIndicator.volume || [];

  const raw = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    if (o == null || h == null || l == null || c == null) continue;
    raw.push([
      Number(timestamps[i]),
      Number(Number(o).toFixed(2)),
      Number(Number(h).toFixed(2)),
      Number(Number(l).toFixed(2)),
      Number(Number(c).toFixed(2)),
      Number(volumes[i] ?? 0),
    ]);
  }
  return dedupeAndSortCandles(raw);
}

async function fetchYahooChartRaw(yahooSymbol, interval, range, fetchImpl = fetch, timeoutMs = 8000) {
  let lastError = null;

  for (const host of YAHOO_HOSTS) {
    const url = `${host}/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}&includePrePost=false&_=${Date.now()}`;

    try {
      const res = await fetchImpl(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: 'application/json',
          'Cache-Control': 'no-cache',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        lastError = new Error(`Market feed HTTP ${res.status} from ${host}`);
        continue;
      }

      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) {
        const errDesc = json?.chart?.error?.description || `Symbol ${yahooSymbol} not found`;
        throw new Error(errDesc);
      }
      return result;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error(`Failed to reach market feed for ${yahooSymbol}`);
}

function buildQuoteFromResults({ primaryResult, intradayResult, candles, exchange, cfgInterval = '' }) {
  const meta = intradayResult?.meta || primaryResult?.meta || {};
  const fallbackMeta = primaryResult?.meta || {};
  const intradayCandles = intradayResult ? extractCandlesFromYahooResult(intradayResult) : [];

  const lastPrice = Number(
    meta.regularMarketPrice ??
      fallbackMeta.regularMarketPrice ??
      (candles.length ? candles[candles.length - 1][4] : 0)
  );

  // Prefer previousClose (yesterday's close); on daily bars without a separate intraday fetch,
  // use the prior daily candle's close before falling back to 1Y chartPreviousClose.
  const priorDailyClose =
    !intradayResult && cfgInterval === '1d' && candles.length >= 2
      ? candles[candles.length - 2][4]
      : null;
  const prevClose = Number(
    meta.previousClose ??
      fallbackMeta.previousClose ??
      priorDailyClose ??
      meta.chartPreviousClose ??
      fallbackMeta.chartPreviousClose ??
      lastPrice
  );

  const dayChange = Number((lastPrice - prevClose).toFixed(2));
  const dayChangePerc = prevClose > 0 ? Number(((dayChange / prevClose) * 100).toFixed(2)) : 0;

  const todaySourceCandles = intradayCandles.length > 0 ? intradayCandles : candles;
  const dayOpen = Number(
    (
      meta.regularMarketOpen ??
      todaySourceCandles[0]?.[1] ??
      lastPrice
    ).toFixed(2)
  );
  const dayHigh = Number(
    (
      meta.regularMarketDayHigh ??
      fallbackMeta.regularMarketDayHigh ??
      (todaySourceCandles.length ? Math.max(...todaySourceCandles.map((c) => c[2])) : lastPrice)
    ).toFixed(2)
  );
  const dayLow = Number(
    (
      meta.regularMarketDayLow ??
      fallbackMeta.regularMarketDayLow ??
      (todaySourceCandles.length ? Math.min(...todaySourceCandles.map((c) => c[3])) : lastPrice)
    ).toFixed(2)
  );
  const volume = Number(
    meta.regularMarketVolume ??
      fallbackMeta.regularMarketVolume ??
      (candles.length ? candles[candles.length - 1][5] : 0)
  );

  const regularPeriod = meta.currentTradingPeriod?.regular || fallbackMeta.currentTradingPeriod?.regular;
  const nowSec = Math.floor(Date.now() / 1000);
  const marketOpen = regularPeriod
    ? nowSec >= Number(regularPeriod.start) && nowSec <= Number(regularPeriod.end)
    : false;

  const marketTimeSec = Number(meta.regularMarketTime ?? fallbackMeta.regularMarketTime ?? nowSec);

  return {
    last_price: lastPrice,
    average_price: Number(((dayHigh + dayLow + lastPrice) / 3).toFixed(2)),
    day_change: dayChange,
    day_change_perc: dayChangePerc,
    volume,
    week_52_high:
      meta.fiftyTwoWeekHigh || fallbackMeta.fiftyTwoWeekHigh
        ? Number((meta.fiftyTwoWeekHigh || fallbackMeta.fiftyTwoWeekHigh).toFixed(2))
        : null,
    week_52_low:
      meta.fiftyTwoWeekLow || fallbackMeta.fiftyTwoWeekLow
        ? Number((meta.fiftyTwoWeekLow || fallbackMeta.fiftyTwoWeekLow).toFixed(2))
        : null,
    ohlc_parsed: {
      open: dayOpen,
      high: dayHigh,
      low: dayLow,
      close: Number(prevClose.toFixed(2)),
    },
    depth: { buy: [], sell: [] },
    currency: meta.currency || 'INR',
    exchange_name: meta.fullExchangeName || meta.exchangeName || exchange,
    market_open: marketOpen,
    market_time: marketTimeSec,
  };
}

export async function fetchPublicMarketChart(
  { tradingSymbol = 'RELIANCE', exchange = 'NSE', intervalInMinutes = 15, includeIntraday = true },
  fetchImpl = fetch
) {
  const yahooSymbol = toYahooSymbol(tradingSymbol, exchange);
  const cfg = INTERVAL_MAP[Number(intervalInMinutes)] || INTERVAL_MAP[15];
  const cacheKey = `${yahooSymbol}:${cfg.interval}`;

  try {
    const needSeparateIntraday = Boolean(includeIntraday) && cfg.range !== '1d';
    const [primaryRes, intradayRes] = await Promise.all([
      fetchYahooChartRaw(yahooSymbol, cfg.interval, cfg.range, fetchImpl),
      needSeparateIntraday
        ? fetchYahooChartRaw(yahooSymbol, '1m', '1d', fetchImpl).catch(() => null)
        : Promise.resolve(null),
    ]);

    const candles = extractCandlesFromYahooResult(primaryRes);
    const quote = buildQuoteFromResults({
      primaryResult: primaryRes,
      intradayResult: intradayRes || (cfg.range === '1d' ? primaryRes : null),
      candles,
      exchange,
      cfgInterval: cfg.interval,
    });

    const data = {
      yahooSymbol,
      quote,
      candles,
      staleFallback: false,
      fetchedAt: new Date().toISOString(),
    };
    const cachedCandles = candles.length > 260 ? candles.slice(-260) : candles;
    lastGoodCache.set(cacheKey, {
      ...data,
      candles: cachedCandles,
    });
    return data;
  } catch (err) {
    const cached = lastGoodCache.get(cacheKey, { ignoreTtl: true });
    if (cached) {
      return {
        ...cached,
        staleFallback: true,
        fallbackReason: err.message,
      };
    }
    throw err;
  }
}

export async function fetchPublicTick(
  { tradingSymbol = 'RELIANCE', exchange = 'NSE' },
  fetchImpl = fetch
) {
  const yahooSymbol = toYahooSymbol(tradingSymbol, exchange);
  const intradayRes = await fetchYahooChartRaw(yahooSymbol, '1m', '1d', fetchImpl);
  const candles = extractCandlesFromYahooResult(intradayRes);
  const quote = buildQuoteFromResults({
    primaryResult: intradayRes,
    intradayResult: intradayRes,
    candles,
    exchange,
  });

  return {
    yahooSymbol,
    quote,
    latestCandle: candles.length ? candles[candles.length - 1] : null,
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchPublicIntradayCandles(
  tradingSymbol,
  fetchImpl = fetch,
  exchange = 'NSE',
  timeoutMs = 4000
) {
  const yahooSymbol = toYahooSymbol(tradingSymbol, exchange);
  const intradayRes = await fetchYahooChartRaw(yahooSymbol, '1m', '1d', fetchImpl, timeoutMs);
  return extractCandlesFromYahooResult(intradayRes);
}

export function parseWatchlistSpec(rawSpec) {
  const raw = String(rawSpec || '').trim().toUpperCase();
  if (!raw) return null;
  if (raw.includes(':')) {
    const [exchPart, symPart] = raw.split(':');
    const exchange = exchPart === 'BSE' ? 'BSE' : 'NSE';
    const tradingSymbol = symPart.trim();
    if (!tradingSymbol) return null;
    return {
      symbol: exchange === 'BSE' && tradingSymbol !== 'SENSEX' ? `BSE:${tradingSymbol}` : tradingSymbol,
      tradingSymbol,
      exchange,
    };
  }
  const exchange = raw === 'SENSEX' ? 'BSE' : 'NSE';
  return {
    symbol: raw,
    tradingSymbol: raw,
    exchange,
  };
}

export async function fetchPublicWatchlist(
  symbols = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'NIFTY'],
  fetchImpl = fetch
) {
  const specs = (Array.isArray(symbols) ? symbols : [])
    .map(parseWatchlistSpec)
    .filter(Boolean);

  const results = await Promise.allSettled(
    specs.map(async (spec) => {
      const data = await fetchPublicTick(
        { tradingSymbol: spec.tradingSymbol, exchange: spec.exchange },
        fetchImpl
      );
      const q = data.quote || {};
      const ohlc = q.ohlc_parsed || {};
      return {
        symbol: spec.symbol,
        tradingSymbol: spec.tradingSymbol,
        exchange: spec.exchange,
        last_price: q.last_price,
        day_change: q.day_change,
        day_change_perc: q.day_change_perc,
        open: ohlc.open,
        high: ohlc.high,
        low: ohlc.low,
        prev_close: ohlc.close,
        volume: q.volume ?? 0,
        average_price: q.average_price ?? q.last_price,
        week_52_high: q.week_52_high ?? null,
        week_52_low: q.week_52_low ?? null,
        market_open: q.market_open,
        market_time: q.market_time,
      };
    })
  );

  return results
    .filter((r) => r.status === 'fulfilled' && Number(r.value?.last_price) > 0)
    .map((r) => r.value);
}

/**
 * Shared TradingView India scanner batch fetch supporting arbitrary { symbol, ticker } pairs
 * (e.g., NSE stocks, NSE:NIFTY, NSE:BANKNIFTY, BSE:SENSEX) with automatic retry.
 */
export async function fetchTradingViewTickers(tickerSpecs = [], fetchImpl = fetch) {
  if (!Array.isArray(tickerSpecs) || tickerSpecs.length === 0) return [];
  const cleanSpecs = tickerSpecs
    .map((spec) => {
      if (typeof spec === 'string') {
        const sym = spec.trim().toUpperCase();
        return { symbol: sym, ticker: `NSE:${sym.replace(/-/g, '_')}` };
      }
      const sym = String(spec?.symbol || '').trim().toUpperCase();
      const ticker = String(spec?.ticker || '').trim();
      return sym && ticker ? { symbol: sym, ticker } : null;
    })
    .filter(Boolean);
  if (cleanSpecs.length === 0) return [];

  const tvToSym = new Map(cleanSpecs.map((s) => [s.ticker, s.symbol]));
  const bySymbol = new Map();

  async function postBatch(batchSpecs) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchImpl('https://scanner.tradingview.com/india/scan', {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            symbols: { tickers: batchSpecs.map((s) => s.ticker) },
            columns: ['name', 'close', 'open', 'high', 'low', 'close[1]', 'volume', 'relative_volume_10d_calc'],
          }),
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) {
          throw new Error(`TradingView India scanner returned HTTP ${res.status}`);
        }
        const json = await res.json();
        return Array.isArray(json?.data) ? json.data : [];
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('TradingView India scanner request failed');
  }

  const batches = [];
  for (let i = 0; i < cleanSpecs.length; i += 250) {
    batches.push(cleanSpecs.slice(i, i + 250));
  }

  const batchResults = await Promise.all(batches.map((batch) => postBatch(batch)));
  for (const rows of batchResults) {
    for (const row of rows) {
      const d = Array.isArray(row?.d) ? row.d : [];
      const mappedSym = tvToSym.get(row?.s) || String(d[0] || '').trim().toUpperCase();
      if (!mappedSym) continue;
      const ltp = Number(d[1] ?? 0);
      const prevClose = Number(d[5] ?? 0);
      if (!(ltp > 0) || !(prevClose > 0)) continue;
      const open = Number(d[2]) > 0 ? Number(d[2]) : ltp;
      const high = Number(d[3]) > 0 ? Number(d[3]) : ltp;
      const low = Number(d[4]) > 0 ? Number(d[4]) : ltp;
      const volume = d[6] != null && Number.isFinite(Number(d[6])) ? Number(d[6]) : 0;
      const relativeVolume =
        d[7] != null && Number.isFinite(Number(d[7])) ? Number(Number(d[7]).toFixed(2)) : null;
      bySymbol.set(mappedSym, {
        symbol: mappedSym,
        ltp,
        open,
        high,
        low,
        prevClose,
        ...(volume > 0 ? { volume } : {}),
        ...(relativeVolume != null ? { relativeVolume } : {}),
        marketTime: new Date().toISOString(),
      });
    }
  }

  return cleanSpecs.map((s) => bySymbol.get(s.symbol)).filter(Boolean);
}

/**
 * Fetches batch OHLC + LTP + previous close across up to 500 NSE equities via TradingView
 * India scanner in 250-ticker batches with one automatic retry on transient timeout.
 */
export async function fetchTradingViewBatchOhlc(symbols = [], fetchImpl = fetch) {
  return fetchTradingViewTickers(symbols, fetchImpl);
}

/**
 * Fetches live OHLC + LTP + previous close across large NSE equity universes (e.g. NIFTY 500)
 * using Groww's public live-price endpoint in parallel chunks with automatic Yahoo fallback.
 */
export async function fetchGrowwPublicBatchOhlc(symbols = [], fetchImpl = fetch, chunkSize = 10) {
  const bySymbol = new Map();
  const missingSymbols = [];

  for (let i = 0; i < symbols.length; i += chunkSize) {
    if (i > 0 && symbols.length > chunkSize * 2) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const chunk = symbols.slice(i, i + chunkSize);
    const settled = await Promise.allSettled(
      chunk.map(async (sym) => {
        const url = `https://groww.in/v1/api/stocks_data/v1/tr_live_prices/exchange/NSE/segment/CASH/${encodeURIComponent(
          sym
        )}/latest`;
        const res = await fetchImpl(url, {
          cache: 'no-store',
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) {
          throw new Error(`Groww public HTTP ${res.status}`);
        }
        const json = await res.json();
        const ltp = Number(json?.ltp ?? 0);
        const prevClose = Number(json?.close ?? 0);
        if (!(ltp > 0) || !(prevClose > 0)) {
          throw new Error(`Invalid Groww public quote for ${sym}`);
        }
        const high = Number(json?.high) > 0 ? Number(json.high) : ltp;
        const low = Number(json?.low) > 0 ? Number(json.low) : ltp;
        const open = Number(json?.open) > 0 ? Number(json.open) : ltp;
        const rawTs = Number(json?.tsInMillis ?? json?.lastTradeTime ?? 0);
        const marketTime = rawTs
          ? new Date(rawTs < 1e12 ? rawTs * 1000 : rawTs).toISOString()
          : new Date().toISOString();

        return {
          symbol: sym,
          ltp,
          open,
          high,
          low,
          prevClose,
          marketTime,
        };
      })
    );

    settled.forEach((item, idx) => {
      if (item.status === 'fulfilled' && item.value?.prevClose > 0) {
        bySymbol.set(chunk[idx], item.value);
      } else {
        missingSymbols.push(chunk[idx]);
      }
    });
  }

  if (missingSymbols.length > 0 && missingSymbols.length <= 25 && bySymbol.size > 0) {
    const fallbackRows = await fetchPublicBatchOhlc(missingSymbols, fetchImpl, 15);
    for (const row of fallbackRows) {
      if (!bySymbol.has(row.symbol)) {
        bySymbol.set(row.symbol, row);
      }
    }
  }

  return symbols.map((sym) => bySymbol.get(sym)).filter(Boolean);
}

export async function fetchPublicBatchOhlc(symbols = [], fetchImpl = fetch, chunkSize = 10) {
  const allStocks = [];
  for (let i = 0; i < symbols.length; i += chunkSize) {
    const chunk = symbols.slice(i, i + chunkSize);
    const settled = await Promise.allSettled(
      chunk.map(async (sym) => {
        const tick = await fetchPublicTick({ tradingSymbol: sym, exchange: 'NSE' }, fetchImpl);
        const ohlc = tick.quote.ohlc_parsed || {};
        return {
          symbol: sym,
          ltp: tick.quote.last_price,
          open: ohlc.open,
          high: ohlc.high,
          low: ohlc.low,
          prevClose: ohlc.close,
          marketTime: tick.quote.market_time,
        };
      })
    );
    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value?.prevClose > 0) {
        allStocks.push(item.value);
      }
    }
  }
  return allStocks;
}

export async function fetchNiftyFutureVolumeCandles(intervalMinutes = 5, fetchImpl = fetch) {
  const fut = await searchGrowwNearFuture('NIFTY', fetchImpl).catch(() => null);
  if (!fut?.contractSymbol) return [];
  const intv = Number(intervalMinutes) === 15 ? 15 : 5;
  const endMs = Date.now();
  const startMs = endMs - 6 * 24 * 60 * 60 * 1000;
  const url = `https://groww.in/v1/api/stocks_fo_data/v4/charting_service/chart/exchange/${encodeURIComponent(
    fut.exchange || 'NSE'
  )}/segment/FNO/${encodeURIComponent(
    fut.contractSymbol
  )}?endTimeInMillis=${endMs}&intervalInMinutes=${intv}&startTimeInMillis=${startMs}`;

  const res = await fetchImpl(url, {
    cache: 'no-store',
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return [];
  const json = await res.json().catch(() => null);
  const raw = Array.isArray(json?.candles) ? json.candles : [];
  return raw
    .map((c) => [
      Number(c[0]) > 1e12 ? Math.floor(Number(c[0]) / 1000) : Math.floor(Number(c[0])),
      Number(c[1]),
      Number(c[2]),
      Number(c[3]),
      Number(c[4]),
      Number(c[5] ?? 0) || 0,
    ])
    .filter((c) => Number.isFinite(c[0]) && Number.isFinite(c[4]) && c[4] > 0);
}

export async function fetchNiftyIndicatorCandles(intervalMinutes = 5, fetchImpl = fetch) {
  const intv = Number(intervalMinutes) === 15 ? 15 : 5;
  const intvStr = intv === 15 ? '15m' : '5m';
  const [intradayRes, hourlyRes, dailyRes, futVolCandles] = await Promise.all([
    fetchYahooChartRaw('^NSEI', intvStr, '1mo', fetchImpl),
    fetchYahooChartRaw('^NSEI', '60m', '3mo', fetchImpl).catch(() => null),
    fetchYahooChartRaw('^NSEI', '1d', '1mo', fetchImpl).catch(() => null),
    fetchNiftyFutureVolumeCandles(intv, fetchImpl).catch(() => []),
  ]);

  const intradayCandles = extractCandlesFromYahooResult(intradayRes);
  const hourlyCandles = hourlyRes ? extractCandlesFromYahooResult(hourlyRes) : [];
  const dailyCandles = dailyRes ? extractCandlesFromYahooResult(dailyRes) : [];
  const volumeCandles = Array.isArray(futVolCandles) ? futVolCandles : [];
  const livePrice = Number(
    intradayRes?.meta?.regularMarketPrice ??
      (intradayCandles.length ? intradayCandles[intradayCandles.length - 1][4] : 0)
  );

  return {
    intradayCandles,
    hourlyCandles,
    dailyCandles,
    volumeCandles,
    livePrice,
    timeframeLabel: intvStr,
  };
}

export async function fetchIndiaVix(fetchImpl = fetch) {
  const res = await fetchYahooChartRaw('^INDIAVIX', '1d', '5d', fetchImpl);
  const candles = extractCandlesFromYahooResult(res);
  const meta = res?.meta || {};
  const value = Number(
    meta.regularMarketPrice ?? (candles.length ? candles[candles.length - 1][4] : 0)
  );
  const prevClose = Number(
    meta.previousClose ??
      (candles.length >= 2 ? candles[candles.length - 2][4] : meta.chartPreviousClose ?? value)
  );
  const change = Number((value - prevClose).toFixed(2));
  const changePct = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;

  let regime = 'MODERATE VOL (Balanced)';
  if (value < 13) regime = 'LOW VOL (Calm)';
  else if (value >= 22) regime = 'HIGH VOL / FEAR';
  else if (value >= 17) regime = 'ELEVATED VOL';

  return {
    value: Number(value.toFixed(2)),
    prevClose: Number(prevClose.toFixed(2)),
    change,
    changePct,
    regime,
    fetchedAt: new Date().toISOString(),
  };
}

const IST_DATE_KEY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Searches Groww F&O directory for the active nearest-expiry Future contract of a stock or index.
 */
export async function searchGrowwNearFuture(underlying, fetchImpl = fetch) {
  const prefix = String(underlying || '').trim().toUpperCase();
  if (!prefix) return null;

  const searchUrl = `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(
    `${prefix} FUT`
  )}&size=10&web=true`;

  const res = await fetchImpl(searchUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return null;

  const json = await res.json();
  const contents = Array.isArray(json?.data?.content) ? json.data.content : [];
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const strictContractRe = new RegExp(`^${escapedPrefix}\\d[A-Z0-9]*FUT$`, 'i');
  const todayIst = IST_DATE_KEY_FMT.format(new Date());

  const allMatches = contents
    .filter((c) => {
      const id = String(c?.id || '').trim().toUpperCase();
      return (
        c?.entity_type === 'Future' &&
        (strictContractRe.test(id) || (id.startsWith(prefix) && id.endsWith('FUT') && !id.startsWith('NIFTYNXT')))
      );
    })
    .sort((a, b) => String(a.expiry || '').localeCompare(String(b.expiry || '')));

  const activeMatch = allMatches.find((m) => !m.expiry || String(m.expiry) >= todayIst) || allMatches[0];
  if (!activeMatch) return null;
  return {
    contractSymbol: String(activeMatch.id).toUpperCase(),
    title: activeMatch.title || `${prefix} Near Future`,
    expiry: activeMatch.expiry || 'Near Month',
    exchange: String(activeMatch.exchange || (prefix === 'SENSEX' ? 'BSE' : 'NSE')).toUpperCase(),
    underlyingSearchId: activeMatch.underlying_search_id || null,
  };
}

/**
 * Fetches live OHLC, LTP, OI, OI change, and order-book depth for an NSE or BSE FNO Futures contract.
 */
export async function fetchGrowwFnoLiveQuote(contractSymbol, fetchImpl = fetch, exchange = 'NSE') {
  const clean = String(contractSymbol || '').trim().toUpperCase();
  if (!clean) return null;
  const cleanExchange = String(exchange || 'NSE').trim().toUpperCase() || 'NSE';

  const url = `https://groww.in/v1/api/stocks_fo_data/v1/tr_live_prices/exchange/${encodeURIComponent(
    cleanExchange
  )}/segment/FNO/${encodeURIComponent(clean)}/latest`;
  const res = await fetchImpl(url, {
    cache: 'no-store',
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return null;
  return res.json();
}
