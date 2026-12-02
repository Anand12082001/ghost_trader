import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart2,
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
import TradingChart from './TradingChart.jsx';

const QUICK_SYMBOLS = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'SBIN', 'NIFTY', 'BANKNIFTY'];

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
}) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [inputSymbol, setInputSymbol] = useState(initialSymbol);
  const [exchange, setExchange] = useState('NSE');
  const [segment, setSegment] = useState('CASH');
  const [interval, setIntervalState] = useState(15);
  const [chartType, setChartType] = useState('candles');
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [pollSeconds, setPollSeconds] = useState(5);
  const marketOpen = useNseMarketOpen();

  const [marketData, setMarketData] = useState(null);
  const [candles, setCandles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [tickStatus, setTickStatus] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [priceFlash, setPriceFlash] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const prevPriceRef = useRef(null);
  const flashTimerRef = useRef(null);

  useEffect(() => {
    if (initialSymbol) {
      setSymbol(initialSymbol);
      setInputSymbol(initialSymbol);
    }
  }, [initialSymbol]);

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
    [isSamplePreview, symbol, exchange, segment, interval]
  );

  // Full chart + quote fetch on symbol/exchange/segment/interval change
  useEffect(() => {
    loadMarketData(symbol, exchange, segment, interval);
  }, [symbol, exchange, segment, interval, isSamplePreview, loadMarketData]);

  // Fast live price & active candle polling (paused automatically after market close)
  useEffect(() => {
    if (!liveEnabled || isSamplePreview || !marketOpen) return undefined;

    let cancelled = false;
    const pollTick = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const tick = await api.getTick({
          exchange,
          segment,
          tradingSymbol: symbol,
        });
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
  }, [liveEnabled, isSamplePreview, marketOpen, symbol, exchange, segment, interval, pollSeconds, triggerPriceFlash]);

  const handleSearch = (e) => {
    e.preventDefault();
    const cleaned = inputSymbol.trim().toUpperCase();
    if (cleaned) setSymbol(cleaned);
  };

  const q = marketData?.payload;
  const ohlc = q?.ohlc_parsed || q?.ohlc;
  const buys = q?.depth?.buy || [];
  const sells = q?.depth?.sell || [];
  const maxDepthQty = Math.max(
    1,
    ...buys.map((b) => Number(b.quantity ?? 0)),
    ...sells.map((s) => Number(s.quantity ?? 0))
  );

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
      {/* Search & Quick Select Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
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

      {/* Live Auto-Update Status Strip */}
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

      {q && (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Price Summary + TradingView Lightweight Chart */}
          <div className="space-y-4 lg:col-span-8">
            <div className="glass-panel rounded-2xl p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-xl font-bold text-slate-100">{symbol}</h3>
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
            </div>

            <div className="glass-panel rounded-2xl p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-white">
                    Interactive Chart ({candles.length} bars)
                  </h4>
                  <p className="text-xs text-slate-400">
                    Scroll to zoom · Drag to pan · Latest candle updates live with price ticks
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
          </div>

          {/* Right Column: Market Depth */}
          <div className="glass-panel rounded-2xl p-5 lg:col-span-4">
            <h4 className="text-sm font-semibold text-slate-100">Order Book (Market Depth)</h4>
            <p className="mt-0.5 text-xs text-slate-400">
              {buys.length > 0 || sells.length > 0
                ? 'Live Bid / Ask quantities from MONEY'
                : 'Level-5 Bid/Ask depth requires a paid MONEY Market Data plan'}
            </p>

            {buys.length === 0 && sells.length === 0 ? (
              <div className="mt-4 space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-300">
                <p>
                  <strong>How Live Updates Work Here</strong>
                </p>
                <p className="leading-relaxed text-slate-400">
                  While connected on MONEY&apos;s free tier, MONEY handles your account balances, holdings, positions, and orders, while live prices and candlestick bars stream automatically every <strong>{pollSeconds} seconds</strong> from the public NSE/BSE feed.
                </p>
                <p className="leading-relaxed text-slate-400">
                  Use mouse wheel to zoom, drag to pan earlier candles, or switch between <strong>1m / 5m / 15m / 1H / 1D</strong> timeframes.
                </p>
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                <div>
                  <div className="mb-2 flex justify-between text-[11px] font-semibold uppercase text-emerald-400">
                    <span>Bid Price</span>
                    <span>Qty</span>
                  </div>
                  <div className="space-y-1.5">
                    {buys.map((b, i) => {
                      const widthPct = Math.min(100, (Number(b.quantity ?? 0) / maxDepthQty) * 100);
                      return (
                        <div
                          key={i}
                          className="relative overflow-hidden rounded-md bg-slate-950 px-2 py-1.5 tabular-nums"
                        >
                          <div
                            className="absolute inset-y-0 left-0 bg-emerald-500/15"
                            style={{ width: `${widthPct}%` }}
                          />
                          <div className="relative flex justify-between">
                            <span className="font-medium text-emerald-300">
                              {formatINR(b.price)}
                            </span>
                            <span className="text-slate-200">{formatNumber(b.quantity)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex justify-between text-[11px] font-semibold uppercase text-rose-400">
                    <span>Ask Price</span>
                    <span>Qty</span>
                  </div>
                  <div className="space-y-1.5">
                    {sells.map((s, i) => {
                      const widthPct = Math.min(100, (Number(s.quantity ?? 0) / maxDepthQty) * 100);
                      return (
                        <div
                          key={i}
                          className="relative overflow-hidden rounded-md bg-slate-950 px-2 py-1.5 tabular-nums"
                        >
                          <div
                            className="absolute inset-y-0 right-0 bg-rose-500/15"
                            style={{ width: `${widthPct}%` }}
                          />
                          <div className="relative flex justify-between">
                            <span className="font-medium text-rose-300">{formatINR(s.price)}</span>
                            <span className="text-slate-200">{formatNumber(s.quantity)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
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
