import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Crown,
  Filter,
  Gauge,
  Grid3x3,
  Layers,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { PAUSED_FEATURES } from '../config/pausedFeatures.js';
import { formatDateTime, formatINR, formatNumber } from '../utils/formatters.js';
import { useNseMarketOpen, useOnNseRegularOpen } from '../utils/marketHours.js';

function statusBadgeMeta(status = '') {
  const s = String(status || '').toUpperCase();
  if (s === 'CONFIRMED_PRO_TIP' || s === 'TARGET_2_HIT' || s === 'TARGET_1_HIT') {
    return {
      label: s.replaceAll('_', ' '),
      cls: 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200',
    };
  }
  if (s === 'ACTIVE' || s === 'GANN_ENTRY_WATCH') {
    return {
      label: s === 'ACTIVE' ? 'ACTIVE · HOLDING' : 'GANN ENTRY WATCH',
      cls: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
    };
  }
  if (s.includes('BROKEN') || s.includes('BLOCKED')) {
    return {
      label: s.replaceAll('_', ' '),
      cls: 'border-rose-400/45 bg-rose-500/15 text-rose-200',
    };
  }
  return {
    label: s.replaceAll('_', ' ') || 'MONITORING',
    cls: 'border-slate-400/35 bg-slate-500/15 text-slate-300',
  };
}

function directionColors(dirOrSide) {
  const val = String(dirOrSide || '').toUpperCase();
  if (val === 'BULLISH' || val === 'BUY' || val === 'CE') {
    return {
      pill: 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200',
      border: 'border-emerald-400/30',
      Icon: TrendingUp,
    };
  }
  if (val === 'BEARISH' || val === 'SELL' || val === 'PE') {
    return {
      pill: 'border-rose-400/45 bg-rose-500/20 text-rose-200',
      border: 'border-rose-400/30',
      Icon: TrendingDown,
    };
  }
  return {
    pill: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
    border: 'border-amber-400/25',
    Icon: Activity,
  };
}

function Underlying1HGannCard({ title, subtitle, instrumentData, accent = 'amber' }) {
  const scan = instrumentData?.scan;
  const setup = scan?.latestSetup;
  const preview = scan?.liveCandleGannPreview;
  const highHit = Boolean(setup?.highAccurate);
  const lowHit = Boolean(setup?.lowAccurate);
  const accentBorder =
    accent === 'violet'
      ? 'border-fuchsia-400/35 from-fuchsia-500/12 via-violet-500/8 to-transparent'
      : 'border-amber-400/35 from-amber-500/12 via-yellow-500/8 to-transparent';

  return (
    <div
      className={`glass-panel-glow relative overflow-hidden rounded-2xl border bg-gradient-to-br p-4 sm:p-5 ${accentBorder}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-black tracking-wider text-amber-200 uppercase">
              {instrumentData?.symbol || 'NIFTY'}
            </span>
            {instrumentData?.contractSymbol && instrumentData.contractSymbol !== 'NIFTY' && (
              <span className="rounded-md border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                {instrumentData.contractSymbol}
              </span>
            )}
          </div>
          <h3 className="mt-1.5 text-base font-extrabold text-white">{title}</h3>
          <p className="text-[11px] text-slate-400">{subtitle}</p>
        </div>

        <div className="text-right">
          <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">Live Value</div>
          <div className="text-xl font-black text-white tabular-nums">
            {instrumentData?.price ? formatINR(instrumentData.price) : '—'}
          </div>
          {instrumentData?.expiry && (
            <div className="text-[10px] text-slate-400">Expiry: {instrumentData.expiry}</div>
          )}
        </div>
      </div>

      {setup ? (
        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="rounded-xl border border-white/10 bg-black/35 p-3">
              <div className="text-[10px] font-bold tracking-wider text-cyan-300 uppercase">
                Before 1H Candle (Anchor)
              </div>
              <div className="mt-1 text-xs font-semibold text-slate-300">
                {setup.prevCandleTimeIst}
              </div>
              <div className="mt-1 text-base font-black text-white tabular-nums">
                Close: {formatINR(setup.prevClose)}
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-black/35 p-3">
              <div className="text-[10px] font-bold tracking-wider text-amber-300 uppercase">
                Next 1H Candle Tested
              </div>
              <div className="mt-1 text-xs font-semibold text-slate-300">
                {setup.nextCandleTimeIst}
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-bold tabular-nums">
                <span className="text-emerald-300">H: {formatINR(setup.nextHigh)}</span>
                <span className="text-rose-300">L: {formatINR(setup.nextLow)}</span>
                <span className="text-slate-200">C: {formatINR(setup.nextClose)}</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div
              className={`rounded-xl border p-3 ${
                highHit
                  ? 'border-rose-400/60 bg-rose-500/18'
                  : 'border-white/10 bg-white/[0.03]'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase">
                <span className="text-rose-200">High vs Gann Resistance</span>
                {highHit && (
                  <span className="rounded bg-rose-400 px-1.5 py-0.5 text-[9px] font-black text-slate-950">
                    NOTED PE HIT
                  </span>
                )}
              </div>
              <div className="mt-1 text-xs font-extrabold text-white tabular-nums">
                {setup.bestHighMatch
                  ? `${setup.bestHighMatch.id}: ${formatINR(setup.bestHighMatch.price)}`
                  : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-300 tabular-nums">
                Diff {setup.bestHighMatch?.diff ?? '—'} pts · Err{' '}
                <b className={highHit ? 'text-emerald-300' : 'text-slate-200'}>
                  {setup.bestHighMatch?.errPct != null ? `${setup.bestHighMatch.errPct}%` : '—'}
                </b>
              </div>
            </div>

            <div
              className={`rounded-xl border p-3 ${
                lowHit
                  ? 'border-emerald-400/60 bg-emerald-500/18'
                  : 'border-white/10 bg-white/[0.03]'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase">
                <span className="text-emerald-200">Low vs Gann Support</span>
                {lowHit && (
                  <span className="rounded bg-emerald-400 px-1.5 py-0.5 text-[9px] font-black text-slate-950">
                    NOTED CE HIT
                  </span>
                )}
              </div>
              <div className="mt-1 text-xs font-extrabold text-white tabular-nums">
                {setup.bestLowMatch
                  ? `${setup.bestLowMatch.id}: ${formatINR(setup.bestLowMatch.price)}`
                  : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-300 tabular-nums">
                Diff {setup.bestLowMatch?.diff ?? '—'} pts · Err{' '}
                <b className={lowHit ? 'text-emerald-300' : 'text-slate-200'}>
                  {setup.bestLowMatch?.errPct != null ? `${setup.bestLowMatch.errPct}%` : '—'}
                </b>
              </div>
            </div>
          </div>

          {preview && (
            <div className="rounded-xl border border-amber-400/20 bg-black/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold tracking-wider text-amber-200 uppercase">
                <span>Upcoming 1H Gann Levels (From {preview.candleTimeIst} Close {formatINR(preview.closeRef)})</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] tabular-nums">
                <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1.5">
                  <div className="font-bold text-emerald-300">Rec Buy Above: {formatINR(preview.buyAbove)}</div>
                  <div className="mt-0.5 text-slate-300">
                    T1–T3: {preview.buyTargets?.slice(0, 3).map((x) => formatINR(x)).join(' · ')}
                  </div>
                </div>
                <div className="rounded-lg border border-rose-400/20 bg-rose-500/10 px-2.5 py-1.5">
                  <div className="font-bold text-rose-300">Rec Sell Below: {formatINR(preview.sellBelow)}</div>
                  <div className="mt-0.5 text-slate-300">
                    T1–T3: {preview.sellTargets?.slice(0, 3).map((x) => formatINR(x)).join(' · ')}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-white/10 bg-black/30 p-3 text-xs text-slate-400">
          Waiting for at least two 1-hour candles for {instrumentData?.symbol || 'this instrument'}.
        </div>
      )}
    </div>
  );
}

export default function ExclusiveNiftyPage({ isAdmin = false }) {
  const marketOpen = useNseMarketOpen();
  const isFeaturePaused = PAUSED_FEATURES.exclusiveNifty;
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(!isFeaturePaused);
  const [refreshing, setRefreshing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [deletingLog, setDeletingLog] = useState(false);
  const [deletingRowId, setDeletingRowId] = useState('');
  const [confirmDeleteLog, setConfirmDeleteLog] = useState(false);
  const [error, setError] = useState('');
  const [tolerancePct, setTolerancePct] = useState(0.002);
  const [bandMode, setBandMode] = useState('ATR');
  const [useDeltaBandOnly, setUseDeltaBandOnly] = useState(false);
  const [days, setDays] = useState(5);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [auditTab, setAuditTab] = useState('noted');
  const [auditEvents, setAuditEvents] = useState([]);
  const [showStrikePool, setShowStrikePool] = useState(false);

  const loadSnapshot = useCallback(
    async ({
      force = false,
      mode = bandMode,
      tol = tolerancePct,
      deltaOnly = useDeltaBandOnly,
      lookbackDays = days,
    } = {}) => {
      if (isFeaturePaused) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      try {
        setError('');
        const res = await api.getExclusiveNifty({
          force,
          bandMode: mode,
          tolerancePct: tol,
          useDeltaBandOnly: deltaOnly,
          days: lookbackDays,
        });
        setData(res);
      } catch (err) {
        setError(err?.message || 'Unable to load Exclusive Nifty scanner.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isFeaturePaused, bandMode, tolerancePct, useDeltaBandOnly, days]
  );

  useEffect(() => {
    if (isFeaturePaused) {
      setLoading(false);
      return;
    }
    setLoading(true);
    loadSnapshot({
      force: false,
      mode: bandMode,
      tol: tolerancePct,
      deltaOnly: useDeltaBandOnly,
      lookbackDays: days,
    });
  }, [isFeaturePaused, bandMode, tolerancePct, useDeltaBandOnly, days, loadSnapshot]);

  useEffect(() => {
    if (isFeaturePaused || auditTab !== 'audit-events') return undefined;
    api
      .getExclusiveAuditLog(40)
      .then((res) => setAuditEvents(res?.events || []))
      .catch(() => {});
    return undefined;
  }, [isFeaturePaused, auditTab, data?.generatedAt]);

  useEffect(() => {
    if (isFeaturePaused || !autoRefresh || !marketOpen) return undefined;
    const id = window.setInterval(() => {
      loadSnapshot({
        force: true,
        mode: bandMode,
        tol: tolerancePct,
        deltaOnly: useDeltaBandOnly,
        lookbackDays: days,
      });
    }, 60_000);
    return () => window.clearInterval(id);
  }, [isFeaturePaused, autoRefresh, marketOpen, bandMode, tolerancePct, useDeltaBandOnly, days, loadSnapshot]);

  useOnNseRegularOpen(() => {
    if (isFeaturePaused || !autoRefresh) return;
    void loadSnapshot({
      force: true,
      mode: bandMode,
      tol: tolerancePct,
      deltaOnly: useDeltaBandOnly,
      lookbackDays: days,
    });
  });

  const handleManualSync = async () => {
    setRefreshing(true);
    await loadSnapshot({
      force: true,
      mode: bandMode,
      tol: tolerancePct,
      deltaOnly: useDeltaBandOnly,
      lookbackDays: days,
    });
  };

  const handleResetLedger = async () => {
    if (!isAdmin) return;
    setResetting(true);
    setError('');
    try {
      const res = await api.resetExclusiveNifty({
        bandMode,
        tolerancePct,
        useDeltaBandOnly,
        days,
      });
      if (res?.snapshot) setData(res.snapshot);
    } catch (err) {
      setError(err?.message || 'Failed to archive view cursor.');
    } finally {
      setResetting(false);
    }
  };

  const handleDeleteAllLogs = async () => {
    if (!isAdmin) return;
    setDeletingLog(true);
    setError('');
    try {
      const res = await api.deleteExclusiveLogs('all');
      setAuditEvents([]);
      setConfirmDeleteLog(false);
      if (res?.snapshot) {
        setData(res.snapshot);
      } else {
        setData((prev) =>
          prev
            ? {
                ...prev,
                notedHits: [],
                allNotedCount: 0,
                todayNotedCount: 0,
                activeHoldingHitsCount: 0,
                tips: [],
                exitedTips: [],
                viewCursorIso: null,
              }
            : prev
        );
      }
    } catch (err) {
      setError(err?.message || 'Failed to delete Exclusive Nifty logs.');
    } finally {
      setDeletingLog(false);
    }
  };

  const handleDeleteNotedHit = async (hitId) => {
    if (!isAdmin || !hitId) return;
    setDeletingRowId(String(hitId));
    setError('');
    try {
      const res = await api.deleteExclusiveNotedHit(hitId);
      if (res?.snapshot) {
        setData(res.snapshot);
      } else {
        setData((prev) =>
          prev
            ? {
                ...prev,
                notedHits: (prev.notedHits || []).filter((h) => String(h?.id) !== String(hitId)),
              }
            : prev
        );
      }
    } catch (err) {
      setError(err?.message || 'Failed to delete noted log entry.');
    } finally {
      setDeletingRowId('');
    }
  };

  const handleDeleteAuditEvent = async (seqId) => {
    if (!isAdmin || !seqId) return;
    setDeletingRowId(String(seqId));
    setError('');
    try {
      await api.deleteExclusiveAuditEvent(seqId);
      setAuditEvents((prev) => prev.filter((ev) => String(ev?.seqId) !== String(seqId)));
    } catch (err) {
      setError(err?.message || 'Failed to delete audit log entry.');
    } finally {
      setDeletingRowId('');
    }
  };

  const tips = data?.tips || [];
  const exitedTips = data?.exitedTips || [];
  const notedHits = data?.notedHits || [];
  const cePool = data?.optionsPool?.cePool || [];
  const pePool = data?.optionsPool?.pePool || [];
  const spotTransitions = data?.underlying?.spot?.scan?.transitions || [];
  const futTransitions = data?.underlying?.future?.scan?.transitions || [];

  const indicatorBiasMeta = useMemo(
    () => directionColors(data?.indicators?.technicalDirection),
    [data?.indicators?.technicalDirection]
  );
  const BiasIcon = indicatorBiasMeta.Icon;

  if (isFeaturePaused) {
    return (
      <section className="mx-auto max-w-4xl">
        <div className="glass-panel-glow relative overflow-hidden rounded-3xl border border-amber-400/45 bg-gradient-to-br from-[#19102e]/95 via-[#1f1325]/92 to-[#091224]/95 p-6 shadow-[0_0_55px_-12px_rgba(245,158,11,0.35)] sm:p-8">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-amber-300 via-yellow-400 to-amber-500 px-3 py-1 text-[11px] font-black tracking-wider text-slate-950 uppercase">
                <Crown className="h-3.5 w-3.5" />
                Exclusive Nifty
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/45 bg-amber-500/20 px-3 py-1 text-[11px] font-black tracking-wider text-amber-200 uppercase">
                <Clock className="h-3.5 w-3.5" />
                Temporarily Paused
              </span>
            </div>
            <h2 className="text-xl font-extrabold text-white">
              Exclusive Nifty Page is Temporarily Paused
            </h2>
            <p className="text-xs leading-relaxed text-slate-300 sm:text-sm">
              1H Gann NIFTY &amp; NIFTY FUT signals, ₹70–₹120 option chain scanning, background schedulers, and live polling are paused until you give the prompt to start it again.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* PRO CONTENT HERO BANNER */}
      <section className="glass-panel-glow relative overflow-hidden rounded-3xl border border-amber-400/45 bg-gradient-to-br from-[#19102e]/95 via-[#1f1325]/92 to-[#091224]/95 p-5 shadow-[0_0_55px_-12px_rgba(245,158,11,0.35)] sm:p-6">
        <div className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-amber-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-24 h-64 w-64 rounded-full bg-fuchsia-500/15 blur-3xl" />

        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-amber-300 via-yellow-400 to-amber-500 px-3 py-1 text-[11px] font-black tracking-wider text-slate-950 uppercase shadow-[0_0_20px_rgba(251,191,36,0.45)]">
                <Crown className="h-3.5 w-3.5" />
                PRO CONTENT · EXCLUSIVE NIFTY
              </span>
              <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-200">
                Current Week · ₹70 – ₹120 Only
              </span>
              <span className="rounded-full border border-fuchsia-400/35 bg-fuchsia-500/15 px-2.5 py-0.5 text-[11px] font-bold text-fuchsia-200">
                Dual 1H Gann Scan (Spot + Future)
              </span>
            </div>

            <h2 className="text-2xl font-black tracking-tight text-white sm:text-3xl">
              Exclusive Nifty Pro Signals &amp; 1-Hour Gann Concept Desk
            </h2>
            <p className="max-w-3xl text-xs leading-relaxed text-slate-300 sm:text-sm">
              Every 1-hour candle calculates Gann Square of 9 Recommended Values from the prior hour&apos;s Close across both{' '}
              <b className="text-amber-200">NIFTY Index</b> and{' '}
              <b className="text-cyan-200">NIFTY Near Future</b>. Exact next-hour High/Low matches are noted live and paired with{' '}
              <b className="text-emerald-200">1H + 15m Technical Indicators</b> to trigger NIFTY Current-Week Options strictly priced between{' '}
              <b className="text-white">₹70 and ₹120</b>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Gann Signal Mode & Tolerance"
              value={bandMode === 'ATR' ? 'ATR' : String(tolerancePct)}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'ATR') {
                  setBandMode('ATR');
                } else {
                  setBandMode('PCT');
                  setTolerancePct(Number(v));
                }
              }}
              className="rounded-xl border border-amber-400/35 bg-black/50 px-3 py-2 text-xs font-bold text-amber-100 outline-none focus:border-amber-400"
            >
              <option value="ATR">Band: ATR Adaptive (Recommended)</option>
              <option value="0.002">Strict % ≤ 0.002%</option>
              <option value="0.005">Tight % ≤ 0.005%</option>
              <option value="0.01">Zone % ≤ 0.01%</option>
            </select>

            <button
              type="button"
              onClick={() => setUseDeltaBandOnly((v) => !v)}
              title="Toggle between ₹70–₹120 + Delta vs pure 0.22–0.72 Delta strike filter"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                useDeltaBandOnly
                  ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200'
                  : 'border-white/15 bg-black/40 text-slate-300'
              }`}
            >
              {useDeltaBandOnly ? 'Delta 0.22–0.72 Only' : '₹70–₹120 + Delta'}
            </button>

            <select
              aria-label="1H Scan Lookback Days"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs font-bold text-slate-200 outline-none focus:border-amber-400"
            >
              <option value={2}>Lookback: 2 Days</option>
              <option value={5}>Lookback: 5 Days</option>
              <option value={10}>Lookback: 10 Days</option>
            </select>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                autoRefresh
                  ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                  : 'border-white/15 bg-white/5 text-slate-300'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              {autoRefresh ? 'Auto 60s ON' : 'Auto Paused'}
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={handleResetLedger}
                disabled={resetting}
                title="Advances UI archive cursor cleanly without deleting historical OOS DB or audit events"
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-500/12 px-3 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${resetting ? 'animate-spin' : ''}`} />
                Archive View
              </button>
            )}

            <button
              type="button"
              onClick={handleManualSync}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 px-3.5 py-2 text-xs font-black text-slate-950 shadow-[0_6px_24px_-4px_rgba(251,191,36,0.6)] transition hover:brightness-110 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Scan Live Now
            </button>
          </div>
        </div>

        {/* Active Filter Conditions Strip */}
        <div className="relative mt-5 rounded-2xl border border-amber-400/25 bg-black/40 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-extrabold tracking-wider text-amber-200 uppercase">
              <Filter className="h-3.5 w-3.5" />
              Active Strategy Filters &amp; Trade Gatekeepers
            </span>
            <div className="flex flex-wrap items-center gap-2 text-slate-300">
              {data?.activeCandleBatchLabel && (
                <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-200">
                  <Clock className="h-3 w-3" />
                  1H Batch: {data.activeCandleBatchLabel}
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/12 px-2.5 py-0.5 text-[10px] font-bold text-amber-200">
                <Sparkles className="h-3 w-3" />
                Generated:{' '}
                {data?.generatedTimeIst ||
                  (data?.generatedAt ? formatDateTime(data.generatedAt) : 'Initializing...')}
                {data?.cachedSnapshot ? ' · Cached' : ''}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {(data?.filterRules || []).map((rule) => (
              <div
                key={rule.id}
                className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-xs"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                <span className="font-bold text-white">{rule.label}</span>
                <span className="text-[11px] text-emerald-200/80">({rule.detail})</span>
              </div>
            ))}
            <div className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/45 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200">
              <ShieldCheck className="h-3.5 w-3.5 text-amber-300" />
              {data?.sessionWindow?.label || '8-Gate Accuracy Engine Active'}
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs font-semibold text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-slate-300">
          <RefreshCw className="mx-auto mb-3 h-6 w-6 animate-spin text-amber-400" />
          Scanning 1-Hour NIFTY Index &amp; NIFTY Future Gann Square of 9 levels and Current-Week ₹70–₹120 Option Chain...
        </div>
      ) : (
        <>
          {/* DUAL 1H GANN TERMINALS: NIFTY INDEX SPOT & NIFTY FUTURE */}
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Underlying1HGannCard
              title="NIFTY 50 Index (Spot) — 1H Gann Scanner"
              subtitle="Checks every 1H candle High/Low against prior 1H Close Gann levels"
              instrumentData={data?.underlying?.spot}
              accent="amber"
            />
            <Underlying1HGannCard
              title={`NIFTY Future (${data?.underlying?.future?.contractSymbol || 'Near Month'}) — 1H Gann Scanner`}
              subtitle="Checks every 1H candle High/Low against prior 1H Close Gann levels"
              instrumentData={data?.underlying?.future}
              accent="violet"
            />
          </section>

          {/* EXCLUSIVE NIFTY CURRENT WEEK OPTION TIPS (₹70 – ₹120 STRICT) */}
          <section className="glass-panel rounded-3xl border border-amber-400/30 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Target className="h-4 w-4 text-amber-300" />
                  <h3 className="text-lg font-extrabold text-white">
                    Exclusive NIFTY Current-Week Option Tips (₹70 – ₹120 Only)
                  </h3>
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Expiry: <b className="text-slate-200">{data?.optionsPool?.expiry || '—'}</b> · Lot Size:{' '}
                  <b className="text-slate-200">{data?.optionsPool?.lotSize || 65}</b> · Strictly projected only when a 1H Gann Sq 9 level from prior candle close is satisfied &amp; kept (Low→Call CE · High→Put PE)
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {data?.activeCandleBatchLabel && (
                  <span className="inline-flex items-center gap-1 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-1 font-bold text-cyan-200">
                    <Clock className="h-3.5 w-3.5" />
                    Batch: {data.activeCandleBatchLabel}
                  </span>
                )}
                <span className="rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 font-bold text-emerald-200">
                  Generated: {data?.generatedTimeIst || (data?.generatedAt ? formatDateTime(data.generatedAt) : '—')}
                </span>
                <span className="rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-1 font-bold text-amber-200">
                  {data?.activeHoldingHitsCount ?? tips.length} Holding 1H Tips ·{' '}
                  {data?.todayBrokenCount ?? exitedTips.length} Immediate Exit
                </span>
              </div>
            </div>

            {exitedTips.length > 0 && (
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-500/60 bg-rose-500/20 px-4 py-2.5 text-xs font-black text-rose-100 shadow-[0_0_25px_rgba(244,63,94,0.25)]">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 animate-pulse text-rose-300" />
                    <span>
                      IMMEDIATE EXIT ALERT ({exitedTips.length}) — KEPT GANN LEVEL BROKEN AFTER TIP GENERATION
                    </span>
                  </div>
                  <span className="rounded-md border border-rose-300/40 bg-black/35 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                    CLOSE PROVIDED OPTION POSITIONS IMMEDIATELY
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {exitedTips.map((ex) => {
                    const exOpt = ex.optionContract;
                    return (
                      <div
                        key={ex.id}
                        className="relative rounded-2xl border border-rose-500/55 bg-rose-950/30 p-4 shadow-lg"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded-md border border-rose-400/70 bg-rose-500 px-2 py-0.5 text-[10px] font-black text-white uppercase">
                                IMMEDIATE EXIT
                              </span>
                              <span className="rounded-md border border-rose-400/45 bg-rose-500/20 px-2 py-0.5 text-[10px] font-black text-rose-200">
                                {ex.triggerDirectionRule}
                              </span>
                              <span className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                                {ex.instrument} 1H
                              </span>
                              <span className="rounded-md border border-rose-400/40 bg-black/40 px-2 py-0.5 text-[10px] font-bold text-rose-300">
                                {ex.gannStatus?.replaceAll('_', ' ') || 'GANN BROKEN'}
                              </span>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded-md border border-cyan-400/35 bg-cyan-500/12 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                                <Clock className="h-3 w-3" />
                                Generated Time: {ex.generatedTimeIst}
                              </span>
                              <span className="rounded-md border border-fuchsia-400/35 bg-fuchsia-500/12 px-2 py-0.5 text-[10px] font-bold text-fuchsia-200">
                                1H Batch: {ex.candleBatchLabel}
                              </span>
                              <span className="rounded-md border border-rose-400/50 bg-rose-500/25 px-2 py-0.5 text-[10px] font-black text-rose-100">
                                Exit Triggered: {ex.exitTimeIst}
                              </span>
                            </div>
                            <h4 className="mt-2 text-base font-black text-white">
                              {exOpt ? `${exOpt.symbol} — EXIT NOW` : `NIFTY ${ex.optionType} — DO NOT ENTER / EXIT NOW`}
                            </h4>
                          </div>

                          {exOpt && (
                            <div className="text-right tabular-nums">
                              <div className="text-[10px] font-bold text-rose-300 uppercase">Exit LTP</div>
                              <div className="text-lg font-black text-rose-200">
                                {exOpt.exitLtp != null ? formatINR(exOpt.exitLtp) : formatINR(exOpt.entryPrice)}
                              </div>
                              {exOpt.pnlPct != null && (
                                <div className="text-[11px] font-bold text-slate-300">
                                  Entry {formatINR(exOpt.entryPrice)} ({exOpt.pnlPct >= 0 ? '+' : ''}{exOpt.pnlPct}%)
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="mt-3 rounded-xl border border-rose-400/30 bg-black/40 p-2.5 text-xs leading-relaxed text-rose-100">
                          {ex.exitReason}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {tips.length > 0 ? (
              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                {tips.map((tip) => {
                  const opt = tip.optionContract;
                  const trig = tip.underlyingTrigger;
                  const dirMeta = directionColors(tip.optionType);
                  const DirIcon = dirMeta.Icon;
                  const stMeta = statusBadgeMeta(tip.eligibilityStatus);
                  const dirRuleLabel =
                    tip.triggerDirectionRule ||
                    (tip.optionType === 'CE' ? 'LOW TAKEN → CALL (CE)' : 'HIGH TAKEN → PUT (PE)');
                  const genLabel =
                    tip.generatedTimeIst ||
                    (tip.generatedAt ? formatDateTime(tip.generatedAt) : data?.generatedTimeIst || '—');
                  const batchLabel =
                    tip.candleBatchLabel || trig?.candleBatchLabel || data?.activeCandleBatchLabel || '—';
                  return (
                    <div
                      key={tip.id}
                      className={`relative rounded-2xl border bg-black/45 p-4 shadow-lg ${dirMeta.border}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-black uppercase ${dirMeta.pill}`}
                            >
                              <DirIcon className="h-3 w-3" />
                              {dirRuleLabel}
                            </span>
                            <span className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                              {tip.instrument} 1H
                            </span>
                            <span className={`rounded-md border px-2 py-0.5 text-[10px] font-black ${stMeta.cls}`}>
                              {stMeta.label}
                            </span>
                            {tip.setupGrade && (
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[10px] font-black ${
                                  tip.setupGrade.startsWith('A+')
                                    ? 'border-amber-300/60 bg-amber-400/20 text-amber-200'
                                    : tip.setupGrade.startsWith('A')
                                      ? 'border-emerald-300/50 bg-emerald-500/20 text-emerald-200'
                                      : 'border-slate-400/35 bg-slate-500/15 text-slate-300'
                                }`}
                              >
                                {tip.setupGrade} · {tip.accuracyScorePct ?? 0}%
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {tip.setupMode && (
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[10px] font-black ${
                                  tip.setupMode === 'CONTINUATION'
                                    ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                                    : 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                                }`}
                              >
                                {tip.setupMode} MODE
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 rounded-md border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                              <Clock className="h-3 w-3" />
                              Generated: {genLabel}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-md border border-fuchsia-400/40 bg-fuchsia-500/15 px-2 py-0.5 text-[10px] font-bold text-fuchsia-200">
                              1H Batch: {batchLabel}
                            </span>
                            {tip.validUntilTimeIst && (
                              <span className="rounded-md border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                                TTL till {tip.validUntilTimeIst}
                              </span>
                            )}
                          </div>
                          <h4 className="mt-2 text-base font-black text-white">
                            {opt ? opt.symbol : `NIFTY ${tip.optionType} (Outside ₹70–₹120)`}
                          </h4>
                          <p className="text-[11px] text-slate-400">
                            {opt
                              ? `Exp ${opt.expiry} (DTE ${opt.dteDays ?? '—'}) · Δ ${opt.delta ?? '—'} · Lot ${
                                  opt.lotSize || '—'
                                } · Max Chase ₹${opt.maxChaseOptionPrice ?? opt.entryHigh}`
                              : 'No current-week contract matches current premium/delta & liquidity rules.'}
                          </p>
                          {tip.calibratedBucket?.note && (
                            <div className="mt-1 text-[10px] font-semibold text-amber-200/90">
                              {tip.calibratedBucket.note}
                            </div>
                          )}
                        </div>

                        {opt && (
                          <div className="text-right">
                            <div className="text-[10px] font-bold text-slate-400 uppercase">Option LTP</div>
                            <div className="text-lg font-black text-amber-300 tabular-nums">
                              {formatINR(opt.ltp)}
                            </div>
                          </div>
                        )}
                      </div>

                      {opt && (
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <div className="rounded-xl border border-blue-400/20 bg-blue-500/10 px-2.5 py-2">
                            <div className="text-[10px] font-bold text-blue-300 uppercase">Entry Zone</div>
                            <div className="mt-0.5 text-xs font-extrabold text-white tabular-nums">
                              {opt.entryZone}
                            </div>
                          </div>
                          <div className="rounded-xl border border-rose-400/20 bg-rose-500/10 px-2.5 py-2">
                            <div className="text-[10px] font-bold text-rose-300 uppercase">Stop Loss</div>
                            <div className="mt-0.5 text-xs font-extrabold text-rose-200 tabular-nums">
                              {formatINR(opt.stopLoss)}
                            </div>
                          </div>
                          <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-2">
                            <div className="text-[10px] font-bold text-emerald-300 uppercase">Target 1</div>
                            <div className="mt-0.5 text-xs font-extrabold text-emerald-200 tabular-nums">
                              {formatINR(opt.target1)}
                            </div>
                          </div>
                          <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-2">
                            <div className="text-[10px] font-bold text-emerald-300 uppercase">
                              T2 ({opt.riskReward})
                            </div>
                            <div className="mt-0.5 text-xs font-extrabold text-emerald-100 tabular-nums">
                              {formatINR(opt.target2)}
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="mt-3 space-y-1 rounded-xl border border-white/10 bg-white/[0.03] p-2.5 text-[11px] text-slate-300">
                        <div>
                          <b className="text-amber-200">1H Gann Trigger:</b> Before 1H ({trig?.prevCandleTimeIst}) Close{' '}
                          <b className="text-white">{formatINR(trig?.prevClose)}</b> →{' '}
                          <b className="text-cyan-200">{trig?.matchedLevelName}</b> ({formatINR(trig?.matchedLevelPrice)}) matched{' '}
                          {trig?.nextCandleTimeIst} @ <b className="text-white">{formatINR(trig?.actualExtremePrice)}</b> (Err{' '}
                          <b>{trig?.errPct}%</b>)
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px]">
                          {[
                            {
                              label: `1H Wick${tip.accuracyGates?.wickPct != null ? ` ${tip.accuracyGates.wickPct}%` : ''}`,
                              ok: tip.accuracyGates?.wickRejectionConfirmed,
                            },
                            {
                              label: `Dual-Lock (${tip.accuracyGates?.futOiBuildup || 'FUT'})`,
                              ok: tip.accuracyGates?.dualLockAligned,
                            },
                            {
                              label: '15m VWAP',
                              ok: tip.accuracyGates?.m15TriggerOk,
                            },
                            {
                              label: `OI Wall${tip.accuracyGates?.oiWallBufferPts != null ? ` ${tip.accuracyGates.oiWallBufferPts}pt` : ''}`,
                              ok: tip.accuracyGates?.oiWallClear,
                            },
                            {
                              label: 'Session Window',
                              ok: tip.accuracyGates?.sessionWindowOk,
                            },
                          ].map((g) => (
                            <span
                              key={g.label}
                              className={`rounded-md border px-1.5 py-0.5 font-bold ${
                                g.ok
                                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                                  : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                              }`}
                            >
                              {g.ok ? '✓' : '✕'} {g.label}
                            </span>
                          ))}
                        </div>
                        {opt?.trailRule && (
                          <div className="text-[10px] text-amber-200/90">
                            <b>SL Trail &amp; Gann Rule:</b> {opt.trailRule} (Gann SL {formatINR(trig?.gannStopLoss)})
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-400">
                          <span>
                            1H Tech: <b className="text-slate-200">{tip.indicatorConfluence?.h1Buy}B / {tip.indicatorConfluence?.h1Sell}S</b>
                          </span>
                          <span>
                            15m Tech: <b className="text-slate-200">{tip.indicatorConfluence?.m15Buy}B / {tip.indicatorConfluence?.m15Sell}S</b>
                          </span>
                          <span>
                            OI PCR: <b className="text-slate-200">{tip.indicatorConfluence?.pcr ?? '—'}</b>
                          </span>
                          <span>
                            Gann Status: <b className="text-amber-200">{trig?.status}</b>
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-4 rounded-2xl border border-amber-400/30 bg-amber-500/10 p-4 text-xs text-amber-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold">
                    <Clock className="h-4 w-4 shrink-0 text-amber-300" />
                    <span>
                      {data?.noTipReason ||
                        `No Option Tips Projected — NIFTY Index & NIFTY Future have not kept a 1H Gann Sq 9 High/Low level within ≤ ${tolerancePct}% from the prior candle close today.`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="rounded-md border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 font-bold text-cyan-200">
                      Checked: {data?.generatedTimeIst || '—'}
                    </span>
                    {data?.activeCandleBatchLabel && (
                      <span className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-bold text-amber-200">
                        1H Batch: {data.activeCandleBatchLabel}
                      </span>
                    )}
                  </div>
                </div>
                <p className="mt-2 text-[11px] text-slate-300">
                  Tips appear automatically only when a 1H Gann level holds: <b className="text-emerald-300">Low taken → CALL (CE)</b> ·{' '}
                  <b className="text-rose-300">High taken → PUT (PE)</b> (₹70–₹120 current week). Broken levels are excluded from tips.
                </p>
              </div>
            )}

            {/* Eligible Current-Week CE & PE Strikes (₹70 - ₹120 Reference Pool) */}
            {tips.length === 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-black/25 px-4 py-2.5 text-xs">
                <span className="text-slate-400">
                  Reference Option Chain Pool (₹70–₹120): <b className="text-emerald-300">{cePool.length} CE</b> &amp;{' '}
                  <b className="text-rose-300">{pePool.length} PE</b> strikes available (no picks projected until Gann triggers).
                </span>
                <button
                  type="button"
                  onClick={() => setShowStrikePool((v) => !v)}
                  className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:bg-white/10"
                >
                  {showStrikePool ? 'Hide Chain Reference' : 'View Chain Reference'}
                </button>
              </div>
            ) : null}

            {(tips.length > 0 || showStrikePool) && (
            <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-emerald-400/25 bg-black/35 p-3.5">
                <div className="mb-2 flex items-center justify-between text-xs font-extrabold text-emerald-300">
                  <span>Eligible Current-Week CE Strikes (₹70 – ₹120)</span>
                  <span>{cePool.length} Strikes</span>
                </div>
                {cePool.length > 0 ? (
                  <div className="space-y-1.5">
                    {cePool.slice(0, 6).map((opt, idx) => (
                      <div
                        key={`ce-${opt.strike}`}
                        className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs tabular-nums"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-black text-white">{opt.strike} CE</span>
                          {tips.length > 0 && idx === 0 && (
                            <span className="rounded bg-emerald-400 px-1.5 py-0.5 text-[9px] font-black text-slate-950">
                              TOP CE PICK
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-slate-300">
                          <span>OI: {formatNumber(opt.oi)}</span>
                          <span className="font-black text-emerald-300">{formatINR(opt.ltp)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-400">
                    No current-week CE strike currently priced between ₹70 and ₹120.
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-rose-400/25 bg-black/35 p-3.5">
                <div className="mb-2 flex items-center justify-between text-xs font-extrabold text-rose-300">
                  <span>Eligible Current-Week PE Strikes (₹70 – ₹120)</span>
                  <span>{pePool.length} Strikes</span>
                </div>
                {pePool.length > 0 ? (
                  <div className="space-y-1.5">
                    {pePool.slice(0, 6).map((opt, idx) => (
                      <div
                        key={`pe-${opt.strike}`}
                        className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs tabular-nums"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-black text-white">{opt.strike} PE</span>
                          {tips.length > 0 && idx === 0 && (
                            <span className="rounded bg-rose-400 px-1.5 py-0.5 text-[9px] font-black text-slate-950">
                              TOP PE PICK
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-slate-300">
                          <span>OI: {formatNumber(opt.oi)}</span>
                          <span className="font-black text-rose-300">{formatINR(opt.ltp)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-400">
                    No current-week PE strike currently priced between ₹70 and ₹120.
                  </div>
                )}
              </div>
            </div>
            )}
          </section>

          {/* TECHNICAL INDICATORS & OI CONFLUENCE SCOREBOARD */}
          <section className="glass-panel rounded-3xl border border-white/15 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Gauge className="h-4 w-4 text-cyan-300" />
                <h3 className="text-base font-extrabold text-white">
                  Technical Indicators (1H &amp; 15m) + Futures &amp; Option Chain Confluence
                </h3>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-black ${indicatorBiasMeta.pill}`}
              >
                <BiasIcon className="h-3.5 w-3.5" />
                OVERALL INDICATOR BIAS: {data?.indicators?.technicalDirection || 'NEUTRAL'}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-2xl border border-white/10 bg-black/35 p-3">
                <div className="text-[10px] font-bold text-slate-400 uppercase">NIFTY 1H Indicators</div>
                <div className="mt-1 text-base font-black text-white tabular-nums">
                  {data?.indicators?.timeframe1h?.buyCount ?? 0}B · {data?.indicators?.timeframe1h?.sellCount ?? 0}S
                </div>
                <div className="text-[10px] text-slate-400">
                  {data?.indicators?.timeframe1h?.neutralCount ?? 0} Neutral (of 10)
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-black/35 p-3">
                <div className="text-[10px] font-bold text-slate-400 uppercase">NIFTY 15m Indicators</div>
                <div className="mt-1 text-base font-black text-white tabular-nums">
                  {data?.indicators?.timeframe15m?.buyCount ?? 0}B · {data?.indicators?.timeframe15m?.sellCount ?? 0}S
                </div>
                <div className="text-[10px] text-slate-400">
                  {data?.indicators?.timeframe15m?.neutralCount ?? 0} Neutral (of 10)
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-black/35 p-3">
                <div className="text-[10px] font-bold text-slate-400 uppercase">NIFTY FUT 1H Desk</div>
                <div className="mt-1 text-base font-black text-white tabular-nums">
                  {data?.underlying?.future?.indicators1h?.bias || 'NEUTRAL'}
                </div>
                <div className="text-[10px] text-slate-400 tabular-nums">
                  RSI {data?.underlying?.future?.indicators1h?.rsi14 ?? '—'} · VWAP{' '}
                  {data?.underlying?.future?.indicators1h?.vwap
                    ? formatINR(data.underlying.future.indicators1h.vwap)
                    : '—'}
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-black/35 p-3">
                <div className="text-[10px] font-bold text-slate-400 uppercase">OI Sentiment &amp; VIX</div>
                <div className="mt-1 text-base font-black text-white tabular-nums">
                  PCR {data?.indicators?.oiSummary?.pcr ?? '—'} ({data?.indicators?.oiSummary?.oiSentiment || '—'})
                </div>
                <div className="text-[10px] text-slate-400 tabular-nums">
                  VIX {data?.underlying?.vix?.value ?? '—'} · MaxPain {data?.indicators?.oiSummary?.maxPain ?? '—'}
                </div>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(data?.indicators?.timeframe1h?.items || []).map((ind) => {
                const c = directionColors(ind.signal);
                return (
                  <div
                    key={ind.id}
                    className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-slate-200">{ind.name}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[9px] font-black ${c.pill}`}>
                        {ind.signal}
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] font-bold text-white">
                      {ind.valueLabel}
                    </div>
                    <div className="truncate text-[10px] text-slate-400">{ind.ruleSummary}</div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* NOTED 1H GANN VALUES LEDGER & CANDLE AUDIT */}
          <section className="glass-panel rounded-3xl border border-white/15 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Grid3x3 className="h-4 w-4 text-amber-300" />
                <h3 className="text-base font-extrabold text-white">
                  Noted 1-Hour Gann Square of 9 Values &amp; Hourly Audit Log
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-white/10 bg-black/40 p-1 text-xs">
                  {[
                    { id: 'noted', label: `Noted Hits (${notedHits.length})` },
                    { id: 'spot-audit', label: `NIFTY Spot 1H (${spotTransitions.length})` },
                    { id: 'fut-audit', label: `NIFTY Future 1H (${futTransitions.length})` },
                    { id: 'audit-events', label: `OOS & Immutable Audit Log` },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setAuditTab(tab.id)}
                      className={`rounded-lg px-3 py-1.5 font-bold transition ${
                        auditTab === tab.id
                          ? 'bg-amber-400 text-slate-950'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {isAdmin &&
                  (confirmDeleteLog ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleDeleteAllLogs}
                        disabled={deletingLog}
                        title="Deletes all Exclusive Nifty logs (Noted Hits, 1H Spot/Future transitions, OOS DB & Audit Log) for all users"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/60 bg-rose-600 px-3 py-2 text-xs font-black text-white shadow-sm transition hover:bg-rose-500 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {deletingLog ? 'Deleting All Logs...' : 'Confirm Delete All'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteLog(false)}
                        disabled={deletingLog}
                        className="rounded-xl border border-white/15 bg-white/5 px-2.5 py-2 text-xs font-bold text-slate-300 transition hover:bg-white/10"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteLog(true)}
                      disabled={deletingLog}
                      title="Admin only: delete Exclusive Nifty noted hits & audit log entries"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/45 bg-rose-500/15 px-3 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Log
                    </button>
                  ))}
              </div>
            </div>

            {auditTab === 'noted' && (
              <div className="mt-4 overflow-x-auto">
                {notedHits.length === 0 ? (
                  <div className="rounded-2xl border border-white/10 bg-black/30 p-5 text-center text-xs text-slate-400">
                    No accurate 1-hour Gann High/Low hits recorded yet for ≤ {tolerancePct}%. Expand Lookback or keep Auto Scan active during market hours.
                  </div>
                ) : (
                  <table className="w-full min-w-[780px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                        <th className="py-2 pr-3">Instrument</th>
                        <th className="py-2 pr-3">Before 1H Close</th>
                        <th className="py-2 pr-3">Gann Rec Value</th>
                        <th className="py-2 pr-3">Next 1H Candle H/L</th>
                        <th className="py-2 pr-3">Generated Time &amp; Batch</th>
                        <th className="py-2 pr-3">Accuracy</th>
                        <th className="py-2 pr-3">Option Side</th>
                        <th className={isAdmin ? 'py-2 pr-3' : 'py-2'}>Status</th>
                        {isAdmin && <th className="py-2 text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/10 tabular-nums">
                      {notedHits.map((hit) => {
                        const st = statusBadgeMeta(hit.status);
                        const sideMeta = directionColors(hit.suggestedSide);
                        return (
                          <tr key={hit.id} className="hover:bg-white/[0.03]">
                            <td className="py-2.5 pr-3">
                              <div className="font-black text-white">{hit.instrument}</div>
                              <div className="text-[10px] text-slate-400">{hit.contractSymbol}</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-bold text-white">{formatINR(hit.prevClose)}</div>
                              <div className="text-[10px] text-slate-400">{hit.prevCandleTimeIst}</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-bold text-amber-300">{formatINR(hit.matchedLevelPrice)}</div>
                              <div className="text-[10px] text-slate-400">{hit.matchedLevelName}</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-bold text-cyan-200">
                                {hit.matchType === 'HIGH_AT_RESISTANCE' ? 'High' : 'Low'}:{' '}
                                {formatINR(hit.actualExtremePrice)}
                              </div>
                              <div className="text-[10px] text-slate-400">{hit.nextCandleTimeIst}</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-bold text-slate-200">
                                {hit.generatedTimeIst || (hit.notedAt ? formatDateTime(hit.notedAt) : '—')}
                              </div>
                              <div className="text-[10px] text-fuchsia-300">
                                {hit.candleBatchLabel || '—'}
                              </div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-bold text-emerald-300">{hit.errPct}%</div>
                              <div className="text-[10px] text-slate-400">±{hit.diffPts} pts</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <span className={`rounded border px-2 py-0.5 text-[10px] font-black ${sideMeta.pill}`}>
                                {hit.signalLabel}
                              </span>
                            </td>
                            <td className={isAdmin ? 'py-2.5 pr-3' : 'py-2.5'}>
                              <span className={`rounded border px-2 py-0.5 text-[10px] font-black ${st.cls}`}>
                                {st.label}
                              </span>
                            </td>
                            {isAdmin && (
                              <td className="py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteNotedHit(hit.id)}
                                  disabled={deletingRowId === String(hit.id)}
                                  title="Admin only: delete this noted log entry"
                                  className="inline-flex items-center justify-center rounded-lg border border-rose-400/35 bg-rose-500/12 p-1.5 text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-40"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {(auditTab === 'spot-audit' || auditTab === 'fut-audit') && (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                      <th className="py-2 pr-3">Before 1H Close</th>
                      <th className="py-2 pr-3">Next 1H Candle</th>
                      <th className="py-2 pr-3">Candle High vs Gann Res</th>
                      <th className="py-2 pr-3">Candle Low vs Gann Sup</th>
                      <th className="py-2">Match Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 tabular-nums">
                    {(auditTab === 'spot-audit' ? spotTransitions : futTransitions)
                      .slice(0, 18)
                      .map((tr) => (
                        <tr
                          key={`${tr.instrument}-${tr.nextCandleTs}`}
                          className={
                            tr.highAccurate || tr.lowAccurate
                              ? 'bg-amber-500/10'
                              : 'hover:bg-white/[0.02]'
                          }
                        >
                          <td className="py-2.5 pr-3">
                            <div className="font-bold text-white">{formatINR(tr.prevClose)}</div>
                            <div className="text-[10px] text-slate-400">{tr.prevCandleTimeIst}</div>
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="font-semibold text-slate-200">{tr.nextCandleTimeIst}</div>
                            {tr.candleBatchLabel && (
                              <div className="text-[10px] font-semibold text-fuchsia-300">
                                Batch: {tr.candleBatchLabel}
                              </div>
                            )}
                            <div className="text-[10px] text-slate-400">
                              H {formatINR(tr.nextHigh)} · L {formatINR(tr.nextLow)} · C {formatINR(tr.nextClose)}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3">
                            {tr.bestHighMatch ? (
                              <div>
                                <span className="font-bold text-rose-200">
                                  {tr.bestHighMatch.id}: {formatINR(tr.bestHighMatch.price)}
                                </span>
                                <div className="text-[10px] text-slate-400">
                                  Diff {tr.bestHighMatch.diff} ({tr.bestHighMatch.errPct}%)
                                </div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-2.5 pr-3">
                            {tr.bestLowMatch ? (
                              <div>
                                <span className="font-bold text-emerald-200">
                                  {tr.bestLowMatch.id}: {formatINR(tr.bestLowMatch.price)}
                                </span>
                                <div className="text-[10px] text-slate-400">
                                  Diff {tr.bestLowMatch.diff} ({tr.bestLowMatch.errPct}%)
                                </div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-2.5">
                            {tr.highAccurate || tr.lowAccurate ? (
                              <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-amber-400/20 px-2 py-0.5 text-[10px] font-black text-amber-200">
                                <ShieldCheck className="h-3 w-3" />
                                {tr.highAccurate ? 'HIGH NOTED (PE)' : 'LOW NOTED (CE)'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                <Layers className="h-3 w-3" />
                                Out of tolerance
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {auditTab === 'audit-events' && (
              <div className="mt-4 space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                    <div className="text-[10px] font-bold text-slate-400 uppercase">Clean OOS DB</div>
                    <div className="mt-1 text-base font-black text-cyan-300 tabular-nums">
                      {data?.oosCalibration?.oosObservationsCount ?? 0} slots
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {data?.oosCalibration?.calibrationStatus || 'COLLECTING_OOS_BASELINE'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                    <div className="text-[10px] font-bold text-slate-400 uppercase">Realized OOS Net (R)</div>
                    <div className="mt-1 text-base font-black text-white tabular-nums">
                      {data?.oosCalibration?.overall?.netExpectancyR ?? 0}R ({data?.oosCalibration?.overall?.count ?? 0} trades)
                    </div>
                    <div className="text-[10px] text-slate-400">
                      Win {data?.oosCalibration?.overall?.winRatePct ?? 0}% · PF {data?.oosCalibration?.overall?.profitFactor ?? 0}
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                    <div className="text-[10px] font-bold text-slate-400 uppercase">Safety Guards</div>
                    <div className={`mt-1 text-base font-black ${data?.safetyGuards?.ok !== false ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {data?.safetyGuards?.ok !== false ? 'ALL CLEAR' : 'BLOCKED'}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      Daily PnL: {data?.safetyGuards?.dailyRealizedR ?? 0}R (Cap {data?.safetyGuards?.dailyLossCapR ?? -2}R)
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                    <div className="text-[10px] font-bold text-slate-400 uppercase">Regime Context</div>
                    <div className="mt-1 text-sm font-black text-amber-200">
                      {data?.regimeSummary?.mode || 'RANGE_REVERSAL_READY'}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      ADX {data?.regimeSummary?.adx15m ?? '—'} · ATR1H {data?.regimeSummary?.atr14_1h ?? '—'}
                    </div>
                  </div>
                </div>

                {data?.oosCalibration?.sampleNotice && (
                  <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-100">
                    {data.oosCalibration.sampleNotice}
                  </div>
                )}

                <div className="overflow-x-auto rounded-xl border border-white/10 bg-black/35">
                  <table className="w-full min-w-[680px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                        <th className="px-3 py-2">Timestamp</th>
                        <th className="px-3 py-2">Event</th>
                        <th className="px-3 py-2">Actor</th>
                        <th className="px-3 py-2">Details</th>
                        {isAdmin && <th className="px-3 py-2 text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/10">
                      {auditEvents.length === 0 ? (
                        <tr>
                          <td colSpan={isAdmin ? 5 : 4} className="px-3 py-4 text-center text-slate-400">
                            Append-only audit stream ready — events log automatically on signal emit, T1 partial book, exit, and view archive.
                          </td>
                        </tr>
                      ) : (
                        auditEvents.map((ev) => (
                          <tr key={ev.seqId} className="hover:bg-white/[0.02]">
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-300">
                              {formatDateTime(ev.timestamp)}
                            </td>
                            <td className="px-3 py-2 font-bold text-cyan-300">{ev.eventType}</td>
                            <td className="px-3 py-2 text-slate-300">{ev.actor}</td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-400">
                              {ev.payload?.symbol || ev.payload?.reason || JSON.stringify(ev.payload || {}).slice(0, 110)}
                            </td>
                            {isAdmin && (
                              <td className="px-3 py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteAuditEvent(ev.seqId)}
                                  disabled={deletingRowId === String(ev.seqId)}
                                  title="Admin only: delete this audit log entry"
                                  className="inline-flex items-center justify-center rounded-lg border border-rose-400/35 bg-rose-500/12 p-1.5 text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-40"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>

          <div className="rounded-2xl border border-white/10 bg-black/40 px-4 py-3 text-[11px] text-slate-400">
            <strong className="text-slate-300">SEBI &amp; Risk Disclosure:</strong>{' '}
            {data?.regulatoryDisclosure ||
              'Quantitative research & educational desk — not SEBI-registered personalized investment advice. Verify execution & suitability independently.'}
          </div>
        </>
      )}
    </div>
  );
}

