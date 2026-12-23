import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart2,
  Bookmark,
  BookmarkCheck,
  Info,
  Pause,
  Play,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import {
  formatDateTime,
  formatINR,
  formatNumber,
  formatPct,
  pnlColor,
} from '../utils/formatters.js';
import { useNseMarketOpen } from '../utils/marketHours.js';
import ChartWatchlistPanel from './ChartWatchlistPanel.jsx';
import TradingChart from './TradingChart.jsx';

const QUICK_SYMBOLS = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'SBIN', 'NIFTY', 'BANKNIFTY'];
const WATCHLIST_STORAGE_KEY = 'gt_live_chart_watchlist_v1';
const DEFAULT_WATCHLIST_SYMBOLS = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'NIFTY'];

function normalizeWatchSpec(rawSpec, fallbackExchange = 'NSE') {
  const raw = String(rawSpec || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw.includes(':')) {
    const [exPart, symPart] = raw.split(':');
    const cleanSym = String(symPart || '').trim();
    if (!cleanSym) return '';
    const ex = exPart === 'BSE' ? 'BSE' : 'NSE';
    return ex === 'BSE' && cleanSym !== 'SENSEX' ? `BSE:${cleanSym}` : cleanSym;
  }
  const ex = fallbackExchange === 'BSE' ? 'BSE' : 'NSE';
  return ex === 'BSE' && raw !== 'SENSEX' ? `BSE:${raw}` : raw;
}

function loadStoredWatchlist() {
  try {
    const raw = localStorage.getItem(WATCHLIST_STORAGE_KEY);
    if (!raw) return DEFAULT_WATCHLIST_SYMBOLS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_WATCHLIST_SYMBOLS;
    const cleaned = Array.from(
      new Set(parsed.map((s) => normalizeWatchSpec(s)).filter(Boolean))
    ).slice(0, 30);
    return cleaned.length > 0 || parsed.length === 0 ? cleaned : DEFAULT_WATCHLIST_SYMBOLS;
  } catch {
    return DEFAULT_WATCHLIST_SYMBOLS;
  }
}

const TIMEFRAMES = [
  { minutes: 1, label: '1m' },
  { minutes: 5, label: '5m' },
  { minutes: 15, label: '15m' },
  { minutes: 60, label: '1H' },
  { minutes: 1440, label: '1D' },
];

function mergeLiveTickIntoCandles(prevCandles, tick, intervalMinutes) {
  if (!Array.isArray(prevCandles) || prevCandles.length === 0) return prevCandles;
  const livePrice = Number(tick?.payload?.last_price);
  if (!Number.isFinite(livePrice) || livePrice <= 0) return prevCandles;

  const updated = [...prevCandles];
  const last = updated[updated.length - 1];
  const lastTime = Number(last[0]);
  const intervalSec = Number(intervalMinutes) * 60;

  if (Number(intervalMinutes) === 1 && Array.isArray(tick?.latestCandle)) {
    const lt = Number(tick.latestCandle[0]);
    if (lt > lastTime) {
      updated.push([
        lt,
        Number(tick.latestCandle[1]),
        Math.max(Number(tick.latestCandle[2]), livePrice),
        Math.min(Number(tick.latestCandle[3]), livePrice),
        livePrice,
        Number(tick.latestCandle[5] ?? 0),
      ]);
      return updated;
    }
    updated[updated.length - 1] = [
      lastTime,
      Number(last[1]),
      Math.max(Number(last[2]), livePrice),
      Math.min(Number(last[3]), livePrice),
      livePrice,
      Math.max(Number(last[5] ?? 0), Number(tick.latestCandle[5] ?? 0)),
    ];
    return updated;
  }

  const tickTs = Number(tick?.payload?.market_time || Math.floor(Date.now() / 1000));
  if (Number(intervalMinutes) < 1440 && tickTs - lastTime >= intervalSec) {
    const nextTime = lastTime + intervalSec;
    const prevClose = Number(last[4]);
    updated.push([
      nextTime,
      prevClose,
      Math.max(prevClose, livePrice),
      Math.min(prevClose, livePrice),
      livePrice,
      0,
    ]);
    return updated;
  }

  updated[updated.length - 1] = [
    lastTime,
    Number(last[1]),
    Math.max(Number(last[2]), livePrice),
    Math.min(Number(last[3]), livePrice),
    livePrice,
    Number(last[5] ?? 0),
  ];
  return updated;
}

export default function MarketExplorer({
  initialSymbol = 'RELIANCE',
  isSamplePreview = false,
  siteKilled = false,
  killSwitch = null,
}) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [inputSymbol, setInputSymbol] = useState(initialSymbol);
  const [exchange, setExchange] = useState('NSE');
  const [segment, setSegment] = useState('CASH');
  const [interval, setIntervalState] = useState(15);
  const [chartType, setChartType] = useState('candles');
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [pollSeconds, setPollSeconds] = useState(15);
  const marketOpen = useNseMarketOpen();

  const [marketData, setMarketData] = useState(null);
  const [candles, setCandles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [tickStatus, setTickStatus] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [priceFlash, setPriceFlash] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [watchlistSymbols, setWatchlistSymbols] = useState(loadStoredWatchlist);
  const [watchlistItems, setWatchlistItems] = useState([]);
  const [watchlistLoading, setWatchlistLoading] = useState(false);
  const [watchlistAdding, setWatchlistAdding] = useState(false);
  const [watchlistError, setWatchlistError] = useState('');
  const [watchlistSyncedAt, setWatchlistSyncedAt] = useState(null);

  const prevPriceRef = useRef(null);
  const flashTimerRef = useRef(null);
  const userEditedWatchlistRef = useRef(false);
  const chartSectionRef = useRef(null);

  useEffect(() => {
    if (initialSymbol) {
      setSymbol(initialSymbol);
      setInputSymbol(initialSymbol);
      setExchange(initialSymbol.toUpperCase() === 'SENSEX' ? 'BSE' : 'NSE');
    }
  }, [initialSymbol]);

  const persistWatchlistSymbols = useCallback((nextList) => {
    setWatchlistSymbols(nextList);
    try {
      localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(nextList));
    } catch {
      // ignore storage errors
    }
    if (!isSamplePreview) {
      api.saveUserWatchlist(nextList).catch(() => {
        // non-blocking server sync
      });
    }
  }, [isSamplePreview]);

  // Sync saved watchlist from backend once on mount (if user hasn't modified locally)
  useEffect(() => {
    if (isSamplePreview) return undefined;
    let cancelled = false;
    api
      .getSavedUserWatchlist()
      .then((res) => {
        if (cancelled || userEditedWatchlistRef.current) return;
        if (Array.isArray(res?.symbols) && res.symbols.length > 0) {
          const cleaned = Array.from(
            new Set(res.symbols.map((s) => normalizeWatchSpec(s)).filter(Boolean))
          ).slice(0, 30);
          if (cleaned.length > 0) {
            setWatchlistSymbols(cleaned);
            try {
              localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(cleaned));
            } catch {
              // ignore storage errors
            }
          }
        }
      })
      .catch(() => {
        // use localStorage fallback cleanly
      });
    return () => {
      cancelled = true;
    };
  }, [isSamplePreview]);

  const loadWatchlistQuotes = useCallback(
    async (force = false, targetSymbols = watchlistSymbols) => {
      if (!Array.isArray(targetSymbols) || targetSymbols.length === 0) {
        setWatchlistItems([]);
        return;
      }
      if (isSamplePreview) return;
      setWatchlistLoading(true);
      try {
        const res = await api.getWatchlist(targetSymbols.join(','), siteKilled ? false : force);
        if (Array.isArray(res?.items)) {
          setWatchlistItems(res.items);
          setWatchlistSyncedAt(res.updatedAt || new Date().toISOString());
        }
      } catch {
        // keep previous quotes visible on transient poll failure
      } finally {
        setWatchlistLoading(false);
      }
    },
    [isSamplePreview, watchlistSymbols, siteKilled]
  );

  useEffect(() => {
    loadWatchlistQuotes(false, watchlistSymbols);
  }, [watchlistSymbols, loadWatchlistQuotes]);

  const handleAddWatchSymbol = useCallback(
    async (rawSpec) => {
      const normalized = normalizeWatchSpec(rawSpec);
      if (!normalized) return false;
      setWatchlistError('');

      if (watchlistSymbols.includes(normalized)) {
        setWatchlistError(`${normalized} is already in your watchlist.`);
        window.setTimeout(() => setWatchlistError(''), 2500);
        return true;
      }

      if (watchlistSymbols.length >= 30) {
        setWatchlistError('Watchlist limit is 30 stocks. Remove a stock before adding more.');
        return false;
      }

      userEditedWatchlistRef.current = true;
      setWatchlistAdding(true);
      try {
        const probe = await api.getWatchlist(normalized, true);
        const fetched = Array.isArray(probe?.items) ? probe.items : [];
        if (fetched.length === 0 || !(Number(fetched[0]?.last_price) > 0)) {
          setWatchlistError(`No live quote found for "${normalized}". Check symbol/exchange.`);
          return false;
        }
        const nextList = [normalized, ...watchlistSymbols].slice(0, 30);
        setWatchlistItems((prev) => {
          const rest = prev.filter((item) => item.symbol !== fetched[0].symbol);
          return [fetched[0], ...rest];
        });
        setWatchlistSyncedAt(new Date().toISOString());
        persistWatchlistSymbols(nextList);
        return true;
      } catch (err) {
        setWatchlistError(err?.message || `Unable to add ${normalized} to watchlist.`);
        return false;
      } finally {
        setWatchlistAdding(false);
      }
    },
    [watchlistSymbols, persistWatchlistSymbols]
  );

  const handleRemoveWatchSymbol = useCallback(
    (specToRemove) => {
      userEditedWatchlistRef.current = true;
      setWatchlistError('');
      const nextList = watchlistSymbols.filter((s) => s !== specToRemove);
      setWatchlistItems((prev) => prev.filter((item) => item.symbol !== specToRemove));
      persistWatchlistSymbols(nextList);
    },
    [watchlistSymbols, persistWatchlistSymbols]
  );

  const activeWatchSpec = useMemo(
    () => normalizeWatchSpec(symbol, exchange),
    [symbol, exchange]
  );
  const isActiveSymbolWatched = watchlistSymbols.includes(activeWatchSpec);

  const handleToggleWatchActive = useCallback(async () => {
    if (!activeWatchSpec) return;
    if (isActiveSymbolWatched) {
      handleRemoveWatchSymbol(activeWatchSpec);
    } else {
      await handleAddWatchSymbol(activeWatchSpec);
    }
  }, [activeWatchSpec, isActiveSymbolWatched, handleAddWatchSymbol, handleRemoveWatchSymbol]);

  const handleSelectWatchStock = useCallback((nextSym, nextExch = 'NSE') => {
    if (!nextSym) return;
    setExchange(nextExch);
    setSegment('CASH');
    setInputSymbol(nextSym);
    setSymbol(nextSym);
  }, []);

  const handleJumpToWatchStockChart = useCallback(
    (nextSym, nextExch = 'NSE') => {
      handleSelectWatchStock(nextSym, nextExch);
      window.setTimeout(() => {
        chartSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    },
    [handleSelectWatchStock]
  );

  const triggerPriceFlash = useCallback((newPrice) => {
    const prev = prevPriceRef.current;
    if (prev !== null && Number.isFinite(newPrice) && newPrice !== prev) {
      setPriceFlash(newPrice > prev ? 'up' : 'down');
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => setPriceFlash(''), 900);
    }
    if (Number.isFinite(newPrice)) {
      prevPriceRef.current = newPrice;
    }
  }, []);

  const loadMarketData = useCallback(
    async (sym = symbol, exch = exchange, seg = segment, intv = interval) => {
      if (siteKilled && !isSamplePreview) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setErrorMsg('');
      setTickStatus('');
      try {
        if (isSamplePreview) {
          const [q, c] = await Promise.all([
            api.getPreviewQuote({ exchange: exch, segment: seg, tradingSymbol: sym }),
            api.getPreviewHistorical({ tradingSymbol: sym, intervalInMinutes: intv }),
          ]);
          setMarketData({
            symbol: sym,
            exchange: exch,
            segment: seg,
            quoteSource: 'sample_preview',
            chartSource: 'sample_preview',
            growwNotice: 'Sample Preview Mode — Simulated chart & quote data.',
            payload: q.payload,
          });
          setCandles(c.payload?.candles || []);
          setLastUpdatedAt(new Date().toISOString());
          prevPriceRef.current = Number(q.payload?.last_price ?? 0);
        } else {
          const res = await api.getMarket({
            exchange: exch,
            segment: seg,
            tradingSymbol: sym,
            intervalInMinutes: intv,
          });
          setMarketData(res);
          setCandles(res.candles || []);
          setLastUpdatedAt(res.fetchedAt || new Date().toISOString());
          prevPriceRef.current = Number(res.payload?.last_price ?? 0);
        }
      } catch (err) {
        setErrorMsg(err.message || 'Failed to load market quote & chart.');
      } finally {
        setLoading(false);
      }
    },
    [isSamplePreview, symbol, exchange, segment, interval, siteKilled]
  );

  // Full chart + quote fetch on symbol/exchange/segment/interval change
  useEffect(() => {
    if (siteKilled && !isSamplePreview) {
      setLoading(false);
      return;
    }
    loadMarketData(symbol, exchange, segment, interval);
  }, [symbol, exchange, segment, interval, isSamplePreview, loadMarketData, siteKilled]);

  // Fast live price & active candle polling (paused automatically after market close or Master Kill Switch)
  useEffect(() => {
    if (!liveEnabled || isSamplePreview || !marketOpen || siteKilled) return undefined;

    let cancelled = false;
    const pollTick = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const [tick, wlRes] = await Promise.all([
          api.getTick({
            exchange,
            segment,
            tradingSymbol: symbol,
          }),
          watchlistSymbols.length > 0
            ? api.getWatchlist(watchlistSymbols.join(','), false).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;

        triggerPriceFlash(Number(tick?.payload?.last_price));
        setMarketData((prev) =>
          prev
            ? {
                ...prev,
                payload: { ...prev.payload, ...tick.payload },
                quoteSource: tick.source || prev.quoteSource,
              }
            : prev
        );
        setCandles((prev) => mergeLiveTickIntoCandles(prev, tick, interval));
        setLastUpdatedAt(tick.fetchedAt || new Date().toISOString());
        if (Array.isArray(wlRes?.items) && wlRes.items.length > 0) {
          setWatchlistItems(wlRes.items);
          setWatchlistSyncedAt(new Date().toISOString());
        }
        setTickStatus('');
      } catch {
        if (!cancelled) {
          setTickStatus('Reconnecting live feed...');
        }
      }
    };

    const timerId = window.setInterval(pollTick, pollSeconds * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        pollTick();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [liveEnabled, isSamplePreview, marketOpen, siteKilled, symbol, exchange, segment, interval, pollSeconds, watchlistSymbols, triggerPriceFlash]);

  const handleSearch = (e) => {
    e.preventDefault();
    const cleaned = inputSymbol.trim().toUpperCase();
    if (cleaned) setSymbol(cleaned);
  };

  const q = marketData?.payload;
  const ohlc = q?.ohlc_parsed || q?.ohlc;

  const isGrowwLive = marketData?.chartSource === 'groww' && marketData?.quoteSource === 'groww';
  const datasetKey = `${symbol}:${exchange}:${segment}:${interval}:${isSamplePreview ? 'sample' : 'live'}`;

  const priceFlashClass =
    priceFlash === 'up'
      ? 'text-emerald-300 scale-[1.02]'
      : priceFlash === 'down'
        ? 'text-rose-300 scale-[1.02]'
        : 'text-slate-100';

  return (
    <div className="space-y-4">
      {/* 1. Live Auto-Update Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setLiveEnabled((v) => !v)}
            disabled={isSamplePreview}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-semibold transition ${
              !marketOpen
                ? 'border-slate-700 bg-slate-800 text-slate-400'
                : liveEnabled && !isSamplePreview
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-800 text-slate-300'
            }`}
          >
            {!marketOpen ? (
              <>
                <Pause className="h-3 w-3 text-amber-300" />
                Market Closed · Last Quote
              </>
            ) : liveEnabled && !isSamplePreview ? (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                <Pause className="h-3 w-3" />
                Live Updates ON
              </>
            ) : (
              <>
                <Play className="h-3 w-3" />
                Live Updates Paused
              </>
            )}
          </button>

          <div className="flex items-center gap-1 text-slate-400">
            <span>Every:</span>
            {[3, 5, 10].map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => setPollSeconds(sec)}
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] ${
                  pollSeconds === sec
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                {sec}s
              </button>
            ))}
          </div>

          {q?.market_open !== undefined && (
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                q.market_open
                  ? 'bg-emerald-500/10 text-emerald-300'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {q.market_open ? 'NSE/BSE Market Open' : 'NSE/BSE Market Closed'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 text-slate-400">
          {tickStatus && <span className="text-amber-300">{tickStatus}</span>}
          {marketData?.staleFallback && (
            <span className="text-amber-300">Showing cached bars (retrying...)</span>
          )}
          {lastUpdatedAt && (
            <span className="tabular-nums">
              Price updated:{' '}
              <strong className="text-slate-200">
                {new Date(lastUpdatedAt).toLocaleTimeString('en-IN', {
                  hour12: false,
                  timeZone: 'Asia/Kolkata',
                })}{' '}
                IST
              </strong>
            </span>
          )}
          <button
            type="button"
            onClick={() => loadMarketData()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Sync Now
          </button>
        </div>
      </div>

      {marketData?.growwNotice && (
        <div className="flex items-start gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
          <div>{marketData.growwNotice}</div>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* 2. FIRST & BIGGER: Full-Width Live Watchlist (15+ Stocks Visible on Screen) */}
      <ChartWatchlistPanel
        symbols={watchlistSymbols}
        items={watchlistItems}
        activeSymbol={symbol}
        activeExchange={exchange}
        loading={watchlistLoading}
        adding={watchlistAdding}
        errorMsg={watchlistError}
        liveEnabled={liveEnabled}
        marketOpen={marketOpen}
        pollSeconds={pollSeconds}
        isSamplePreview={isSamplePreview}
        lastSyncedAt={watchlistSyncedAt}
        onSelectStock={handleSelectWatchStock}
        onJumpToChart={handleJumpToWatchStockChart}
        onAddSymbol={handleAddWatchSymbol}
        onRemoveSymbol={handleRemoveWatchSymbol}
        onRefresh={() => loadWatchlistQuotes(true)}
        isSymbolWatched={isActiveSymbolWatched}
        onToggleWatchActive={handleToggleWatchActive}
      />

      {/* 3. SECOND: Interactive Live Chart */}
      <div ref={chartSectionRef} className="scroll-mt-24">
        {q ? (
          <div className="glass-panel rounded-2xl p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-base font-bold text-white">
                    Live Chart · <span className="font-mono text-cyan-300">{symbol}</span>
                  </h4>
                  <span className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                    {exchange} · {segment}
                  </span>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      isGrowwLive
                        ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                        : isSamplePreview
                          ? 'border-amber-500/30 bg-amber-500/15 text-amber-300'
                          : 'border-sky-500/30 bg-sky-500/15 text-sky-300'
                    }`}
                  >
                    {isGrowwLive
                      ? 'MONEY Live Feed'
                      : isSamplePreview
                        ? 'Sample Preview'
                        : 'Public NSE/BSE Feed'}
                  </span>
                  <span className={`font-mono text-sm font-bold tabular-nums ${priceFlashClass}`}>
                    {formatINR(q.last_price)}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-semibold tabular-nums ${pnlColor(
                      q.day_change
                    )}`}
                  >
                    ({formatPct(q.day_change_perc)})
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Interactive Chart ({candles.length} bars) · Scroll to zoom · Drag to pan · Latest candle updates live
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex gap-1 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setChartType('candles')}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold transition ${
                      chartType === 'candles'
                        ? 'btn-electric text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <BarChart2 className="h-3.5 w-3.5" />
                    Candles
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartType('line')}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold transition ${
                      chartType === 'line'
                        ? 'btn-electric text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Activity className="h-3.5 w-3.5" />
                    Line
                  </button>
                </div>

                <div className="flex gap-1 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1 text-xs">
                  {TIMEFRAMES.map((tf) => (
                    <button
                      key={tf.minutes}
                      type="button"
                      onClick={() => setIntervalState(tf.minutes)}
                      className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                        interval === tf.minutes
                          ? 'btn-electric text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tf.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <TradingChart
              candles={candles}
              chartType={chartType}
              datasetKey={datasetKey}
              intervalInMinutes={interval}
            />
          </div>
        ) : (
          <div className="glass-panel flex min-h-[260px] items-center justify-center rounded-2xl p-8 text-sm text-slate-400">
            {loading ? `Loading chart for ${symbol}...` : `Select or search a stock to load its live chart.`}
          </div>
        )}
      </div>

      {/* 4. THIRD: Stock Name, Price Breakdown & Stock Search Bar */}
      <div className="glass-panel space-y-4 rounded-2xl p-5">
        {q && (
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xl font-bold text-slate-100">{symbol}</h3>
                <span className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                  {exchange} · {segment}
                </span>
                <button
                  type="button"
                  onClick={handleToggleWatchActive}
                  disabled={watchlistAdding}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                    isActiveSymbolWatched
                      ? 'border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-rose-500/15 hover:text-rose-200'
                      : 'border-cyan-400/35 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20'
                  }`}
                  title={
                    isActiveSymbolWatched
                      ? 'Remove from Watchlist'
                      : 'Add to Watchlist'
                  }
                >
                  {isActiveSymbolWatched ? (
                    <BookmarkCheck className="h-3 w-3" />
                  ) : (
                    <Bookmark className="h-3 w-3" />
                  )}
                  {isActiveSymbolWatched ? 'In Watchlist' : '+ Watch'}
                </button>
              </div>
              <div className="mt-2 flex items-baseline gap-3">
                <span
                  className={`text-3xl font-bold tabular-nums transition-all duration-300 ${priceFlashClass}`}
                >
                  {formatINR(q.last_price)}
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-sm font-semibold tabular-nums ${pnlColor(
                    q.day_change
                  )}`}
                >
                  {Number(q.day_change ?? 0) >= 0 ? (
                    <TrendingUp className="h-4 w-4" />
                  ) : (
                    <TrendingDown className="h-4 w-4" />
                  )}
                  {formatINR(q.day_change)} ({formatPct(q.day_change_perc)})
                </span>
              </div>
              {q.market_time && (
                <div className="mt-1 text-[11px] text-slate-500">
                  Exchange Quote Time: {formatDateTime(q.market_time)} IST
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-4">
              <Stat label="Day Open" value={formatINR(ohlc?.open)} />
              <Stat label="Day High" value={formatINR(ohlc?.high)} />
              <Stat label="Day Low" value={formatINR(ohlc?.low)} />
              <Stat label="Prev Close" value={formatINR(ohlc?.close)} />
              <Stat label="Volume" value={formatNumber(q.volume)} />
              <Stat label="Avg Price" value={formatINR(q.average_price)} />
              <Stat label="52W High" value={formatINR(q.week_52_high)} />
              <Stat label="52W Low" value={formatINR(q.week_52_low)} />
            </div>
          </div>
        )}

        {/* Quick Stock Search & Quick Pick Pills */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            q ? 'border-t border-white/10 pt-4' : ''
          }`}
        >
          <form onSubmit={handleSearch} className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
            <select
              value={exchange}
              onChange={(e) => setExchange(e.target.value)}
              className="rounded-xl border border-blue-400/20 bg-[#050a1c] px-3 py-2 text-xs text-slate-100 focus:border-blue-400 focus:outline-none"
            >
              <option value="NSE">NSE</option>
              <option value="BSE">BSE</option>
            </select>
            <select
              value={segment}
              onChange={(e) => setSegment(e.target.value)}
              className="rounded-xl border border-blue-400/20 bg-[#050a1c] px-3 py-2 text-xs text-slate-100 focus:border-blue-400 focus:outline-none"
            >
              <option value="CASH">Stocks (CASH)</option>
              <option value="FNO">F&amp;O</option>
            </select>
            <div className="relative min-w-[160px] flex-1 sm:flex-initial">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={inputSymbol}
                onChange={(e) => setInputSymbol(e.target.value.toUpperCase())}
                placeholder="Search stock (e.g. RELIANCE)"
                className="w-full rounded-xl border border-blue-400/20 bg-[#050a1c] py-2 pl-8 pr-3 font-mono text-xs text-slate-100 focus:border-blue-400 focus:outline-none sm:w-44"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="btn-electric rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {loading ? 'Loading...' : 'Load Chart'}
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_SYMBOLS.map((sym) => (
              <button
                key={sym}
                type="button"
                onClick={() => {
                  setExchange(sym === 'SENSEX' ? 'BSE' : 'NSE');
                  setInputSymbol(sym);
                  setSymbol(sym);
                }}
                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                  symbol === sym
                    ? 'border-blue-400/50 bg-blue-500/20 text-cyan-300 shadow-[0_0_12px_rgba(37,99,235,0.25)]'
                    : 'border-blue-400/15 bg-white/5 text-slate-300 hover:border-blue-400/35 hover:text-white'
                }`}
              >
                {sym}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div>
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="font-semibold text-slate-200 tabular-nums">{value}</div>
    </div>
  );
}
