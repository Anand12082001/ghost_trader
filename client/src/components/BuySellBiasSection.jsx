import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Pause,
  Play,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime, formatINR, formatPct, pnlColor } from '../utils/formatters.js';
import { useNseMarketOpen, useOnNseRegularOpen } from '../utils/marketHours.js';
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

function formatUpdatedIst(input) {
  if (!input) return '—';
  const date = typeof input === 'number' ? new Date(input < 1e12 ? input * 1000 : input) : new Date(input);
  if (Number.isNaN(date.getTime())) return String(input);
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
  return `${formatted} IST`;
}

function formatSignedValue(n, decimals = 1) {
  const num = Number(n ?? 0);
  if (!Number.isFinite(num)) return '0';
  const fixed = Number(num.toFixed(decimals));
  const text = Number.isInteger(fixed) ? String(fixed) : fixed.toFixed(decimals).replace(/\.0$/, '');
  return `${fixed > 0 ? '+' : ''}${text}`;
}

function verdictBadgeClass(verdict) {
  if (verdict === 'LONG BIAS') return 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300';
  if (verdict === 'SHORT BIAS') return 'border-rose-500/45 bg-rose-500/20 text-rose-300';
  if (verdict === 'WAIT') return 'border-amber-500/45 bg-amber-500/20 text-amber-200';
  return 'border-slate-600/60 bg-slate-800/70 text-slate-300';
}

function signalBadgeClass(signal) {
  if (signal === 'SELL TARGET' || signal === 'SELL' || signal === 'SHORT BIAS')
    return 'border-rose-500/40 bg-rose-500/20 text-rose-300';
  if (signal === 'SELL STOPLOSS') return 'border-rose-500/30 bg-rose-950/50 text-rose-200';
  if (signal === 'BUY TARGET' || signal === 'BUY' || signal === 'LONG BIAS')
    return 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300';
  if (signal === 'BUY STOPLOSS') return 'border-emerald-500/30 bg-emerald-950/50 text-emerald-200';
  if (signal === 'LOW VOL') return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
  if (signal === 'HIGH VOL') return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
  if (signal === 'WAIT') return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
  if (signal === 'GAP UP') return 'border-cyan-500/35 bg-cyan-500/15 text-cyan-300';
  if (signal === 'GAP DOWN') return 'border-amber-500/35 bg-amber-500/15 text-amber-300';
  return 'border-slate-600/60 bg-slate-800/70 text-slate-300';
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
            FINAL NIFTY BIAS (50% + 50%)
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

export default function BuySellBiasSection({
  compact = false,
  siteKilled = false,
  killSwitch = null,
  onOpenFullBias,
  onBiasUpdated,
}) {
  const [bias, setBias] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [autoSync, setAutoSync] = useState(true);
  const marketOpen = useNseMarketOpen();
  const [indicatorInterval, setIndicatorInterval] = useState(5);
  const [showTable, setShowTable] = useState(false);
  const [filterType, setFilterType] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [otherScoreInput, setOtherScoreInput] = useState(() => {
    try {
      return window.localStorage.getItem('gt_other_setups_score') ?? '';
    } catch {
      return '';
    }
  });
  const upgradedSchemaRef = useRef(false);

  const handleOtherScoreChange = (rawVal) => {
    const cleaned = String(rawVal ?? '').replace(/[^\d.-]/g, '');
    if (cleaned === '' || cleaned === '-' || cleaned === '.' || cleaned === '-.') {
      setOtherScoreInput(cleaned);
      try {
        window.localStorage.setItem('gt_other_setups_score', cleaned);
      } catch {
        // ignore storage restrictions
      }
      return;
    }
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(-50, Math.min(50, parsed));
    const nextStr = String(clamped);
    setOtherScoreInput(nextStr);
    try {
      window.localStorage.setItem('gt_other_setups_score', nextStr);
    } catch {
      // ignore storage restrictions
    }
  };

  const applyServerBias = useCallback(
    (data) => {
      if (!data) return;
      setBias(data);
      onBiasUpdated?.(data?.niftyBias || null);
    },
    [onBiasUpdated]
  );

  const loadBias = useCallback(
    async (refresh = true, intv = indicatorInterval) => {
      const effectiveRefresh = siteKilled ? false : refresh;
      setErrorMsg('');
      try {
        const data = await api.getBias(effectiveRefresh, intv);
        applyServerBias(data);
        if (
          !siteKilled &&
          !upgradedSchemaRef.current &&
          data?.weights?.indicators &&
          data.weights.indicators.schemaVersion !== 2
        ) {
          upgradedSchemaRef.current = true;
          const fresh = await api.syncBias(intv).catch(() => null);
          if (fresh) applyServerBias(fresh);
        }
      } catch (err) {
        setErrorMsg(err.message || 'Unable to compute NIFTY Bias.');
      } finally {
        setLoading(false);
      }
    },
    [indicatorInterval, applyServerBias, siteKilled]
  );

  const handleManualSync = async () => {
    if (siteKilled) return;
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
    loadBias(!siteKilled && marketOpen, indicatorInterval);
  }, [loadBias, indicatorInterval, marketOpen, siteKilled]);

  useEffect(() => {
    if (!autoSync || compact || !marketOpen || siteKilled) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadBias(true, indicatorInterval);
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [autoSync, compact, indicatorInterval, loadBias, marketOpen, siteKilled]);

  useOnNseRegularOpen(() => {
    if (autoSync && !compact && !siteKilled) {
      loadBias(true, indicatorInterval);
    }
  });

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
  const b = bias?.breakdown;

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
              NIFTY BIAS — Weighted Signal Engine (50% + 50%)
            </h2>
            <p className="text-xs text-slate-400">
              50% Excel 50-Stock Bias (÷2) + 50% Live 10 NIFTY Indicators (5% each, incl. EMA Crossover &amp; Gann Box)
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
              !marketOpen
                ? 'border-slate-700 bg-slate-900 text-slate-400'
                : autoSync
                  ? 'border-blue-400/40 bg-blue-500/15 text-cyan-300'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            {!marketOpen ? (
              <>
                <Pause className="h-3 w-3 text-amber-300" />
                Market Closed · Saved
              </>
            ) : autoSync ? (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
                <Pause className="h-3 w-3" />
                Auto (60s)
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

          {/* 2-PART WEIGHTAGE CONSOLE (50% Excel + 50% 10 Indicators) */}
          <div className="mx-auto grid max-w-6xl gap-4 lg:grid-cols-2">
            {/* 1. Excel 50% */}
            <div className="glass-panel rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold tracking-wider text-blue-300 uppercase">
                  1. Excel 50-Stock Bias
                </span>
                <span className="rounded-full border border-blue-400/30 bg-blue-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                  Max 50% Weight
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Raw Excel % divided by 2 ({excelW?.rawSellPct?.toFixed(1) ?? 0}% ÷ 2 &amp;{' '}
                {excelW?.rawBuyPct?.toFixed(1) ?? 0}% ÷ 2)
              </p>

              <div className="mt-3 grid grid-cols-2 gap-3 text-center">
                <div className="flex items-center justify-between rounded-xl border border-cyan-500/25 bg-cyan-950/30 px-3.5 py-2">
                  <span className="text-[10px] font-bold tracking-wider text-cyan-300 uppercase">
                    Gap Up Stocks
                  </span>
                  <span className="text-sm font-extrabold text-cyan-200 tabular-nums">
                    {b?.gapUpCount ?? 0}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-amber-500/25 bg-amber-950/30 px-3.5 py-2">
                  <span className="text-[10px] font-bold tracking-wider text-amber-300 uppercase">
                    Gap Down Stocks
                  </span>
                  <span className="text-sm font-extrabold text-amber-200 tabular-nums">
                    {b?.gapDownCount ?? 0}
                  </span>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 text-center">
                <div className="rounded-xl border border-rose-500/25 bg-rose-950/30 p-3">
                  <div className="text-[10px] font-bold text-rose-300 uppercase">SELL (÷2)</div>
                  <div className="mt-1 text-2xl font-extrabold text-rose-400 tabular-nums">
                    {Number(excelW?.sellPct ?? 0).toFixed(2)}%
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    Raw: {Number(excelW?.rawSellPct ?? 0).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/30 p-3">
                  <div className="text-[10px] font-bold text-emerald-300 uppercase">BUY (÷2)</div>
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
                  Max 50% Weight
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                NIFTY CMP: <strong className="text-white">{formatINR(indW?.livePrice)}</strong> ·{' '}
                {indW?.timeframe || '5m'} ({indW?.candleCount || 0} bars)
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
          </div>

          {/* 10 LIVE TECHNICAL INDICATORS SCORECARD */}
          {Array.isArray(indW?.items) && indW.items.length > 0 && (() => {
            const dashScore = Number(
              indW.score ?? Number((Number(indW.buyPct || 0) - Number(indW.sellPct || 0)).toFixed(2))
            );
            const dashScorePct = Number(indW.scorePct ?? Number(((dashScore / 50) * 100).toFixed(2)));
            const hasOtherScore =
              otherScoreInput.trim() !== '' &&
              otherScoreInput.trim() !== '-' &&
              otherScoreInput.trim() !== '.' &&
              otherScoreInput.trim() !== '-.' &&
              Number.isFinite(Number(otherScoreInput));
            const otherScore = hasOtherScore
              ? Math.max(-50, Math.min(50, Number(otherScoreInput)))
              : 0;
            const combinedScore = Number((dashScore + otherScore).toFixed(2));
            const rawDashVerdict =
              indW.dashboardVerdict ||
              (dashScore >= 20 ? 'LONG BIAS' : dashScore <= -20 ? 'SHORT BIAS' : 'NO TRADE / WAIT');
            const rawCombinedVerdict =
              combinedScore >= 40
                ? 'LONG BIAS'
                : combinedScore <= -40
                  ? 'SHORT BIAS'
                  : 'NO TRADE / WAIT';
            const ntf = indW.noTradeFilters || { active: false, reasons: [], checks: {} };
            const noTradeActive = Boolean(ntf.active);
            const effectiveDashVerdict = noTradeActive ? 'WAIT' : rawDashVerdict;
            const effectiveCombinedVerdict = noTradeActive ? 'WAIT' : rawCombinedVerdict;
            const filterChips = [
              { key: 'adx', label: 'ADX ≥ 20', blocked: Boolean(ntf.checks?.adxBelow20) },
              { key: 'cpr', label: 'Outside CPR', blocked: Boolean(ntf.checks?.insideCpr) },
              { key: 'vwap', label: 'VWAP > 0.1% away', blocked: Boolean(ntf.checks?.nearVwapChop) },
              {
                key: 'window',
                label: 'Outside 9:15–9:30 / 11:30–13:30 IST',
                blocked: Boolean(ntf.checks?.inOpeningChaos || ntf.checks?.inMiddayChop),
              },
              { key: 'eod', label: 'Before 15:00 IST', blocked: Boolean(ntf.checks?.after1500) },
            ];

            return (
              <section className="glass-panel mx-auto max-w-6xl space-y-4 rounded-2xl p-5">
                {/* Header Card */}
                <div className="rounded-2xl border border-blue-400/20 bg-[#050a1c]/90 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-cyan-400 text-white">
                        <Activity className="h-4 w-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-white">
                          10 Live NIFTY 50 Technical Indicators
                        </h3>
                        <p className="text-xs text-slate-400">
                          {indW.timeframe || '5m'} candles · Auto-refresh every 60s · Non-redundant 50% weighted desk
                        </p>
                      </div>
                    </div>
                    <span className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 text-xs font-medium text-slate-300">
                      Updated: {formatUpdatedIst(bias?.syncedAt || new Date())}
                    </span>
                  </div>

                  {/* Header Score Bar + Manual Other Setups Score + Combined Score */}
                  <div className="mt-4 grid gap-3 lg:grid-cols-12">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3 lg:col-span-5">
                      <div>
                        <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                          Dashboard score
                        </div>
                        <div className="mt-0.5 flex items-baseline gap-2">
                          <span
                            className={`text-xl font-extrabold tabular-nums ${
                              dashScore > 0
                                ? 'text-emerald-400'
                                : dashScore < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-200'
                            }`}
                          >
                            {formatSignedValue(dashScore, 1)} / 50
                          </span>
                          <span className="text-xs font-semibold text-cyan-300 tabular-nums">
                            ({formatSignedValue(dashScorePct, 1)}%)
                          </span>
                        </div>
                        <div className="mt-1 text-xs font-semibold text-slate-300 tabular-nums">
                          {indW.buyCount} BUY / {indW.sellCount} SELL / {indW.neutralCount} NEUTRAL
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] font-semibold text-slate-400 uppercase">
                          Dashboard Verdict
                        </div>
                        <span
                          className={`mt-1 inline-block rounded-full border px-3 py-0.5 text-xs font-extrabold ${verdictBadgeClass(
                            effectiveDashVerdict
                          )}`}
                        >
                          {effectiveDashVerdict}
                        </span>
                        {noTradeActive && (
                          <div className="mt-1 text-[10px] text-slate-500">
                            Raw: {rawDashVerdict}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3 lg:col-span-3">
                      <label htmlFor="other-setups-score" className="block w-full">
                        <span className="block text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                          Other setups score (-50 to +50)
                        </span>
                        <input
                          id="other-setups-score"
                          type="number"
                          min={-50}
                          max={50}
                          step="0.5"
                          placeholder="e.g. 25 or -15"
                          value={otherScoreInput}
                          onChange={(e) => handleOtherScoreChange(e.target.value)}
                          className="mt-1.5 w-full rounded-lg border border-blue-500/30 bg-[#040714] px-3 py-1.5 font-mono text-sm font-bold text-cyan-300 placeholder:text-slate-600 focus:border-cyan-400 focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3 lg:col-span-4">
                      <div>
                        <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                          Combined score (-100 to +100)
                        </div>
                        <div className="mt-0.5 text-xl font-extrabold text-white tabular-nums">
                          {hasOtherScore ? (
                            <span
                              className={
                                combinedScore > 0
                                  ? 'text-emerald-400'
                                  : combinedScore < 0
                                    ? 'text-rose-400'
                                    : 'text-slate-200'
                              }
                            >
                              {formatSignedValue(combinedScore, 1)} / 100
                            </span>
                          ) : (
                            <span className="text-sm font-medium text-slate-500">
                              Enter other setups score
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-400">
                          {hasOtherScore
                            ? `${formatSignedValue(dashScore, 1)} dashboard + ${formatSignedValue(
                                otherScore,
                                1
                              )} other`
                            : '≥ +40 LONG BIAS · ≤ -40 SHORT BIAS'}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] font-semibold text-slate-400 uppercase">
                          Combined Verdict
                        </div>
                        <span
                          className={`mt-1 inline-block rounded-full border px-3 py-0.5 text-xs font-extrabold ${verdictBadgeClass(
                            hasOtherScore ? effectiveCombinedVerdict : 'NEUTRAL'
                          )}`}
                        >
                          {hasOtherScore ? effectiveCombinedVerdict : '—'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* No-Trade Filters Banner & Status Pills */}
                  <div
                    className={`mt-3 rounded-xl border px-3.5 py-2.5 ${
                      noTradeActive
                        ? 'border-amber-500/45 bg-amber-950/30'
                        : 'border-emerald-500/25 bg-emerald-950/15'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold">
                        {noTradeActive ? (
                          <>
                            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
                            <span className="text-amber-200">
                              NO-TRADE FILTER ACTIVE (Verdict overridden to WAIT):{' '}
                              <span className="font-semibold text-amber-100">
                                {ntf.reasons.join(' · ')}
                              </span>
                            </span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                            <span className="text-emerald-300">
                              NO-TRADE FILTERS CLEAR ({ntf.istTimeLabel || 'IST'}) — Verdict active
                            </span>
                          </>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {filterChips.map((chip) => (
                          <span
                            key={chip.key}
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                              chip.blocked
                                ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                                : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300/90'
                            }`}
                          >
                            {chip.blocked ? '✕' : '✓'} {chip.label}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 5x2 Grid of Indicator Cards */}
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  {indW.items.map((item) => {
                    const isMissing = item.valueLabel === 'Data unavailable';
                    return (
                      <div
                        key={item.id}
                        className="flex flex-col justify-between rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5 transition hover:border-blue-400/35"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-xs font-bold leading-snug text-white">
                              {item.name}
                            </span>
                            <span
                              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${signalBadgeClass(
                                item.signal
                              )}`}
                            >
                              {item.signal}
                            </span>
                          </div>
                          <div
                            className={`mt-2 font-mono text-sm font-extrabold tabular-nums ${
                              isMissing ? 'text-amber-300/80' : 'text-cyan-300'
                            }`}
                          >
                            {item.valueLabel}
                          </div>
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2 text-[10px] text-slate-400">
                          <span className="truncate" title={item.ruleSummary}>
                            {item.ruleSummary}
                          </span>
                          <span className="shrink-0 font-mono font-bold text-slate-300">
                            {item.weightPct ?? 5}%
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })()}

          {/* NIFTY OPTION HEDGING STRATEGY */}
          <NiftyHedgePanel
            indicatorInterval={indicatorInterval}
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
