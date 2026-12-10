import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Bot,
  CandlestickChart,
  CheckCircle2,
  Clock,
  Compass,
  Grid3x3,
  Layers,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime, formatINR, formatNumber, formatPct, pnlColor } from '../utils/formatters.js';
import { useNseMarketOpen } from '../utils/marketHours.js';
import SmcIndicatorStrip from './SmcIndicatorStrip.jsx';

function directionStyle(direction) {
  const d = String(direction || '').toUpperCase();
  if (d.includes('SELL') || d.includes('BEAR') || d === 'PE') {
    return {
      badge: 'border-rose-400/40 bg-rose-500/20 text-rose-300',
      border: 'border-rose-400/25',
      Icon: TrendingDown,
    };
  }
  if (d.includes('BUY') || d.includes('BULL') || d === 'CE') {
    return {
      badge: 'border-emerald-400/40 bg-emerald-500/20 text-emerald-300',
      border: 'border-emerald-400/25',
      Icon: TrendingUp,
    };
  }
  return {
    badge: 'border-amber-400/40 bg-amber-500/20 text-amber-300',
    border: 'border-amber-400/25',
    Icon: Activity,
  };
}

function trackingStatusStyle(status) {
  const s = String(status || 'ACTIVE').toUpperCase();
  if (s === 'TARGET 2 HIT') {
    return {
      cls: 'border-emerald-300/60 bg-emerald-500/25 text-emerald-200',
      Icon: CheckCircle2,
    };
  }
  if (s === 'TARGET 1 HIT') {
    return {
      cls: 'border-teal-400/50 bg-teal-500/20 text-teal-200',
      Icon: CheckCircle2,
    };
  }
  if (s === 'TRAIL SL AT COST HIT') {
    return {
      cls: 'border-cyan-400/50 bg-cyan-500/20 text-cyan-200',
      Icon: ShieldCheck,
    };
  }
  if (s === 'STOPLOSS HIT' || s === 'IMMEDIATE EXIT') {
    return {
      cls: 'border-rose-400/50 bg-rose-500/20 text-rose-200',
      Icon: ShieldAlert,
    };
  }
  if (s === 'PENDING ENTRY') {
    return {
      cls: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
      Icon: Clock,
    };
  }
  if (s === 'EXPIRED' || s === 'NOT TRIGGERED' || s === 'EOD CLOSED') {
    return {
      cls: 'border-slate-500/50 bg-slate-500/20 text-slate-300',
      Icon: AlertCircle,
    };
  }
  return {
    cls: 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200',
    Icon: Activity,
  };
}

function formatRemainingWindow(validUntilIso, nowMs) {
  if (!validUntilIso) return null;
  const target = Date.parse(validUntilIso);
  if (!Number.isFinite(target)) return null;
  const remSec = Math.max(0, Math.floor((target - nowMs) / 1000));
  if (remSec <= 0) return 'Window Ended';
  const m = Math.floor(remSec / 60);
  const s = remSec % 60;
  return `${m}:${String(s).padStart(2, '0')} left`;
}

function ClientSizingStrip({ capital, riskPct, item, isFuture = false }) {
  const cap = Number(capital);
  const pct = Number(riskPct);
  const rpu = Number(item?.riskPerUnitInr || 0);
  const lot = Math.max(1, Number(item?.lotSize || 1));
  if (!(cap > 0) || !(pct > 0) || !(rpu > 0)) return null;
  const maxRisk = (cap * pct) / 100;
  const perLotRisk = rpu * lot;
  const count = lot > 1 ? Math.floor(maxRisk / perLotRisk) : Math.floor(maxRisk / rpu);
  const totalRiskInr = lot > 1 ? count * perLotRisk : count * rpu;
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-400/20 bg-blue-500/[0.07] px-3 py-1.5 text-[11px] tabular-nums">
      <span className="text-slate-300">
        Est. Risk:{' '}
        <strong className="text-rose-200">
          {lot > 1 ? `₹${formatNumber(perLotRisk, 0)} / lot` : `₹${formatNumber(rpu, 2)} / share`}
        </strong>
        {isFuture && item?.marginRequiredInr ? (
          <span className="ml-2 text-slate-400">
            · Est. Margin <strong className="text-slate-200">{formatINR(item.marginRequiredInr)}</strong>
          </span>
        ) : null}
      </span>
      <span className="font-bold text-cyan-200">
        Size ({pct}% of ₹{formatNumber(cap, 0)}):{' '}
        <strong className="text-white">
          {count} {lot > 1 ? `lot${count === 1 ? '' : 's'} (${count * lot} qty)` : 'shares'}
        </strong>{' '}
        (Risk {formatINR(totalRiskInr)})
      </span>
    </div>
  );
}

function AdvancedTelemetryExpander({ item }) {
  const hasTimeline = Array.isArray(item?.statusHistory) && item.statusHistory.length > 0;
  const factors = item?.scoreSnapshot?.factors;
  if (!item?.smc?.available && !hasTimeline && !factors) return null;
  return (
    <details className="mt-2.5 rounded-xl border border-white/10 bg-[#050919]/80 px-3 py-2 text-[11px]">
      <summary className="cursor-pointer font-bold text-cyan-300 select-none hover:text-cyan-200">
        Advanced Details · Score Breakdown, SMC &amp; Timeline
        {item?.scoreSnapshot?.scoreBucket ? ` (${item.scoreSnapshot.scoreBucket})` : ''}
      </summary>
      <div className="mt-2 space-y-2 border-t border-white/10 pt-2">
        {factors && (
          <div className="flex flex-wrap gap-1.5 text-[10px] tabular-nums">
            {Object.entries(factors).map(([k, v]) => (
              <span key={k} className="rounded bg-white/5 px-2 py-0.5 text-slate-300">
                {k}: <b className={v >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{v}</b>
              </span>
            ))}
          </div>
        )}
        <SmcIndicatorStrip smc={item.smc} />
        {hasTimeline && (
          <div className="space-y-1 text-[10px] text-slate-300">
            {item.statusHistory.slice(-4).map((ev, idx) => (
              <div key={idx} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <b className="text-cyan-200">{ev.to}</b> · {ev.note}
                </span>
                <span className="text-slate-400 tabular-nums">{ev.ist}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

function CallTimingStrip({ item, nowMs = Date.now() }) {
  if (!item?.generatedTimeIst && !item?.trackingStatus) return null;
  const stMeta = trackingStatusStyle(item.trackingStatus);
  const StIcon = stMeta.Icon;
  const countdown =
    item.trackingStatus === 'PENDING ENTRY' ? formatRemainingWindow(item.validUntil, nowMs) : null;

  return (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#050919]/95 px-3 py-1.5 text-[11px] tabular-nums">
      <div className="flex flex-wrap items-center gap-2 text-slate-300">
        <span className="inline-flex items-center gap-1 text-cyan-300">
          <Clock className="h-3 w-3" />
          Generated: <b>{item.generatedTimeIst || 'Live'}</b>
        </span>
        {countdown && (
          <span className="rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
            {countdown}
          </span>
        )}
        {item.completedTimeIst && (
          <span className="text-slate-400">
            · Completed: <b className="text-slate-200">{item.completedTimeIst}</b>
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {item.doNotChaseBeyond != null && (
          <span className="rounded border border-rose-400/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200">
            Chase Cap: {formatINR(item.doNotChaseBeyond)}
          </span>
        )}
        {item.trailedToCost && (
          <span className="rounded-md border border-emerald-400/45 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-200">
            SL Trailed @ Cost
          </span>
        )}
        {item.trackedPnlPct != null && (
          <span className={`font-bold ${pnlColor(item.trackedPnlPct)}`}>
            {formatPct(item.trackedPnlPct)}
          </span>
        )}
        <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-black ${stMeta.cls}`}>
          <StIcon className="h-3 w-3" />
          {item.trackingStatus || 'ACTIVE'}
        </span>
      </div>
    </div>
  );
}

function PriceLevelsRow({ entryLabel = 'Entry Zone', entryValue, stopLoss, target1, target2, riskReward }) {
  return (
    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
      <div className="rounded-xl border border-blue-400/20 bg-blue-500/10 px-3 py-2">
        <div className="text-[10px] font-bold tracking-wider text-blue-300 uppercase">{entryLabel}</div>
        <div className="mt-0.5 text-xs font-extrabold text-white tabular-nums">{entryValue}</div>
      </div>
      <div className="rounded-xl border border-rose-400/20 bg-rose-500/10 px-3 py-2">
        <div className="text-[10px] font-bold tracking-wider text-rose-300 uppercase">Stop Loss</div>
        <div className="mt-0.5 text-xs font-extrabold text-rose-200 tabular-nums">
          {stopLoss != null ? formatINR(stopLoss) : '—'}
        </div>
      </div>
      <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 px-3 py-2">
        <div className="text-[10px] font-bold tracking-wider text-emerald-300 uppercase">Target 1</div>
        <div className="mt-0.5 text-xs font-extrabold text-emerald-200 tabular-nums">
          {target1 != null ? formatINR(target1) : '—'}
        </div>
      </div>
      <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 px-3 py-2">
        <div className="flex items-center justify-between gap-1 text-[10px] font-bold tracking-wider text-emerald-300 uppercase">
          <span>Target 2</span>
          {riskReward && <span className="text-[9px] text-slate-300">{riskReward}</span>}
        </div>
        <div className="mt-0.5 text-xs font-extrabold text-emerald-200 tabular-nums">
          {target2 != null ? formatINR(target2) : '—'}
        </div>
      </div>
    </div>
  );
}

function ReasonCallout({ originLabel, reason, accentClass = 'border-blue-400/25 bg-[#081028]' }) {
  return (
    <div className={`mt-3 rounded-xl border ${accentClass} px-3.5 py-2.5`}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold tracking-wider text-cyan-300 uppercase">
          <ShieldCheck className="h-3.5 w-3.5 text-cyan-400" />
          Reason For Entry
        </span>
        <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
          Origin: {originLabel}
        </span>
      </div>
      <p className="text-xs leading-relaxed text-slate-200">{reason}</p>
    </div>
  );
}

function OriginSectionHeader({ originNumber, originTag, title, subtitle, countBadge, icon: Icon, iconStyle }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3.5">
      <div className="flex items-start gap-3">
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white shadow-lg ${iconStyle}`}>
          <Icon className="h-5 w-5" />
        </div>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-white/15 bg-white/10 px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-slate-200 uppercase">
              Origin {originNumber} · {originTag}
            </span>
            {countBadge != null && (
              <span className="rounded-full border border-cyan-400/30 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-200">
                {countBadge}
              </span>
            )}
          </div>
          <h3 className="mt-1 text-base font-extrabold text-white">{title}</h3>
          <p className="text-xs text-slate-400">{subtitle}</p>
        </div>
      </div>
    </div>
  );
}

export default function MyViewPage({ onSelectSymbol = null }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const marketOpen = useNseMarketOpen();
  const [intervalMinutes, setIntervalMinutes] = useState(15);
  const [clientCapital, setClientCapital] = useState(100000);
  const [clientRiskPct, setClientRiskPct] = useState(1);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [error, setError] = useState('');

  useEffect(() => {
    const id = window.setInterval(() => setNowTickMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const loadMyView = useCallback(
    async (force = false) => {
      try {
        setError('');
        const res = await api.getMyView(force, intervalMinutes);
        setData(res);
      } catch (err) {
        setError(err.message || 'Unable to load My View live analysis.');
      } finally {
        setLoading(false);
      }
    },
    [intervalMinutes]
  );

  useEffect(() => {
    setLoading(true);
    loadMyView(false);
  }, [loadMyView]);

  useEffect(() => {
    if (!autoRefresh || !marketOpen) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadMyView(false);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, marketOpen, loadMyView]);

  const handleManualRefresh = async () => {
    setSyncing(true);
    try {
      await loadMyView(true);
    } finally {
      setSyncing(false);
    }
  };

  const biasMeta = directionStyle(data?.niftyBias?.dominant);
  const BiasIcon = biasMeta.Icon;

  const equitySection = data?.sections?.equityTips;
  const optionsSection = data?.sections?.indexOptions;
  const futuresSection = data?.sections?.futuresEntries;
  const gannSection = data?.sections?.gannRecommendations;

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <section className="glass-panel-glow relative overflow-hidden rounded-2xl p-6">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-lg shadow-blue-500/30">
                <Compass className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-black tracking-tight text-white">My View</h2>
                  <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300 uppercase">
                    4 Separated Origins + Reasons
                  </span>
                </div>
                <p className="text-xs text-slate-300">
                  Live synthesized calls separated strictly by analysis origin — Equities, Index Options, Futures &amp; Gann Sq 9
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {data?.generatedAt && (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#070d22] px-3 py-1.5 text-xs text-slate-300">
                <Clock className="h-3.5 w-3.5 text-cyan-400" />
                {formatDateTime(data.generatedAt)}
              </span>
            )}

            <div className="flex items-center rounded-xl border border-blue-400/20 bg-[#070d22] p-0.5 text-xs">
              {[5, 15].map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setIntervalMinutes(tf)}
                  className={`rounded-lg px-2.5 py-1 font-bold transition ${
                    intervalMinutes === tf
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tf}m
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                !marketOpen
                  ? 'border-slate-700 bg-slate-900 text-slate-400'
                  : autoRefresh
                    ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/10 bg-white/5 text-slate-300'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              {!marketOpen ? 'Market Closed · Saved View' : `Auto 15s: ${autoRefresh ? 'ON' : 'OFF'}`}
            </button>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={syncing}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Analysing Live...' : 'Refresh My View'}
            </button>
          </div>
        </div>

        {/* Live Market Context Strip */}
        {data && (
          <>
            {(data.staleFeedDetected || data.riskGuardStatus?.paused || data.marketClosed) && (
              <div className="mt-4 space-y-2">
                {data.staleFeedDetected && (
                  <div className="flex items-center gap-2 rounded-xl border border-amber-400/45 bg-amber-500/15 px-3.5 py-2 text-xs font-bold text-amber-200">
                    <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300" />
                    <span>STALE DATA WARNING — Fallback cached candles detected; new Origins 1–3 signals paused.</span>
                  </div>
                )}
                {data.riskGuardStatus?.paused && !data.staleFeedDetected && (
                  <div className="flex items-center gap-2 rounded-xl border border-rose-400/45 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200">
                    <ShieldAlert className="h-4 w-4 shrink-0 text-rose-300" />
                    <span>{data.riskGuardStatus.reason}</span>
                  </div>
                )}
                {data.marketClosed && (
                  <div className="flex items-center gap-2 rounded-xl border border-slate-500/40 bg-slate-800/60 px-3.5 py-2 text-xs font-semibold text-slate-300">
                    <Clock className="h-4 w-4 shrink-0 text-cyan-300" />
                    <span>NSE/BSE Market Closed — Displaying frozen saved session snapshot.</span>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-blue-400/20 bg-[#050a1c]/80 px-3.5 py-2 text-xs">
              <span className="font-bold text-cyan-300">Position Sizing Profile:</span>
              <label className="inline-flex items-center gap-1.5 text-slate-300">
                Capital ₹
                <input
                  type="number"
                  min="5000"
                  step="5000"
                  value={clientCapital}
                  onChange={(e) => setClientCapital(Number(e.target.value) || 0)}
                  className="w-24 rounded-lg border border-white/15 bg-[#040714] px-2 py-1 font-bold text-white"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-slate-300">
                Risk / Trade %
                <input
                  type="number"
                  min="0.25"
                  max="5"
                  step="0.25"
                  value={clientRiskPct}
                  onChange={(e) => setClientRiskPct(Number(e.target.value) || 0.5)}
                  className="w-16 rounded-lg border border-white/15 bg-[#040714] px-2 py-1 font-bold text-white"
                />
              </label>
              <span className="text-[11px] text-slate-400">
                Self-service quantitative research only · Not investment advice.
              </span>
            </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-white/10 bg-[#060c20]/90 p-3.5">
              <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                Weighted NIFTY Bias
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-black ${biasMeta.badge}`}>
                  <BiasIcon className="h-3.5 w-3.5" />
                  {data.marketBiasDirection || data.niftyBias?.dominant || 'NEUTRAL'}
                </span>
                <span className="text-xs font-bold text-slate-300 tabular-nums">
                  {data.niftyBias?.sellPct ?? 0}%S / {data.niftyBias?.buyPct ?? 0}%B
                </span>
              </div>
              {data.biasRegime && (
                <div className="mt-1 text-[10px] font-semibold text-amber-300">
                  {data.biasRegime === 'STRONG_DIRECTIONAL'
                    ? 'Strong Lead (≥10%)'
                    : 'Narrow Chop (<10% Lead)'}
                  {data.sessionStabilization === 'PRE_0930_OBSERVATION' ? ' · Wait 09:30' : ''}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-white/10 bg-[#060c20]/90 p-3.5">
              <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                NIFTY Spot &amp; VIX
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2 text-xs">
                <span className="font-extrabold text-white tabular-nums">
                  {data.niftyPrice ? formatINR(data.niftyPrice) : '—'}
                </span>
                <span className="font-semibold text-amber-300 tabular-nums">
                  VIX {data.indiaVix?.value ?? '—'}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-blue-400/20 bg-blue-500/10 p-3.5">
              <div className="text-[10px] font-bold tracking-wider text-blue-300 uppercase">
                Origin 1 · Equity Tips
              </div>
              <div className="mt-1 text-sm font-black text-white tabular-nums">
                Top {equitySection?.items?.length || 0} Stocks
              </div>
            </div>

            <div className="rounded-xl border border-purple-400/20 bg-purple-500/10 p-3.5">
              <div className="text-[10px] font-bold tracking-wider text-purple-300 uppercase">
                Origin 2 &amp; 3 · F&amp;O
              </div>
              <div className="mt-1 text-sm font-black text-white tabular-nums">
                {optionsSection?.items?.length || 0} Index Opt · {futuresSection?.items?.length || 0} Futures
              </div>
            </div>

            <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 p-3.5">
              <div className="text-[10px] font-bold tracking-wider text-emerald-300 uppercase">
                Origin 4 · Gann Sq 9
              </div>
              <div className="mt-1 text-sm font-black text-white tabular-nums">
                {gannSection?.items?.length || 0} Qualified (≤ 0.002%)
              </div>
            </div>
          </div>
          </>
        )}
      </section>

      {error && !data && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-400/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertCircle className="h-5 w-5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {[1, 2, 3, 4].map((idx) => (
            <div key={idx} className="glass-panel h-48 animate-pulse rounded-2xl p-5" />
          ))}
        </div>
      ) : (
        <>
          {/* ORIGIN 1: Top 4 Equity Stock Tips */}
          <section className="glass-panel rounded-2xl border border-blue-400/20 p-5">
            <OriginSectionHeader
              originNumber={1}
              originTag="NIFTY Bias + Live Top Indicators"
              title={equitySection?.title || 'Top 4 Equity Stock Tips'}
              subtitle={
                equitySection?.subtitle ||
                'Selected by combining Weighted NIFTY Bias, Excel scanner targets, RSI, VWAP, Supertrend, EMA 30, MACD & Pivots'
              }
              countBadge={`${equitySection?.items?.length || 0} / 4 Picks`}
              icon={CandlestickChart}
              iconStyle="bg-gradient-to-br from-blue-500 to-cyan-400 shadow-blue-500/25"
            />

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {(equitySection?.items || []).map((item) => {
                const style = directionStyle(item.direction);
                const DirIcon = style.Icon;
                return (
                  <article
                    key={item.symbol}
                    className={`rounded-2xl border ${style.border} bg-[#060c1f]/90 p-4 transition-all hover:border-blue-400/40`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-blue-500/20 px-2 py-0.5 text-[11px] font-black text-blue-200">
                            #{item.rank}
                          </span>
                          <span className="text-base font-black text-white">{item.symbol}</span>
                          <span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-black ${style.badge}`}>
                            <DirIcon className="h-3 w-3" />
                            {item.direction}
                          </span>
                          <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-slate-300">
                            {item.excelSignal}
                          </span>
                          {item.entryTimingStatus === 'WAIT_VWAP_PULLBACK' && (
                            <span className="rounded-md border border-amber-400/45 bg-amber-500/20 px-2 py-0.5 text-[10px] font-black text-amber-200">
                              WAIT VWAP PULLBACK
                            </span>
                          )}
                          {item.entryTimingStatus === 'LOW_VOLUME_CAUTION' && (
                            <span className="rounded-md border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                              LOW VOL CAUTION
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                          <span>Conviction {item.conviction}%</span>
                          <span>·</span>
                          <span>{item.marketStructure?.intraday}</span>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5">
                        <div className="text-right">
                          <div className="text-base font-black text-white tabular-nums">
                            {formatINR(item.ltp)}
                          </div>
                          <div className={`text-xs font-bold tabular-nums ${pnlColor(item.pctChange)}`}>
                            {formatPct(item.pctChange)}
                          </div>
                        </div>
                        {onSelectSymbol && (
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(item.symbol)}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-400/30 bg-blue-500/15 px-2.5 py-1 text-[11px] font-bold text-blue-200 hover:bg-blue-500/25"
                          >
                            Chart
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    <PriceLevelsRow
                      entryValue={item.entryZone}
                      stopLoss={item.stopLoss}
                      target1={item.target1}
                      target2={item.target2}
                      riskReward={item.riskReward}
                    />

                    <CallTimingStrip item={item} nowMs={nowTickMs} />

                    <ClientSizingStrip capital={clientCapital} riskPct={clientRiskPct} item={item} />

                    {item.overlapWarning && (
                      <div className="mt-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-1 text-[10px] font-bold text-amber-200">
                        {item.overlapWarning}
                      </div>
                    )}

                    {/* Key Live Indicators Strip */}
                    <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] text-slate-300">
                      {item.sector && (
                        <span className="rounded-md border border-indigo-400/25 bg-indigo-500/10 px-2 py-0.5 font-semibold text-indigo-200">
                          {item.sector}
                        </span>
                      )}
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        RSI(14): <b>{item.indicators?.rsi14 ?? '—'}</b>
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        VWAP: <b>{item.indicators?.vwap ? formatINR(item.indicators.vwap) : '—'}</b>
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        ST(10,3):{' '}
                        <b className={item.indicators?.supertrendTrend === 1 ? 'text-emerald-300' : 'text-rose-300'}>
                          {item.indicators?.supertrend ? formatINR(item.indicators.supertrend) : '—'}
                        </b>
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        EMA30: <b>{item.indicators?.ema30 ? formatINR(item.indicators.ema30) : '—'}</b>
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        Pivot: <b>{item.indicators?.pivot ? formatINR(item.indicators.pivot) : '—'}</b>
                      </span>
                      {item.relativeVolume != null && (
                        <span className="rounded-md border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-cyan-200 tabular-nums">
                          RelVol: <b>{item.relativeVolume}x</b>
                        </span>
                      )}
                      {item.vwapDistAtr != null && (
                        <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                          VWAP Dist: <b>{item.vwapDistAtr} ATR</b>
                        </span>
                      )}
                    </div>

                    <AdvancedTelemetryExpander item={item} />

                    <ReasonCallout originLabel={item.originLabel} reason={item.reason} />
                  </article>
                );
              })}
            </div>
          </section>

          {/* ORIGIN 2: Index Options Based on Market Bias + OI & Levels */}
          <section className="glass-panel rounded-2xl border border-purple-400/20 p-5">
            <OriginSectionHeader
              originNumber={2}
              originTag="Market Bias + OI & Levels"
              title={optionsSection?.title || 'Index Options Suggestions'}
              subtitle={
                optionsSection?.subtitle ||
                'Contract direction and strike selection derived from Weighted NIFTY Bias, PCR, Max Pain & Call/Put OI Walls (< ₹150 NIFTY · < ₹400 BANKNIFTY & SENSEX)'
              }
              countBadge={`${optionsSection?.items?.length || 0} Indices`}
              icon={Target}
              iconStyle="bg-gradient-to-br from-purple-500 to-fuchsia-500 shadow-purple-500/25"
            />

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {(optionsSection?.items || []).map((opt) => {
                const isCall = opt.optionType === 'CE';
                const badgeCls = isCall
                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-300'
                  : 'border-rose-400/40 bg-rose-500/20 text-rose-300';
                return (
                  <article
                    key={opt.contractName}
                    className="rounded-2xl border border-purple-400/20 bg-[#070b20]/90 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-black text-white">{opt.contractName}</span>
                          <span className={`rounded-lg border px-2 py-0.5 text-[11px] font-black ${badgeCls}`}>
                            BUY {opt.optionType}
                          </span>
                          <span className="rounded-md border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                            &lt; ₹{opt.maxPremiumCap ?? (opt.symbol === 'NIFTY' ? 150 : 400)} Cap
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-slate-400">
                          Expiry {opt.expiry} · Lot {opt.lotSize} · {opt.alignment}
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="text-base font-black text-white tabular-nums">
                          {formatINR(opt.ltp)}
                        </div>
                        <div className="text-[11px] font-semibold text-purple-300">
                          PCR {opt.pcr} · {opt.oiSentiment}
                        </div>
                      </div>
                    </div>

                    <PriceLevelsRow
                      entryLabel="Option Entry"
                      entryValue={opt.entryZone}
                      stopLoss={opt.stopLoss}
                      target1={opt.target1}
                      target2={opt.target2}
                      riskReward={opt.riskReward}
                    />

                    <CallTimingStrip item={opt} nowMs={nowTickMs} />

                    <ClientSizingStrip capital={clientCapital} riskPct={clientRiskPct} item={opt} />

                    {(opt.expirySchedule || opt.delta != null || opt.dteDays != null) && (
                      <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] tabular-nums">
                        {opt.expirySchedule && (
                          <span className="rounded bg-white/5 px-2 py-0.5 text-slate-300">
                            {opt.expirySchedule}
                          </span>
                        )}
                        {opt.dteDays != null && (
                          <span className="rounded bg-cyan-500/10 px-2 py-0.5 font-bold text-cyan-200">
                            DTE {opt.dteDays}d
                          </span>
                        )}
                        {opt.delta != null && (
                          <span className="rounded bg-purple-500/15 px-2 py-0.5 font-bold text-purple-200">
                            Δ {opt.delta}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] text-slate-300">
                      <div className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5">
                        Spot: <b className="text-white tabular-nums">{formatNumber(opt.spotPrice, 2)}</b>
                      </div>
                      <div className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5">
                        OI Predicted: <b className="text-cyan-300 tabular-nums">{formatNumber(opt.predictedLevel, 0)}</b>
                      </div>
                      <div className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5">
                        Support / Max Pain:{' '}
                        <b className="text-emerald-300 tabular-nums">
                          {formatNumber(opt.oiWalls?.support, 0)} / {formatNumber(opt.oiWalls?.maxPain, 0)}
                        </b>
                      </div>
                      <div className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5">
                        Resistance Wall:{' '}
                        <b className="text-rose-300 tabular-nums">{formatNumber(opt.oiWalls?.resistance, 0)}</b>
                      </div>
                    </div>

                    <div className="mt-2.5 rounded-lg border border-purple-400/20 bg-purple-500/10 px-3 py-1.5 text-[11px] text-purple-200">
                      <b>Spot Trigger:</b> {opt.spotTrigger}
                    </div>
                    {opt.oiWallWarning && (
                      <div className="mt-2 rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-[11px] font-bold text-amber-200">
                        OI Wall Caution: {opt.oiWallWarning}
                      </div>
                    )}
                    {opt.expiryDayCaution && (
                      <div className="mt-2 rounded-lg border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-[11px] font-bold text-rose-200">
                        {opt.expiryDayCaution}
                      </div>
                    )}

                    <AdvancedTelemetryExpander item={opt} />

                    <ReasonCallout
                      originLabel={opt.originLabel}
                      reason={opt.reason}
                      accentClass="border-purple-400/25 bg-[#0a0f2c]"
                    />
                  </article>
                );
              })}
            </div>
          </section>

          {/* ORIGIN 3: 2 Futures Contracts */}
          <section className="glass-panel rounded-2xl border border-amber-400/20 p-5">
            <OriginSectionHeader
              originNumber={3}
              originTag="Live Futures Analysis (2 Contracts)"
              title={futuresSection?.title || 'Live Futures Contract Entries (2)'}
              subtitle={
                futuresSection?.subtitle ||
                'Active near-month Futures entries analysed using OI buildup, order-book buy/sell flow, spot basis & 15m technicals'
              }
              countBadge={`${futuresSection?.items?.length || 0} Futures Entries`}
              icon={Layers}
              iconStyle="bg-gradient-to-br from-amber-500 to-orange-500 shadow-amber-500/25"
            />

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {(futuresSection?.items || []).map((fut) => {
                const style = directionStyle(fut.direction);
                const DirIcon = style.Icon;
                return (
                  <article
                    key={fut.contractSymbol}
                    className={`rounded-2xl border ${style.border} bg-[#070b20]/90 p-4`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-black text-white">{fut.contractSymbol}</span>
                          <span className="rounded-md border border-cyan-400/25 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                            {fut.instrumentType === 'STOCK_FUTURE' ? 'F&O STOCK FUT' : 'INDEX FUT'}
                          </span>
                          <span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-black ${style.badge}`}>
                            <DirIcon className="h-3 w-3" />
                            {fut.direction}
                          </span>
                          <span className="rounded-md border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                            {fut.oiBuildup}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-slate-400">
                          {fut.title} · Expiry {fut.expiry} · Lot Size {fut.lotSize}
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="text-base font-black text-white tabular-nums">
                          {formatINR(fut.ltp)}
                        </div>
                        <div className={`text-xs font-bold tabular-nums ${pnlColor(fut.dayChangePct)}`}>
                          {formatPct(fut.dayChangePct)} · Basis {fut.basisPts >= 0 ? '+' : ''}
                          {formatNumber(fut.basisPts, 2)} pts
                        </div>
                      </div>
                    </div>

                    <PriceLevelsRow
                      entryValue={fut.entryZone}
                      stopLoss={fut.stopLoss}
                      target1={fut.target1}
                      target2={fut.target2}
                      riskReward={fut.riskReward}
                    />

                    <CallTimingStrip item={fut} nowMs={nowTickMs} />

                    <ClientSizingStrip capital={clientCapital} riskPct={clientRiskPct} item={fut} isFuture />

                    {(fut.rolloverRequired || fut.overlapWarning) && (
                      <div className="mt-2 space-y-1">
                        {fut.rolloverRequired && (
                          <div className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-[10px] font-bold text-amber-200">
                            Expiry Rollover Notice (DTE {fut.dteDays}d):{' '}
                            {fut.rolloverContractSymbol ? `Rollover candidate ${fut.rolloverContractSymbol}` : 'Expiry week active'}
                          </div>
                        )}
                        {fut.overlapWarning && (
                          <div className="rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 py-1 text-[10px] font-bold text-cyan-200">
                            {fut.overlapWarning}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] text-slate-300">
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        Fut OI: <b>{fut.openInterest ? formatNumber(fut.openInterest, 0) : '—'}</b> (
                        {fut.oiChangePct >= 0 ? '+' : ''}
                        {fut.oiChangePct}%)
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        Depth B/S:{' '}
                        <b>
                          {fut.totalBuyQty ? formatNumber(fut.totalBuyQty, 0) : '—'} /{' '}
                          {fut.totalSellQty ? formatNumber(fut.totalSellQty, 0) : '—'}
                        </b>
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        Fut VWAP: <b>{fut.indicators?.vwap ? formatINR(fut.indicators.vwap) : '—'}</b>
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 tabular-nums">
                        RSI(14): <b>{fut.indicators?.rsi14 ?? '—'}</b>
                      </span>
                      <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5">
                        Structure: <b>{fut.structureTrend}</b>
                      </span>
                    </div>

                    <AdvancedTelemetryExpander item={fut} />

                    <ReasonCallout
                      originLabel={fut.originLabel}
                      reason={fut.reason}
                      accentClass="border-amber-400/25 bg-[#0c1026]"
                    />
                  </article>
                );
              })}
            </div>
          </section>

          {/* ORIGIN 4: Gann Filtered Stocks Directly from Scanner */}
          <section className="glass-panel rounded-2xl border border-emerald-400/20 p-5">
            <OriginSectionHeader
              originNumber={4}
              originTag="Gann Square of 9 (≤ 0.002% H/L Filter)"
              title={gannSection?.title || 'Gann Filtered Stock Recommendations'}
              subtitle={
                gannSection?.subtitle ||
                'Direct pass-through of stocks whose live High/Low accurately matches Gann Resistance/Support recommendation within ≤ 0.002% and remains unbroken'
              }
              countBadge={`${gannSection?.items?.length || 0} Active Signals`}
              icon={Grid3x3}
              iconStyle="bg-gradient-to-br from-emerald-500 to-teal-500 shadow-emerald-500/25"
            />

            {gannSection?.items?.length > 0 ? (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {gannSection.items.map((gann) => {
                  const style = directionStyle(gann.direction);
                  const DirIcon = style.Icon;
                  return (
                    <article
                      key={`${gann.symbol}-${gann.direction}`}
                      className={`rounded-2xl border ${style.border} bg-[#060c1f]/90 p-4`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-black text-white">{gann.symbol}</span>
                            <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-slate-300">
                              {gann.indexGroup}
                            </span>
                            <span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-black ${style.badge}`}>
                              <DirIcon className="h-3 w-3" />
                              {gann.signal}
                            </span>
                          </div>
                          <div className="mt-1 text-xs text-slate-400 tabular-nums">
                            Matched {gann.matchedLevel?.name} @ {formatINR(gann.matchedLevel?.price)} · Error{' '}
                            <span className="font-bold text-cyan-300">
                              {gann.matchedLevel?.errPct ?? gann.matchedLevel?.errorPct}%
                            </span>
                          </div>
                        </div>

                        <div className="flex items-start gap-2.5">
                          <div className="text-right">
                            <div className="text-base font-black text-white tabular-nums">
                              {formatINR(gann.ltp)}
                            </div>
                            <div className={`text-xs font-bold tabular-nums ${pnlColor(gann.pctChange)}`}>
                              {formatPct(gann.pctChange)}
                            </div>
                          </div>
                          {onSelectSymbol && (
                            <button
                              type="button"
                              onClick={() => onSelectSymbol(gann.symbol)}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25"
                            >
                              Chart
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <PriceLevelsRow
                        entryLabel={`Gann ${gann.direction} Entry`}
                        entryValue={formatINR(gann.entryPrice)}
                        stopLoss={gann.stopLoss}
                        target1={gann.target1}
                        target2={gann.target2}
                      />

                      <CallTimingStrip item={gann} />

                      <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-300 tabular-nums">
                        <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5">
                          Prev Close: <b>{formatINR(gann.prevClose)}</b>
                        </span>
                        <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5">
                          High / Low: <b>{formatINR(gann.high)} / {formatINR(gann.low)}</b>
                        </span>
                        <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5">
                          Targets: <b>{(gann.allTargets || []).map((t) => formatNumber(t, 2)).join(' · ')}</b>
                        </span>
                      </div>

                      <SmcIndicatorStrip smc={gann.smc} />

                      <ReasonCallout
                        originLabel={gann.originLabel}
                        reason={gann.reason}
                        accentClass="border-emerald-400/25 bg-[#071422]"
                      />
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-slate-700/70 bg-[#060c1f]/80 p-4 text-xs text-slate-300">
                <div className="flex items-center gap-2 font-bold text-white">
                  <Bot className="h-4 w-4 text-emerald-400" />
                  No NIFTY 500 stocks currently pass the strict ≤ 0.002% Gann H/L filter
                </div>
                <p className="mt-1 text-slate-400">
                  Origin 4 Reason: Scanned {gannSection?.totalTracked ?? 500} NIFTY 500 stocks with max accepted tolerance{' '}
                  {gannSection?.maxAllowedErrorPct ?? 0.002}%. Stocks are displayed here immediately when live High matches a
                  Gann Resistance Recommendation (SELL) or live Low matches a Gann Support Recommendation (BUY) without breaking that level.
                </p>
              </div>
            )}
          </section>

          <p className="rounded-xl border border-white/10 bg-[#050919]/80 px-4 py-2.5 text-center text-[11px] text-slate-400">
            Educational and informational quantitative market research only — not investment advice or a guaranteed return. Derivatives carry substantial risk; consult a SEBI-registered adviser.
          </p>
        </>
      )}
    </div>
  );
}
