import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Clock,
  Layers,
  RefreshCw,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime, formatNumber } from '../utils/formatters.js';
import { useNseMarketOpen, useOnNseRegularOpen } from '../utils/marketHours.js';

function formatSignedNumber(value, decimals = 0) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  const num = Number(value);
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}${formatNumber(Math.abs(num), decimals)}`;
}

function sentimentMeta(sentiment) {
  const s = String(sentiment || '').toUpperCase();
  if (s === 'BULLISH') {
    return {
      label: 'BULLISH',
      badge: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300',
      moveColor: 'text-emerald-300',
      Icon: TrendingUp,
    };
  }
  if (s === 'BEARISH') {
    return {
      label: 'BEARISH',
      badge: 'border-rose-400/35 bg-rose-500/15 text-rose-300',
      moveColor: 'text-rose-300',
      Icon: TrendingDown,
    };
  }
  return {
    label: 'RANGE-BOUND',
    badge: 'border-amber-400/35 bg-amber-500/15 text-amber-300',
    moveColor: 'text-amber-300',
    Icon: Activity,
  };
}

function positionPercent(val, min, max) {
  if (!Number.isFinite(val) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return 50;
  }
  return Math.max(4, Math.min(96, ((val - min) / (max - min)) * 100));
}

export default function OiPredictionSection({ compact = false, onOpenFull = null }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const marketOpen = useNseMarketOpen();
  const [unitMode, setUnitMode] = useState('lots');
  const [selectedSymbol, setSelectedSymbol] = useState('NIFTY');

  const loadOi = useCallback(async (force = false) => {
    try {
      setError('');
      const res = await api.getOiPredictions(force);
      setData(res);
      if (res?.indices?.length) {
        setSelectedSymbol((prev) =>
          res.indices.some((idx) => idx.symbol === prev) ? prev : res.indices[0].symbol
        );
      }
    } catch (err) {
      setError(err.message || 'Failed to load near-expiry Open Interest data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOi(false);
  }, [loadOi]);

  useEffect(() => {
    if (!autoRefresh || !marketOpen) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadOi(false);
      }
    }, 60_000);
    return () => clearInterval(timer);
  }, [autoRefresh, marketOpen, loadOi]);

  useOnNseRegularOpen(() => {
    if (autoRefresh) {
      void loadOi(true);
    }
  });

  const handleManualSync = async () => {
    setSyncing(true);
    try {
      await loadOi(true);
    } finally {
      setSyncing(false);
    }
  };

  const indices = data?.indices || [];
  const activeIndex = useMemo(
    () => indices.find((item) => item.symbol === selectedSymbol) || indices[0] || null,
    [indices, selectedSymbol]
  );

  const scaleVal = (item, lotsValue) => {
    if (lotsValue === null || lotsValue === undefined) return 0;
    return unitMode === 'qty' ? Number(lotsValue) * Number(item?.lotSize || 1) : Number(lotsValue);
  };

  if (compact) {
    return (
      <section className="glass-panel rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-lg shadow-blue-500/25">
              <Target className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-extrabold tracking-wide text-white uppercase">
                  Near-Expiry OI &amp; Predicted Levels
                </h2>
                <span className="rounded-full border border-blue-400/30 bg-blue-500/10 px-2 py-0.5 text-[10px] font-bold text-blue-300">
                  LIVE
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Total Open Interest, OI Change &amp; Predicted Level for NIFTY, BANKNIFTY &amp; SENSEX
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleManualSync}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/25 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            {onOpenFull && (
              <button
                type="button"
                onClick={onOpenFull}
                className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white"
              >
                Open Full OI Ladder
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {error && indices.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {indices.map((item) => {
              const meta = sentimentMeta(item.oiSentiment);
              const SentIcon = meta.Icon;
              return (
                <div
                  key={item.symbol}
                  onClick={onOpenFull || undefined}
                  className={`rounded-xl border border-blue-400/15 bg-[#060b1d]/85 p-4 transition-all ${
                    onOpenFull ? 'cursor-pointer hover:border-blue-400/40' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-extrabold text-white">{item.symbol}</span>
                        <span className="rounded border border-blue-400/20 bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">
                          {item.expiry}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                        Spot {formatNumber(item.spotPrice, 2)} · PCR {item.pcr}
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${meta.badge}`}
                    >
                      <SentIcon className="h-3 w-3" />
                      {meta.label}
                    </span>
                  </div>

                  <div className="mt-3 flex items-baseline justify-between rounded-lg border border-blue-400/15 bg-blue-950/25 px-3 py-2">
                    <span className="text-[11px] font-semibold text-slate-300">Predicted Level</span>
                    <div className="text-right tabular-nums">
                      <span className="text-base font-extrabold text-white">
                        {formatNumber(item.predictedLevel, 2)}
                      </span>
                      <span className={`ml-2 text-xs font-bold ${meta.moveColor}`}>
                        {formatSignedNumber(item.predictedPointsMove, 2)} (
                        {item.predictedPctMove > 0 ? '+' : ''}
                        {item.predictedPctMove}%)
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5 grid grid-cols-1 gap-2 text-[11px] tabular-nums min-[420px]:grid-cols-3">
                    <div className="min-w-0 rounded-lg bg-white/[0.03] px-2.5 py-1.5">
                      <div className="text-slate-400">Total OI (Lots)</div>
                      <div className="truncate font-bold text-white">{formatNumber(item.totalOi)}</div>
                      <div className="truncate text-[10px] text-blue-300">
                        Chg {formatSignedNumber(item.totalOiChange)}
                      </div>
                    </div>
                    <div className="min-w-0 rounded-lg bg-rose-500/[0.06] px-2.5 py-1.5">
                      <div className="text-rose-300/80">Call OI Chg</div>
                      <div className="truncate font-bold text-rose-200">
                        {formatSignedNumber(item.callOiChange)}
                      </div>
                      <div className="truncate text-[10px] text-slate-400">
                        Res {formatNumber(item.levels?.resistance)}
                      </div>
                    </div>
                    <div className="min-w-0 rounded-lg bg-emerald-500/[0.06] px-2.5 py-1.5">
                      <div className="text-emerald-300/80">Put OI Chg</div>
                      <div className="truncate font-bold text-emerald-200">
                        {formatSignedNumber(item.putOiChange)}
                      </div>
                      <div className="truncate text-[10px] text-slate-400">
                        Sup {formatNumber(item.levels?.support)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Control Bar */}
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-lg shadow-blue-500/25">
              <Target className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold tracking-tight text-white">
                  Near-Expiry Open Interest &amp; Predicted Levels
                </h2>
                <span className="rounded-full border border-blue-400/30 bg-blue-500/10 px-2.5 py-0.5 text-[11px] font-bold text-blue-300">
                  NIFTY · BANKNIFTY · SENSEX
                </span>
                {data?.staleFallback && (
                  <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                    Cached Snapshot
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Live Total Call/Put OI, OI Change, Max Pain, Support/Resistance Walls &amp; Expected Level Projection
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Unit Mode Toggle */}
            <div className="inline-flex rounded-xl border border-blue-400/20 bg-[#060c22] p-0.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setUnitMode('lots')}
                className={`rounded-lg px-3 py-1.5 transition-all ${
                  unitMode === 'lots'
                    ? 'bg-blue-500/25 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Lots
              </button>
              <button
                type="button"
                onClick={() => setUnitMode('qty')}
                className={`rounded-lg px-3 py-1.5 transition-all ${
                  unitMode === 'qty'
                    ? 'bg-blue-500/25 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Shares Qty
              </button>
            </div>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-all ${
                !marketOpen
                  ? 'border-slate-700 bg-slate-900 text-slate-400'
                  : autoRefresh
                    ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                    : 'border-blue-400/20 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {!marketOpen ? 'Market Closed · Saved OI' : autoRefresh ? 'Auto-Refresh (60s)' : 'Auto-Refresh Off'}
            </button>

            <button
              type="button"
              onClick={handleManualSync}
              disabled={syncing}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing OI…' : 'Sync Live OI'}
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-blue-400/10 pt-3 text-[11px] text-slate-400">
          <div className="flex items-center gap-2">
            <Layers className="h-3.5 w-3.5 text-blue-400" />
            <span>Saved snapshot:</span>
            <code className="rounded bg-blue-950/60 px-1.5 py-0.5 text-blue-200">
              {data?.savedFile || 'server/data/oi-predictions.json'}
            </code>
          </div>
          <div>
            Last updated: <span className="font-semibold text-slate-200">{formatDateTime(data?.fetchedAt)}</span>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-rose-400/35 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {loading && indices.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          Fetching live Option Chain OI &amp; OI Change for NIFTY, BANKNIFTY, and SENSEX...
        </div>
      ) : (
        <>
          {/* 3 Index Prediction Cards */}
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
            {indices.map((item) => {
              const isSelected = activeIndex?.symbol === item.symbol;
              const meta = sentimentMeta(item.oiSentiment);
              const SentIcon = meta.Icon;
              const callTotal = scaleVal(item, item.totalCallOi);
              const putTotal = scaleVal(item, item.totalPutOi);
              const combinedTotal = scaleVal(item, item.totalOi);
              const callChg = scaleVal(item, item.callOiChange);
              const putChg = scaleVal(item, item.putOiChange);
              const totalChg = scaleVal(item, item.totalOiChange);
              const callPct = combinedTotal > 0 ? (callTotal / combinedTotal) * 100 : 50;
              const sup = item.levels?.support || item.spotPrice;
              const res = item.levels?.resistance || item.spotPrice;
              const spotPos = positionPercent(item.spotPrice, sup, res);
              const predPos = positionPercent(item.predictedLevel, sup, res);

              return (
                <article
                  key={item.symbol}
                  onClick={() => setSelectedSymbol(item.symbol)}
                  className={`cursor-pointer rounded-2xl p-5 transition-all ${
                    isSelected
                      ? 'glass-panel-glow ring-1 ring-blue-400/50'
                      : 'glass-panel hover:border-blue-400/35'
                  }`}
                >
                  {/* Card Top Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-extrabold text-white">{item.label}</h3>
                        <span className="rounded border border-slate-600/50 bg-slate-800/70 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
                          {item.exchange}
                        </span>
                        <span className="rounded border border-blue-400/25 bg-blue-500/10 px-2 py-0.5 text-[10px] font-bold text-blue-300">
                          Exp: {item.expiry}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-400">
                        Lot Size: <span className="font-semibold text-slate-200">{item.lotSize}</span> · ATM{' '}
                        <span className="font-semibold text-slate-200 tabular-nums">
                          {formatNumber(item.levels?.atmStrike)}
                        </span>{' '}
                        · Straddle{' '}
                        <span className="font-semibold text-cyan-300 tabular-nums">
                          ±{formatNumber(item.levels?.atmStraddle, 1)}
                        </span>
                      </div>
                    </div>

                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-extrabold ${meta.badge}`}
                    >
                      <SentIcon className="h-3.5 w-3.5" />
                      {meta.label}
                    </span>
                  </div>

                  {/* Spot vs Predicted Level Hero Box */}
                  <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-blue-400/20 bg-gradient-to-br from-blue-950/50 via-[#070e28] to-cyan-950/30 p-3.5">
                    <div>
                      <div className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                        Live Spot Price
                      </div>
                      <div className="mt-1 text-xl font-extrabold text-white tabular-nums">
                        {formatNumber(item.spotPrice, 2)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                        Range {formatNumber(item.levels?.expectedLower, 0)} –{' '}
                        {formatNumber(item.levels?.expectedUpper, 0)}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-[11px] font-semibold tracking-wider text-cyan-300 uppercase">
                        Predicted Level
                      </div>
                      <div className="mt-1 text-xl font-extrabold text-white tabular-nums">
                        {formatNumber(item.predictedLevel, 2)}
                      </div>
                      <div className={`mt-0.5 text-xs font-bold tabular-nums ${meta.moveColor}`}>
                        {formatSignedNumber(item.predictedPointsMove, 2)} pts (
                        {item.predictedPctMove > 0 ? '+' : ''}
                        {item.predictedPctMove}%)
                      </div>
                    </div>
                  </div>

                  {/* Support -> Spot -> Predicted -> Resistance Range Meter */}
                  <div className="mt-3.5">
                    <div className="mb-1 flex items-center justify-between text-[10px] font-semibold text-slate-400 tabular-nums">
                      <span>Sup {formatNumber(sup)}</span>
                      <span className="text-blue-300">Max Pain {formatNumber(item.levels?.maxPain)}</span>
                      <span>Res {formatNumber(res)}</span>
                    </div>
                    <div className="relative h-2.5 rounded-full bg-slate-800/90">
                      <div
                        className="absolute top-0 h-2.5 w-2.5 -translate-x-1/2 rounded-full border border-white bg-slate-300"
                        style={{ left: `${spotPos}%` }}
                        title={`Spot: ${item.spotPrice}`}
                      />
                      <div
                        className="absolute -top-0.5 h-3.5 w-3.5 -translate-x-1/2 rounded-full border-2 border-white bg-cyan-400 shadow-md shadow-cyan-400/50"
                        style={{ left: `${predPos}%` }}
                        title={`Predicted: ${item.predictedLevel}`}
                      />
                    </div>
                  </div>

                  {/* Call vs Put OI + Change Breakdown */}
                  <div className="mt-4 space-y-2.5">
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-rose-300">
                          Calls {callPct.toFixed(1)}%
                        </span>
                        <span className="rounded bg-white/5 px-2 py-0.5 font-extrabold text-white tabular-nums">
                          PCR {item.pcr}
                        </span>
                        <span className="font-semibold text-emerald-300">
                          Puts {(100 - callPct).toFixed(1)}%
                        </span>
                      </div>
                      <div className="flex h-2 overflow-hidden rounded-full bg-slate-800">
                        <div className="bg-rose-500/80" style={{ width: `${callPct}%` }} />
                        <div className="bg-emerald-500/80" style={{ width: `${100 - callPct}%` }} />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 text-xs tabular-nums min-[420px]:grid-cols-3">
                      <div className="min-w-0 rounded-xl border border-rose-400/20 bg-rose-500/[0.06] p-2.5">
                        <div className="text-[10px] font-semibold text-rose-300 uppercase">Call OI</div>
                        <div className="mt-0.5 truncate font-extrabold text-white">
                          {formatNumber(callTotal)}
                        </div>
                        <div
                          className={`mt-0.5 truncate text-[11px] font-bold ${
                            callChg >= 0 ? 'text-rose-300' : 'text-emerald-300'
                          }`}
                        >
                          Chg {formatSignedNumber(callChg)}
                        </div>
                      </div>

                      <div className="min-w-0 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] p-2.5">
                        <div className="text-[10px] font-semibold text-emerald-300 uppercase">Put OI</div>
                        <div className="mt-0.5 truncate font-extrabold text-white">
                          {formatNumber(putTotal)}
                        </div>
                        <div
                          className={`mt-0.5 truncate text-[11px] font-bold ${
                            putChg >= 0 ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          Chg {formatSignedNumber(putChg)}
                        </div>
                      </div>

                      <div className="min-w-0 rounded-xl border border-blue-400/20 bg-blue-500/[0.08] p-2.5">
                        <div className="text-[10px] font-semibold text-blue-300 uppercase">Total OI</div>
                        <div className="mt-0.5 truncate font-extrabold text-white">
                          {formatNumber(combinedTotal)}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] font-bold text-cyan-300">
                          Chg {formatSignedNumber(totalChg)}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Key Walls */}
                  <div className="mt-3 grid grid-cols-1 gap-2 text-[11px] tabular-nums min-[420px]:grid-cols-3">
                    <div className="min-w-0 rounded-lg bg-white/[0.03] px-2.5 py-2">
                      <div className="text-slate-400">Support Wall</div>
                      <div className="truncate font-bold text-emerald-300">
                        {formatNumber(item.levels?.support)}
                      </div>
                      <div className="truncate text-[10px] text-slate-400">
                        Fresh: {formatNumber(item.levels?.freshSupport)}
                      </div>
                    </div>
                    <div className="min-w-0 rounded-lg bg-white/[0.03] px-2.5 py-2">
                      <div className="text-slate-400">Max Pain</div>
                      <div className="truncate font-bold text-amber-300">
                        {formatNumber(item.levels?.maxPain)}
                      </div>
                      <div className="truncate text-[10px] text-slate-400">Pin Zone</div>
                    </div>
                    <div className="min-w-0 rounded-lg bg-white/[0.03] px-2.5 py-2">
                      <div className="text-slate-400">Resistance Wall</div>
                      <div className="truncate font-bold text-rose-300">
                        {formatNumber(item.levels?.resistance)}
                      </div>
                      <div className="truncate text-[10px] text-slate-400">
                        Fresh: {formatNumber(item.levels?.freshResistance)}
                      </div>
                    </div>
                  </div>

                  {/* Reasoning */}
                  <p className="mt-3 rounded-xl border border-blue-400/10 bg-[#050a1b]/80 p-2.5 text-[11px] leading-relaxed text-slate-300">
                    {item.predictionReason}
                  </p>
                </article>
              );
            })}
          </div>

          {/* Near-Spot Strike-wise OI & OI Change Ladder */}
          {activeIndex && (
            <section className="glass-panel rounded-2xl p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-extrabold tracking-wide text-white uppercase">
                    {activeIndex.label} Near-Spot OI &amp; OI Change Strike Ladder ({activeIndex.expiry})
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Values displayed in{' '}
                    <span className="font-semibold text-blue-300">
                      {unitMode === 'qty' ? `Shares Qty (×${activeIndex.lotSize})` : 'Contracts (Lots)'}
                    </span>{' '}
                    · Click any index card above or switch tabs below
                  </p>
                </div>

                <div className="flex items-center gap-1.5 rounded-xl border border-blue-400/15 bg-[#060c22] p-1">
                  {indices.map((idx) => (
                    <button
                      key={idx.symbol}
                      type="button"
                      onClick={() => setSelectedSymbol(idx.symbol)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                        activeIndex.symbol === idx.symbol
                          ? 'btn-electric text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {idx.symbol}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[740px] border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-blue-400/15 text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                      <th className="px-3 py-2.5 text-right text-rose-300">Call OI</th>
                      <th className="px-3 py-2.5 text-right text-rose-300">Call OI Chg</th>
                      <th className="px-3 py-2.5 text-right">Call LTP</th>
                      <th className="px-4 py-2.5 text-center text-white">Strike</th>
                      <th className="px-3 py-2.5 text-left">Put LTP</th>
                      <th className="px-3 py-2.5 text-left text-emerald-300">Put OI Chg</th>
                      <th className="px-3 py-2.5 text-left text-emerald-300">Put OI</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-blue-400/10">
                    {(() => {
                      const rows = activeIndex.nearStrikes || [];
                      const maxSideOi = Math.max(
                        1,
                        ...rows.map((r) =>
                          Math.max(scaleVal(activeIndex, r.ceOi), scaleVal(activeIndex, r.peOi))
                        )
                      );
                      return rows.map((row) => {
                        const ceOi = scaleVal(activeIndex, row.ceOi);
                        const ceChg = scaleVal(activeIndex, row.ceOiChange);
                        const peOi = scaleVal(activeIndex, row.peOi);
                        const peChg = scaleVal(activeIndex, row.peOiChange);
                        const ceBarPct = Math.min(100, (ceOi / maxSideOi) * 100);
                        const peBarPct = Math.min(100, (peOi / maxSideOi) * 100);
                        const isRes = row.strike === activeIndex.levels?.resistance;
                        const isSup = row.strike === activeIndex.levels?.support;
                        const isMaxPain = row.strike === activeIndex.levels?.maxPain;

                        return (
                          <tr
                            key={row.strike}
                            className={
                              row.isAtm
                                ? 'bg-blue-500/15'
                                : 'transition-colors hover:bg-white/[0.03]'
                            }
                          >
                            <td className="relative px-3 py-2 text-right font-semibold text-white">
                              <div
                                className="pointer-events-none absolute inset-y-1 right-0 rounded-l bg-rose-500/15"
                                style={{ width: `${ceBarPct}%` }}
                              />
                              <span className="relative">{formatNumber(ceOi)}</span>
                            </td>
                            <td
                              className={`px-3 py-2 text-right font-semibold ${
                                ceChg >= 0 ? 'text-rose-300' : 'text-emerald-300'
                              }`}
                            >
                              {formatSignedNumber(ceChg)}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-300">
                              {formatNumber(row.ceLtp, 2)}
                            </td>

                            <td className="px-4 py-2 text-center">
                              <div className="inline-flex items-center gap-1.5">
                                <span className="font-extrabold text-white">
                                  {formatNumber(row.strike)}
                                </span>
                                {row.isAtm && (
                                  <span className="rounded bg-blue-500/30 px-1.5 py-0.5 text-[9px] font-bold text-blue-200">
                                    ATM
                                  </span>
                                )}
                                {isRes && (
                                  <span className="rounded bg-rose-500/30 px-1.5 py-0.5 text-[9px] font-bold text-rose-200">
                                    RES
                                  </span>
                                )}
                                {isSup && (
                                  <span className="rounded bg-emerald-500/30 px-1.5 py-0.5 text-[9px] font-bold text-emerald-200">
                                    SUP
                                  </span>
                                )}
                                {isMaxPain && (
                                  <span className="rounded bg-amber-500/30 px-1.5 py-0.5 text-[9px] font-bold text-amber-200">
                                    MP
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-3 py-2 text-left text-slate-300">
                              {formatNumber(row.peLtp, 2)}
                            </td>
                            <td
                              className={`px-3 py-2 text-left font-semibold ${
                                peChg >= 0 ? 'text-emerald-300' : 'text-rose-300'
                              }`}
                            >
                              {formatSignedNumber(peChg)}
                            </td>
                            <td className="relative px-3 py-2 text-left font-semibold text-white">
                              <div
                                className="pointer-events-none absolute inset-y-1 left-0 rounded-r bg-emerald-500/15"
                                style={{ width: `${peBarPct}%` }}
                              />
                              <span className="relative">{formatNumber(peOi)}</span>
                            </td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

