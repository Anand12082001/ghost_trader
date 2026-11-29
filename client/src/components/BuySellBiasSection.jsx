import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Sliders,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime, formatINR, formatPct, pnlColor } from '../utils/formatters.js';
import NiftyHedgePanel from './NiftyHedgePanel.jsx';

export function BiasGaugeMeter({ label, percentage, variant = 'buy', size = 'lg' }) {
  const uid = useId();
  const clamped = Math.max(0, Math.min(100, Number(percentage ?? 0)));
  const isSell = variant === 'sell';

  const cx = 120;
  const cy = 116;
  const r = 84;
  const arcLen = Math.PI * r;
  const dashOffset = arcLen * (1 - clamped / 100);
  const theta = Math.PI * (1 - clamped / 100);
  const dotX = cx + r * Math.cos(theta);
  const dotY = cy - r * Math.sin(theta);

  const gradId = `meter-grad-${variant}-${uid}`;
  const glowColor = isSell ? 'rgba(244, 63, 94, 0.55)' : 'rgba(16, 185, 129, 0.55)';
  const textColor = isSell ? 'text-rose-400' : 'text-emerald-400';
  const badgeStyle = isSell
    ? 'border-rose-500/35 bg-rose-500/15 text-rose-300'
    : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300';
  const cardBorder = isSell
    ? 'border-rose-500/20 bg-gradient-to-b from-rose-950/20 to-[#050a1c]/90 hover:border-rose-400/40'
    : 'border-emerald-500/20 bg-gradient-to-b from-emerald-950/20 to-[#050a1c]/90 hover:border-emerald-400/40';

  const Icon = isSell ? TrendingDown : TrendingUp;
  const ticks = [0, 25, 50, 75, 100];
  const svgHeightClass = size === 'sm' ? 'h-32' : 'h-44 sm:h-48';

  return (
    <div
      className={`relative flex flex-col items-center rounded-2xl border p-4 transition ${cardBorder} ${
        size === 'lg' ? 'sm:p-6' : 'p-3.5'
      }`}
    >
      <div
        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold tracking-wider uppercase ${badgeStyle}`}
      >
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>

      <div className="relative mt-2 w-full max-w-[260px]">
        <svg viewBox="0 0 240 142" className={`w-full overflow-visible ${svgHeightClass}`}>
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
              {isSell ? (
                <>
                  <stop offset="0%" stopColor="#fb7185" />
                  <stop offset="55%" stopColor="#f43f5e" />
                  <stop offset="100%" stopColor="#e11d48" />
                </>
              ) : (
                <>
                  <stop offset="0%" stopColor="#34d399" />
                  <stop offset="55%" stopColor="#10b981" />
                  <stop offset="100%" stopColor="#22d3ee" />
                </>
              )}
            </linearGradient>
          </defs>

          {ticks.map((t) => {
            const a = Math.PI * (1 - t / 100);
            const x1 = cx + (r + 10) * Math.cos(a);
            const y1 = cy - (r + 10) * Math.sin(a);
            const x2 = cx + (r + 16) * Math.cos(a);
            const y2 = cy - (r + 16) * Math.sin(a);
            const lx = cx + (r + 25) * Math.cos(a);
            const ly = cy - (r + 25) * Math.sin(a) + 3;
            return (
              <g key={t}>
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="rgba(148, 163, 184, 0.35)"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                {size === 'lg' && (
                  <text
                    x={lx}
                    y={ly}
                    textAnchor="middle"
                    fill="#64748b"
                    fontSize="9"
                    fontWeight="600"
                  >
                    {t}
                  </text>
                )}
              </g>
            );
          })}

          <path
            d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
            fill="none"
            stroke="rgba(30, 41, 59, 0.9)"
            strokeWidth="14"
            strokeLinecap="round"
          />

          <path
            d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={arcLen}
            strokeDashoffset={dashOffset}
            style={{
              filter: `drop-shadow(0 0 10px ${glowColor})`,
              transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          />

          <circle
            cx={dotX}
            cy={dotY}
            r="6.5"
            fill="#040714"
            stroke={isSell ? '#fb7185' : '#34d399'}
            strokeWidth="3.5"
            style={{
              filter: `drop-shadow(0 0 8px ${glowColor})`,
              transition: 'all 600ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          />

          <text
            x={cx}
            y={cy - 14}
            textAnchor="middle"
            className="tabular-nums"
            fill={isSell ? '#fb7185' : '#34d399'}
            fontSize={size === 'sm' ? '30' : '34'}
            fontWeight="800"
          >
            {clamped.toFixed(1)}%
          </text>
          <text
            x={cx}
            y={cy + 6}
            textAnchor="middle"
            fill="#94a3b8"
            fontSize="10"
            fontWeight="600"
            letterSpacing="1.2"
          >
            {isSell ? 'FINAL SELL METER' : 'FINAL BUY METER'}
          </text>
        </svg>
      </div>

      <div className="mt-1 flex w-full max-w-[220px] justify-between text-[11px] font-medium text-slate-500 tabular-nums">
        <span>0%</span>
        <span className={textColor}>{clamped.toFixed(1)}%</span>
        <span>100%</span>
      </div>
    </div>
  );
}

function signalBadgeClass(signal) {
  if (signal === 'SELL TARGET' || signal === 'SELL')
    return 'border-rose-500/40 bg-rose-500/20 text-rose-300';
  if (signal === 'SELL STOPLOSS') return 'border-rose-500/30 bg-rose-950/50 text-rose-200';
  if (signal === 'BUY TARGET' || signal === 'BUY')
    return 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300';
  if (signal === 'BUY STOPLOSS') return 'border-emerald-500/30 bg-emerald-950/50 text-emerald-200';
  if (signal === 'GAP UP') return 'border-cyan-500/35 bg-cyan-500/15 text-cyan-300';
  if (signal === 'GAP DOWN') return 'border-amber-500/35 bg-amber-500/15 text-amber-300';
  return 'border-slate-700 bg-slate-800/60 text-slate-400';
}

function NiftyBiasCard({ biasData, source }) {
  if (!biasData) return null;

  const sellPct = Number(biasData.sellPct ?? 0);
  const buyPct = Number(biasData.buyPct ?? 0);

  const domBadge =
    biasData.dominant === 'BUY'
      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
      : biasData.dominant === 'SELL'
        ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
        : 'border-blue-400/30 bg-blue-500/10 text-blue-300';

  const domText =
    biasData.dominant === 'BUY'
      ? `BUY Leads (+${biasData.leadPct.toFixed(1)}%)`
      : biasData.dominant === 'SELL'
        ? `SELL Leads (+${biasData.leadPct.toFixed(1)}%)`
        : 'Balanced';

  return (
    <div className="glass-panel-glow mx-auto max-w-4xl overflow-hidden rounded-3xl">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-400/15 bg-[#050a1c]/90 px-6 py-4">
        <div className="flex items-center gap-2.5">
          <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
          <span className="text-sm font-extrabold tracking-wider text-white uppercase">
            FINAL NIFTY BIAS (25% + 50% + 25%)
          </span>
          <span className="rounded-md border border-blue-400/20 bg-blue-500/10 px-2 py-0.5 text-[10px] font-semibold text-blue-300">
            {source === 'groww_api' ? 'MONEY Live Data' : 'Live NSE Weighted'}
          </span>
        </div>
        <span className={`rounded-full border px-3 py-0.5 text-[11px] font-semibold ${domBadge}`}>
          {domText}
        </span>
      </div>

      <div className="grid gap-5 p-5 sm:grid-cols-2 sm:p-6">
        <BiasGaugeMeter label="SELL BIAS" percentage={sellPct} variant="sell" size="lg" />
        <BiasGaugeMeter label="BUY BIAS" percentage={buyPct} variant="buy" size="lg" />
      </div>
    </div>
  );
}

function clampManualInput(val) {
  if (val === '' || val === null || val === undefined) return 0;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  if (num > 25) return 25;
  return Number(num.toFixed(2));
}

export default function BuySellBiasSection({
  compact = false,
  onOpenFullBias,
  onBiasUpdated,
}) {
  const [bias, setBias] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [autoSync, setAutoSync] = useState(true);
  const [indicatorInterval, setIndicatorInterval] = useState(15);
  const [manualSellInput, setManualSellInput] = useState('0');
  const [manualBuyInput, setManualBuyInput] = useState('0');
  const [savingManual, setSavingManual] = useState(false);
  const [showTable, setShowTable] = useState(false);
  const [filterType, setFilterType] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const manualSaveTimerRef = useRef(null);

  const applyServerBias = useCallback(
    (data) => {
      setBias(data);
      if (data?.weights?.manual) {
        setManualSellInput(String(data.weights.manual.sellPct ?? 0));
        setManualBuyInput(String(data.weights.manual.buyPct ?? 0));
      }
      onBiasUpdated?.(data?.niftyBias || null);
    },
    [onBiasUpdated]
  );

  const loadBias = useCallback(
    async (refresh = true, intv = indicatorInterval) => {
      setErrorMsg('');
      try {
        const data = await api.getBias(refresh, intv);
        applyServerBias(data);
      } catch (err) {
        setErrorMsg(err.message || 'Unable to compute NIFTY Bias.');
      } finally {
        setLoading(false);
      }
    },
    [indicatorInterval, applyServerBias]
  );

  const handleManualSync = async () => {
    setSyncing(true);
    setErrorMsg('');
    try {
      const data = await api.syncBias(indicatorInterval);
      applyServerBias(data);
    } catch (err) {
      setErrorMsg(err.message || 'Live stock refresh failed.');
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    loadBias(true, indicatorInterval);
  }, [loadBias, indicatorInterval]);

  useEffect(() => {
    if (!autoSync || compact) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadBias(true, indicatorInterval);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [autoSync, compact, indicatorInterval, loadBias]);

  const scheduleManualSave = useCallback(
    (nextSellStr, nextBuyStr) => {
      const sellVal = clampManualInput(nextSellStr);
      const buyVal = clampManualInput(nextBuyStr);

      // Recompute final output instantaneously in UI state
      setBias((prev) => {
        if (!prev?.weights) return prev;
        const excelSell = Number(prev.weights.excel?.sellPct ?? 0);
        const excelBuy = Number(prev.weights.excel?.buyPct ?? 0);
        const indSell = Number(prev.weights.indicators?.sellPct ?? 0);
        const indBuy = Number(prev.weights.indicators?.buyPct ?? 0);

        const finalSell = Number(Math.min(100, excelSell + indSell + sellVal).toFixed(2));
        const finalBuy = Number(Math.min(100, excelBuy + indBuy + buyVal).toFixed(2));
        const diff = Number((finalBuy - finalSell).toFixed(2));
        const dominant =
          Math.abs(diff) < 0.01 ? 'BALANCED' : finalBuy > finalSell ? 'BUY' : 'SELL';

        const nextNiftyBias = {
          sellPct: finalSell,
          buyPct: finalBuy,
          dominant,
          leadPct: Number(Math.abs(diff).toFixed(2)),
        };
        onBiasUpdated?.(nextNiftyBias);

        return {
          ...prev,
          niftyBias: nextNiftyBias,
          weights: {
            ...prev.weights,
            manual: {
              ...prev.weights.manual,
              sellPct: sellVal,
              buyPct: buyVal,
            },
          },
        };
      });

      if (manualSaveTimerRef.current) clearTimeout(manualSaveTimerRef.current);
      manualSaveTimerRef.current = setTimeout(async () => {
        setSavingManual(true);
        try {
          const updated = await api.saveManualBias({
            manualSell: sellVal,
            manualBuy: buyVal,
          });
          setBias(updated);
          onBiasUpdated?.(updated?.niftyBias || null);
        } catch {
          // Non-blocking save retry
        } finally {
          setSavingManual(false);
        }
      }, 250);
    },
    [onBiasUpdated]
  );

  const handleManualSellChange = (e) => {
    const raw = e.target.value;
    if (raw === '') {
      setManualSellInput('');
      scheduleManualSave('0', manualBuyInput);
      return;
    }
    const num = Number(raw);
    if (Number.isNaN(num)) return;
    const bounded = num > 25 ? '25' : num < 0 ? '0' : raw;
    setManualSellInput(bounded);
    scheduleManualSave(bounded, manualBuyInput);
  };

  const handleManualBuyChange = (e) => {
    const raw = e.target.value;
    if (raw === '') {
      setManualBuyInput('');
      scheduleManualSave(manualSellInput, '0');
      return;
    }
    const num = Number(raw);
    if (Number.isNaN(num)) return;
    const bounded = num > 25 ? '25' : num < 0 ? '0' : raw;
    setManualBuyInput(bounded);
    scheduleManualSave(manualSellInput, bounded);
  };

  const handleResetManual = () => {
    setManualSellInput('0');
    setManualBuyInput('0');
    scheduleManualSave('0', '0');
  };

  const filteredStocks = useMemo(() => {
    const list = bias?.stocks || [];
    const q = searchQuery.trim().toUpperCase();
    return list.filter((s) => {
      if (q && !s.symbol.includes(q)) return false;
      if (filterType === 'SELL') return s.isSellEntry;
      if (filterType === 'BUY') return s.isBuyEntry;
      if (filterType === 'GAP_UP') return s.isGapUp;
      if (filterType === 'GAP_DOWN') return s.isGapDown;
      return true;
    });
  }, [bias?.stocks, filterType, searchQuery]);

  if (compact) {
    return (
      <section className="glass-panel rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-[0_0_16px_rgba(37,99,235,0.45)]">
              <Scale className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">NIFTY BIAS (Weighted Output)</h3>
              <p className="text-xs text-slate-400">
                {bias?.syncedAt ? `Computed ${formatDateTime(bias.syncedAt)}` : 'Computing live bias...'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleManualSync}
              disabled={syncing}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-400/20 bg-white/5 px-2.5 py-1 text-xs text-slate-200 hover:bg-white/10 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${syncing ? 'animate-spin' : ''}`} />
              Sync
            </button>
            {onOpenFullBias && (
              <button
                type="button"
                onClick={onOpenFullBias}
                className="btn-electric rounded-lg px-3 py-1 text-xs font-bold text-white"
              >
                Open NIFTY Bias
              </button>
            )}
          </div>
        </div>

        {loading && !bias ? (
          <div className="py-6 text-center text-xs text-slate-400">Computing live NIFTY Bias...</div>
        ) : (
          <NiftyBiasCard biasData={bias?.niftyBias} source={bias?.source} />
        )}
      </section>
    );
  }

  const excelW = bias?.weights?.excel;
  const indW = bias?.weights?.indicators;
  const manualW = bias?.weights?.manual;
  const b = bias?.breakdown;
  const manualSum = Number(manualW?.sellPct ?? 0) + Number(manualW?.buyPct ?? 0);

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-[0_0_22px_rgba(37,99,235,0.5)]">
            <Scale className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-white">
              NIFTY BIAS — Weighted Signal Engine (25% + 50% + 25%)
            </h2>
            <p className="text-xs text-slate-400">
              25% Excel 50-Stock Bias + 50% Live 10 NIFTY Indicators (5% each) + 25% Manual Value
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1 text-xs">
            {[5, 15].map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setIndicatorInterval(tf)}
                className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                  indicatorInterval === tf ? 'btn-electric text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {tf}m TF
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setAutoSync((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              autoSync
                ? 'border-blue-400/40 bg-blue-500/15 text-cyan-300'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            {autoSync ? (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
                <Pause className="h-3 w-3" />
                Auto (15s)
              </>
            ) : (
              <>
                <Play className="h-3 w-3" />
                Paused
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleManualSync}
            disabled={syncing}
            className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Calculating...' : 'Recalculate Live'}
          </button>
        </div>
      </div>

      {bias?.growwNotice && (
        <div className="flex items-start gap-2.5 rounded-xl border border-blue-400/25 bg-blue-500/10 px-4 py-2.5 text-xs text-blue-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
          <div>{bias.growwNotice}</div>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {loading && !bias ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          Fetching 50 stocks + 10 NIFTY live indicators...
        </div>
      ) : (
        <>
          {/* FINAL OUTPUT METERS */}
          <NiftyBiasCard biasData={bias?.niftyBias} source={bias?.source} />

          {/* 3-PART WEIGHTAGE CONSOLE (25% + 50% + 25%) */}
          <div className="mx-auto grid max-w-6xl gap-4 lg:grid-cols-3">
            {/* 1. Excel 25% */}
            <div className="glass-panel rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold tracking-wider text-blue-300 uppercase">
                  1. Excel 50-Stock Bias
                </span>
                <span className="rounded-full border border-blue-400/30 bg-blue-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                  Max 25% Weight
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Raw Excel % divided by 4 ({excelW?.rawSellPct?.toFixed(1) ?? 0}% ÷ 4 &amp;{' '}
                {excelW?.rawBuyPct?.toFixed(1) ?? 0}% ÷ 4)
              </p>

              <div className="mt-4 grid grid-cols-2 gap-3 text-center">
                <div className="rounded-xl border border-rose-500/25 bg-rose-950/30 p-3">
                  <div className="text-[10px] font-bold text-rose-300 uppercase">SELL (÷4)</div>
                  <div className="mt-1 text-2xl font-extrabold text-rose-400 tabular-nums">
                    {Number(excelW?.sellPct ?? 0).toFixed(2)}%
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    Raw: {Number(excelW?.rawSellPct ?? 0).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/30 p-3">
                  <div className="text-[10px] font-bold text-emerald-300 uppercase">BUY (÷4)</div>
                  <div className="mt-1 text-2xl font-extrabold text-emerald-400 tabular-nums">
                    {Number(excelW?.buyPct ?? 0).toFixed(2)}%
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    Raw: {Number(excelW?.rawBuyPct ?? 0).toFixed(1)}%
                  </div>
                </div>
              </div>
            </div>

            {/* 2. 10 Technical Indicators 50% */}
            <div className="glass-panel rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold tracking-wider text-blue-300 uppercase">
                  2. 10 NIFTY Indicators
                </span>
                <span className="rounded-full border border-blue-400/30 bg-blue-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                  Max 50% Weight (5% ea)
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                NIFTY CMP: <strong className="text-white">{formatINR(indW?.livePrice)}</strong> ·{' '}
                {indW?.timeframe || '15m'} ({indW?.candleCount || 0} bars)
              </p>

              <div className="mt-4 grid grid-cols-2 gap-3 text-center">
                <div className="rounded-xl border border-rose-500/25 bg-rose-950/30 p-3">
                  <div className="text-[10px] font-bold text-rose-300 uppercase">SELL SIGNALS</div>
                  <div className="mt-1 text-2xl font-extrabold text-rose-400 tabular-nums">
                    {Number(indW?.sellPct ?? 0).toFixed(1)}%
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    {indW?.sellCount ?? 0} of 10 indicators
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/30 p-3">
                  <div className="text-[10px] font-bold text-emerald-300 uppercase">BUY SIGNALS</div>
                  <div className="mt-1 text-2xl font-extrabold text-emerald-400 tabular-nums">
                    {Number(indW?.buyPct ?? 0).toFixed(1)}%
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    {indW?.buyCount ?? 0} of 10 indicators
                  </div>
                </div>
              </div>
            </div>

            {/* 3. Manual Input 25% */}
            <div className="glass-panel-glow rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-cyan-300 uppercase">
                  <Sliders className="h-3.5 w-3.5" />
                  3. Manual Value Input
                </span>
                <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-200">
                  Max 25% Each
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Enter values up to 25 for Sell &amp; Buy ({savingManual ? 'Saving...' : 'Live saved'})
              </p>

              <div className="mt-4 grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[10px] font-bold tracking-wider text-rose-300 uppercase">
                    Manual SELL (0–25)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="0"
                      max="25"
                      step="0.5"
                      value={manualSellInput}
                      onChange={handleManualSellChange}
                      className="w-full rounded-xl border border-rose-500/35 bg-[#050a1c] px-3 py-2.5 pr-7 font-mono text-base font-bold text-rose-300 focus:border-rose-400 focus:outline-none tabular-nums"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-3 text-xs font-bold text-rose-400/70">
                      %
                    </span>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[10px] font-bold tracking-wider text-emerald-300 uppercase">
                    Manual BUY (0–25)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="0"
                      max="25"
                      step="0.5"
                      value={manualBuyInput}
                      onChange={handleManualBuyChange}
                      className="w-full rounded-xl border border-emerald-500/35 bg-[#050a1c] px-3 py-2.5 pr-7 font-mono text-base font-bold text-emerald-300 focus:border-emerald-400 focus:outline-none tabular-nums"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-3 text-xs font-bold text-emerald-400/70">
                      %
                    </span>
                  </div>
                </div>
              </div>

              <div className="mt-2.5 flex items-center justify-between text-[11px]">
                <span className={manualSum > 25 ? 'text-amber-300' : 'text-slate-400'}>
                  Combined Manual: {manualSum.toFixed(1)}% {manualSum > 25 ? '(> 25%)' : '/ 25%'}
                </span>
                <button
                  type="button"
                  onClick={handleResetManual}
                  className="inline-flex items-center gap-1 text-slate-400 hover:text-white"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
              </div>
            </div>
          </div>

          {/* 10 LIVE TECHNICAL INDICATORS SCORECARD */}
          {Array.isArray(indW?.items) && indW.items.length > 0 && (
            <section className="glass-panel mx-auto max-w-6xl rounded-2xl p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-cyan-400 text-white">
                    <Activity className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      10 Live NIFTY 50 Technical Indicators (5% Weight Each)
                    </h3>
                    <p className="text-xs text-slate-400">
                      Auto-calculated from live {indW.timeframe} NIFTY candles · {indW.buyCount} BUY (
                      {indW.buyPct}%) · {indW.sellCount} SELL ({indW.sellPct}%) · {indW.neutralCount}{' '}
                      Neutral
                    </p>
                  </div>
                </div>
                {bias?.syncedAt && (
                  <span className="text-xs text-slate-400">
                    Updated: {formatDateTime(bias.syncedAt)}
                  </span>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                {indW.items.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5 transition hover:border-blue-400/35"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-white">{item.name}</span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${signalBadgeClass(
                          item.signal
                        )}`}
                      >
                        {item.signal}
                      </span>
                    </div>
                    <div className="mt-2 font-mono text-sm font-extrabold text-cyan-300 tabular-nums">
                      {item.valueLabel}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                      <span>{item.ruleSummary}</span>
                      <span className="font-semibold text-slate-300">
                        {item.signal === 'NEUTRAL' ? '0%' : '+5%'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* NIFTY OPTION HEDGING STRATEGY */}
          <NiftyHedgePanel
            indicatorInterval={indicatorInterval}
            manualSell={manualW?.sellPct ?? clampManualInput(manualSellInput)}
            manualBuy={manualW?.buyPct ?? clampManualInput(manualBuyInput)}
            biasSyncKey={`${bias?.syncedAt || ''}-${bias?.niftyBias?.sellPct ?? 0}-${bias?.niftyBias?.buyPct ?? 0}`}
          />

          {/* Persistence Strip */}
          {bias && (
            <div className="glass-panel mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs text-slate-300">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>
                  Saved locally in{' '}
                  <code className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-cyan-300">
                    {bias.savedFile}
                  </code>
                </span>
              </div>
              {b && (
                <span className="text-slate-400 tabular-nums">
                  Excel Breakdown: {b.sellCount}/{b.totalStocks} Sell ({b.sellTarget} Tgt ·{' '}
                  {b.sellStoploss} SL) · {b.buyCount}/{b.totalStocks} Buy ({b.buyTarget} Tgt ·{' '}
                  {b.buyStoploss} SL) · {b.gapUpCount} Gap Up · {b.gapDownCount} Gap Down
                </span>
              )}
            </div>
          )}

          {/* Collapsible 50-Stock Excel Calculation Sheet Table */}
          {Array.isArray(bias?.stocks) && bias.stocks.length > 0 && (
            <div className="glass-panel mx-auto max-w-6xl overflow-hidden rounded-2xl">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 px-5 py-4">
                <button
                  type="button"
                  onClick={() => setShowTable((v) => !v)}
                  className="flex items-center gap-2 text-left"
                >
                  <Calculator className="h-4 w-4 text-cyan-300" />
                  <span className="text-sm font-bold text-white">
                    Live 50-Stock Excel Calculation Table ({filteredStocks.length})
                  </span>
                  {showTable ? (
                    <ChevronUp className="h-4 w-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-slate-400" />
                  )}
                </button>

                {showTable && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-wrap gap-1 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1 text-[11px]">
                      {[
                        { id: 'ALL', label: `All (${bias.stocks.length})` },
                        { id: 'SELL', label: `Sell (${b?.sellCount ?? 0})` },
                        { id: 'BUY', label: `Buy (${b?.buyCount ?? 0})` },
                        { id: 'GAP_UP', label: `Gap Up (${b?.gapUpCount ?? 0})` },
                        { id: 'GAP_DOWN', label: `Gap Down (${b?.gapDownCount ?? 0})` },
                      ].map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setFilterType(tab.id)}
                          className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                            filterType === tab.id
                              ? 'btn-electric text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Filter symbol..."
                        className="w-36 rounded-xl border border-blue-400/20 bg-[#050a1c] py-1.5 pl-8 pr-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-400 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              {showTable && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#050a1c]/90 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                      <tr>
                        <th className="px-4 py-3">Symbol</th>
                        <th className="px-4 py-3 text-right">LTP</th>
                        <th className="px-4 py-3 text-right">% Chg</th>
                        <th className="px-4 py-3 text-right">Open</th>
                        <th className="px-4 py-3 text-right">High</th>
                        <th className="px-4 py-3 text-right">Low</th>
                        <th className="px-4 py-3 text-right">Prev Close</th>
                        <th className="px-4 py-3 text-right">0.50% Tgt</th>
                        <th className="px-4 py-3 text-right">PC - Low</th>
                        <th className="px-4 py-3 text-right">High - PC</th>
                        <th className="px-4 py-3 text-right">Excel Signal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-blue-400/10 tabular-nums">
                      {filteredStocks.map((row) => (
                        <tr key={row.symbol} className="transition hover:bg-blue-500/5">
                          <td className="px-4 py-2.5 font-bold text-white">{row.symbol}</td>
                          <td className="px-4 py-2.5 text-right font-semibold text-slate-100">
                            {formatINR(row.ltp)}
                          </td>
                          <td className={`px-4 py-2.5 text-right font-semibold ${pnlColor(row.pctChange)}`}>
                            {formatPct(row.pctChange)}
                          </td>
                          <td className="px-4 py-2.5 text-right text-slate-300">{formatINR(row.open)}</td>
                          <td className="px-4 py-2.5 text-right text-slate-300">{formatINR(row.high)}</td>
                          <td className="px-4 py-2.5 text-right text-slate-300">{formatINR(row.low)}</td>
                          <td className="px-4 py-2.5 text-right text-slate-300">{formatINR(row.prevClose)}</td>
                          <td className="px-4 py-2.5 text-right text-cyan-300">{formatINR(row.halfPctThreshold)}</td>
                          <td
                            className={`px-4 py-2.5 text-right ${
                              row.sellMove >= row.halfPctThreshold
                                ? 'font-semibold text-rose-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {row.sellMove.toFixed(2)}
                          </td>
                          <td
                            className={`px-4 py-2.5 text-right ${
                              row.buyMove >= row.halfPctThreshold
                                ? 'font-semibold text-emerald-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {row.buyMove.toFixed(2)}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <span
                              className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${signalBadgeClass(
                                row.signal
                              )}`}
                            >
                              {row.signal}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
