import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  Bot,
  LineChart,
  Pause,
  Play,
  Radio,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../services/api.js';

const CORNER_OPTIONS = [
  { id: 'top-right', label: 'Top-Right', containerClass: 'top-28 right-3 sm:top-20 sm:right-4 items-end' },
  { id: 'top-left', label: 'Top-Left', containerClass: 'top-28 left-3 sm:top-20 sm:left-4 items-start' },
  { id: 'bottom-left', label: 'Bottom-Left', containerClass: 'bottom-16 left-3 sm:bottom-20 sm:left-4 items-start' },
];

function playAlertTone(isIndexSpike) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = isIndexSpike ? [784, 1046.5, 1318.5] : [660, 880];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isIndexSpike ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.09);
      gain.gain.setValueAtTime(0.06, now + idx * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.09);
      osc.stop(now + idx * 0.09 + 0.18);
    });
    window.setTimeout(() => {
      ctx.close?.().catch(() => {});
    }, 650);
  } catch {
    // Browser autoplay policies may block WebAudio before first gesture; ignore safely.
  }
}

function formatInr(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export default function CornerMomentumMonitor({ onSelectSymbol, onAskAi }) {
  const [snapshot, setSnapshot] = useState(null);
  const [visiblePopups, setVisiblePopups] = useState([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(() => {
    try {
      return localStorage.getItem('gt_monitor_sound') !== 'off';
    } catch {
      return true;
    }
  });
  const [corner, setCorner] = useState(() => {
    try {
      const saved = localStorage.getItem('gt_popup_corner');
      if (CORNER_OPTIONS.some((c) => c.id === saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return 'top-right';
  });

  const seenIdsRef = useRef(new Set());
  const firstBootRef = useRef(true);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const handleChangeCorner = (nextCorner) => {
    setCorner(nextCorner);
    try {
      localStorage.setItem('gt_popup_corner', nextCorner);
    } catch {
      // ignore
    }
  };

  const handleToggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('gt_monitor_sound', next ? 'on' : 'off');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const ingestSnapshot = useCallback((data) => {
    if (!data) return;
    setSnapshot(data);
    const incomingAlerts = Array.isArray(data.alerts) ? data.alerts : [];
    if (incomingAlerts.length === 0) {
      firstBootRef.current = false;
      return;
    }

    if (firstBootRef.current) {
      firstBootRef.current = false;
      // Show up to top 2 active alerts cleanly on boot so traders immediately see current movers
      const bootAlerts = incomingAlerts.slice(0, 2);
      incomingAlerts.forEach((a) => seenIdsRef.current.add(a.id));
      if (bootAlerts.length > 0) {
        setVisiblePopups(bootAlerts);
      }
      return;
    }

    const freshAlerts = [];
    for (const a of incomingAlerts) {
      if (!seenIdsRef.current.has(a.id)) {
        seenIdsRef.current.add(a.id);
        freshAlerts.push(a);
      }
    }

    if (freshAlerts.length > 0) {
      if (soundEnabledRef.current) {
        const hasIndexSpike = freshAlerts.some((a) => a.kind === 'INDEX_SPIKE');
        playAlertTone(hasIndexSpike);
      }
      setVisiblePopups((prev) => {
        const merged = [...freshAlerts, ...prev.filter((p) => !freshAlerts.some((f) => f.id === p.id))];
        return merged.slice(0, 4);
      });
    }
  }, []);

  const fetchMonitor = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setScanning(true);
      try {
        const data = await api.getLiveMomentumMonitor(forceRefresh);
        ingestSnapshot(data);
      } catch {
        // Silently keep previous state during transient network hiccups
      } finally {
        if (forceRefresh) setScanning(false);
      }
    },
    [ingestSnapshot]
  );

  useEffect(() => {
    fetchMonitor(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      fetchMonitor(false);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [fetchMonitor]);

  const handleTogglePause = async () => {
    const currentlyPaused = Boolean(snapshot?.monitorStats?.paused);
    try {
      const res = await api.toggleMomentumMonitor(!currentlyPaused);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              monitorStats: {
                ...prev.monitorStats,
                paused: res.paused,
                isMonitoring: res.isMonitoring,
              },
            }
          : prev
      );
    } catch {
      // ignore
    }
  };

  const dismissPopup = (id) => {
    setVisiblePopups((prev) => prev.filter((p) => p.id !== id));
  };

  const handlePreviewPopup = () => {
    const topMover = snapshot?.activatedStocks?.[0] || snapshot?.topFastMovers?.[0];
    const nifty = snapshot?.indexQuotes?.NIFTY;
    const previewId = `PREVIEW-${Date.now()}`;
    const previewAlert = topMover
      ? {
          id: previewId,
          kind: 'FAST_MOVING_STOCK',
          severity: 'HIGH',
          symbol: topMover.symbol,
          direction: topMover.direction,
          ltp: topMover.ltp,
          dayChangePct: topMover.dayChangePct,
          turnoverCr: topMover.turnoverCr,
          entryZone: topMover.entryZone,
          stopLoss: topMover.stopLoss,
          target1: topMover.target1,
          target2: topMover.target2,
          riskReward: topMover.riskReward,
          triggeredAtIst: snapshot?.monitorStats?.istTime || 'Live Preview',
          catalyst: `${topMover.catalyst} (Corner Preview)`,
          isPreview: true,
        }
      : {
          id: previewId,
          kind: 'INDEX_SPIKE',
          severity: 'HIGH',
          symbol: 'NIFTY',
          direction: 'SUDDEN SURGE (BULLISH)',
          optionBias: 'CE Momentum Active',
          ltp: nifty?.ltp || 24250,
          deltaPts: 34.5,
          deltaPct: 0.14,
          dayChangePct: nifty?.dayChangePct || 0.65,
          triggeredAtIst: snapshot?.monitorStats?.istTime || 'Live Preview',
          catalyst: 'Corner notification layout & sound check preview',
          isPreview: true,
        };

    if (soundEnabled) playAlertTone(previewAlert.kind === 'INDEX_SPIKE');
    setVisiblePopups((prev) => [previewAlert, ...prev].slice(0, 4));
  };

  const activeCornerCfg =
    CORNER_OPTIONS.find((c) => c.id === corner) || CORNER_OPTIONS[0];
  const stats = snapshot?.monitorStats || {};
  const niftyQuote = snapshot?.indexQuotes?.NIFTY;
  const bankQuote = snapshot?.indexQuotes?.BANKNIFTY;
  const activatedStocks = snapshot?.activatedStocks || [];
  const topFastMovers = snapshot?.topFastMovers || [];

  return (
    <>
      {/* Selected Corner Floating Pop-Up Notifications */}
      {visiblePopups.length > 0 && (
        <div
          className={`pointer-events-none fixed z-50 flex max-h-[82vh] w-[calc(100vw-2rem)] max-w-[365px] flex-col gap-2.5 overflow-y-auto pr-0.5 ${activeCornerCfg.containerClass}`}
        >
          {visiblePopups.length > 1 && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-slate-700/80 bg-slate-950/90 px-3 py-1 text-[11px] font-semibold text-slate-300 shadow-lg backdrop-blur-md">
              <Zap className="h-3 w-3 text-amber-400" />
              <span>{visiblePopups.length} Live Alerts</span>
              <button
                type="button"
                onClick={() => setVisiblePopups([])}
                className="ml-1 rounded px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
              >
                Clear all
              </button>
            </div>
          )}

          {visiblePopups.map((alert) => {
            const isIndex = alert.kind === 'INDEX_SPIKE';
            const isBull = String(alert.direction || '').includes('BUY') ||
              String(alert.direction || '').includes('SURGE') ||
              Number(alert.deltaPts ?? alert.dayChangePct ?? 0) >= 0;

            return (
              <div
                key={alert.id}
                className={`pointer-events-auto w-full rounded-2xl border p-3.5 shadow-[0_14px_40px_rgba(2,6,23,0.75)] backdrop-blur-xl transition-all ${
                  isIndex
                    ? 'border-amber-400/60 bg-gradient-to-br from-amber-950/95 via-slate-950/95 to-slate-900/95'
                    : isBull
                      ? 'border-emerald-400/50 bg-gradient-to-br from-emerald-950/90 via-slate-950/95 to-slate-900/95'
                      : 'border-rose-400/50 bg-gradient-to-br from-rose-950/90 via-slate-950/95 to-slate-900/95'
                }`}
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider ${
                        isIndex
                          ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                          : isBull
                            ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                            : 'bg-rose-500/25 text-rose-200 border border-rose-400/40'
                      }`}
                    >
                      <Zap className="h-3 w-3" />
                      {isIndex ? 'SUDDEN INDEX MOVE' : 'FAST MOVING STOCK'}
                    </span>
                    <span className="text-[10px] font-medium text-slate-400">
                      {alert.triggeredAtIst}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => dismissPopup(alert.id)}
                    aria-label="Dismiss popup alert"
                    className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Symbol + Price + Move */}
                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-base font-extrabold tracking-tight text-white">
                        {alert.symbol}
                      </span>
                      {isBull ? (
                        <TrendingUp className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <TrendingDown className="h-4 w-4 text-rose-400" />
                      )}
                    </div>
                    <p
                      className={`text-[11px] font-bold ${
                        isIndex
                          ? 'text-amber-300'
                          : isBull
                            ? 'text-emerald-300'
                            : 'text-rose-300'
                      }`}
                    >
                      {alert.direction}
                    </p>
                  </div>

                  <div className="text-right">
                    <div className="text-sm font-bold text-white">
                      {isIndex
                        ? Number(alert.ltp || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })
                        : formatInr(alert.ltp)}
                    </div>
                    <div
                      className={`text-xs font-extrabold ${
                        Number(alert.deltaPct ?? alert.dayChangePct ?? 0) >= 0
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {isIndex ? (
                        <>
                          {alert.deltaPts > 0 ? '+' : ''}
                          {alert.deltaPts} pts ({alert.deltaPct > 0 ? '+' : ''}
                          {alert.deltaPct}%)
                        </>
                      ) : (
                        <>
                          {alert.dayChangePct > 0 ? '+' : ''}
                          {alert.dayChangePct}% · ₹{alert.turnoverCr} Cr
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Setup Details */}
                {isIndex ? (
                  <div className="mt-2.5 grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-black/30 px-2.5 py-2 text-[11px]">
                    <div>
                      <span className="text-slate-400">Options Bias</span>
                      <p className="font-bold text-amber-200">{alert.optionBias}</p>
                    </div>
                    <div className="text-right">
                      <span className="text-slate-400">Day Change</span>
                      <p
                        className={`font-bold ${
                          Number(alert.dayChangePct) >= 0 ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {Number(alert.dayChangePct) > 0 ? '+' : ''}
                        {alert.dayChangePct}%
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2.5 grid grid-cols-4 gap-1 rounded-xl border border-white/10 bg-black/35 px-2 py-2 text-center text-[10px]">
                    <div>
                      <span className="block text-slate-400">Entry</span>
                      <span className="font-bold text-cyan-200">
                        {String(alert.entryZone || '').split('–')[0]?.trim() || formatInr(alert.ltp)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-slate-400">Stop Loss</span>
                      <span className="font-bold text-rose-300">{formatInr(alert.stopLoss)}</span>
                    </div>
                    <div>
                      <span className="block text-slate-400">Target 1</span>
                      <span className="font-bold text-emerald-300">{formatInr(alert.target1)}</span>
                    </div>
                    <div>
                      <span className="block text-slate-400">Target 2</span>
                      <span className="font-bold text-emerald-200">{formatInr(alert.target2)}</span>
                    </div>
                  </div>
                )}

                <p className="mt-2 text-[11px] leading-snug text-slate-300">{alert.catalyst}</p>

                {/* Quick Action Bar */}
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {onSelectSymbol && (
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSymbol(alert.symbol === 'BANKNIFTY' ? 'BANKNIFTY' : alert.symbol);
                          setDrawerOpen(false);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-400/35 bg-blue-500/20 px-2.5 py-1 text-[11px] font-semibold text-blue-200 hover:bg-blue-500/30"
                      >
                        <LineChart className="h-3 w-3" />
                        Chart
                      </button>
                    )}
                    {onAskAi && (
                      <button
                        type="button"
                        onClick={() => onAskAi(alert.symbol)}
                        className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                      >
                        <Bot className="h-3 w-3" />
                        Ask OK JAANU
                      </button>
                    )}
                  </div>
                  {alert.riskReward && (
                    <span className="rounded-md bg-white/5 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                      R:R {alert.riskReward}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Compact Floating Radar Launcher (Bottom-Left) */}
      <button
        type="button"
        onClick={() => setDrawerOpen((prev) => !prev)}
        className="fixed bottom-3 left-3 z-40 inline-flex items-center gap-2 rounded-2xl border border-emerald-400/35 bg-slate-950/90 px-2.5 py-2 text-left text-[11px] font-bold text-white shadow-[0_12px_36px_rgba(2,6,23,0.7)] backdrop-blur-xl transition-all hover:border-emerald-400/70 hover:bg-slate-900 sm:bottom-5 sm:left-5 sm:gap-2.5 sm:px-3.5 sm:py-2.5 sm:text-xs"
      >
        <span className="relative flex h-2.5 w-2.5 shrink-0">
          {!stats.paused && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
          )}
          <span
            className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
              stats.paused ? 'bg-amber-400' : 'bg-emerald-400'
            }`}
          />
        </span>
        <div>
          <div className="flex items-center gap-1.5">
            <span>Radar</span>
            <span className="hidden sm:inline">Live</span>
            <span className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-300">
              {activatedStocks.length} Fast
            </span>
          </div>
          {niftyQuote && (
            <div className="mt-0.5 hidden items-center gap-2 text-[10px] font-medium text-slate-300 sm:flex">
              <span>
                NIFTY{' '}
                <strong className={niftyQuote.dayChangePct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                  {niftyQuote.ltp} ({niftyQuote.dayChangePct > 0 ? '+' : ''}
                  {niftyQuote.dayChangePct}%)
                </strong>
              </span>
              {bankQuote && (
                <span>
                  · BN{' '}
                  <strong className={bankQuote.dayChangePct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                    {bankQuote.ltp}
                  </strong>
                </span>
              )}
            </div>
          )}
        </div>
      </button>

      {/* Expandable Live Fast-Movers Radar Drawer */}
      {drawerOpen && (
        <div className="fixed bottom-16 left-3 z-40 flex max-h-[74vh] w-[calc(100vw-1.5rem)] max-w-[440px] flex-col overflow-hidden rounded-2xl border border-emerald-400/30 bg-slate-950/95 shadow-[0_24px_80px_rgba(2,6,23,0.9)] backdrop-blur-xl sm:bottom-20 sm:left-5 sm:max-h-[78vh] sm:w-[calc(100vw-2.5rem)]">
          {/* Header */}
          <div className="border-b border-white/10 bg-gradient-to-r from-emerald-950/70 via-slate-950 to-slate-950 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio className="h-4 w-4 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-extrabold text-white">
                    NIFTY 100 Live Momentum Radar
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Continuous High-Liquidity Scanner &amp; Index Spike Detector
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Controls Row */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/30 p-0.5 text-[10px]">
                <span className="px-1.5 text-slate-400">Popup Corner:</span>
                {CORNER_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleChangeCorner(opt.id)}
                    className={`rounded px-2 py-1 font-semibold transition ${
                      corner === opt.id
                        ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleToggleSound}
                  title={soundEnabled ? 'Mute popup alert tone' : 'Unmute popup alert tone'}
                  className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:bg-white/10"
                >
                  {soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-emerald-300" /> : <VolumeX className="h-3.5 w-3.5 text-slate-400" />}
                </button>
                <button
                  type="button"
                  onClick={handleTogglePause}
                  title={stats.paused ? 'Resume live scanning' : 'Pause live scanning'}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-white/10"
                >
                  {stats.paused ? <Play className="h-3 w-3 text-emerald-400" /> : <Pause className="h-3 w-3 text-amber-300" />}
                  {stats.paused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={() => fetchMonitor(true)}
                  disabled={scanning}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-400/30 bg-blue-500/15 px-2 py-1 text-[10px] font-semibold text-blue-200 hover:bg-blue-500/25 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${scanning ? 'animate-spin' : ''}`} />
                  Scan Now
                </button>
                <button
                  type="button"
                  onClick={handlePreviewPopup}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  <Bell className="h-3 w-3" />
                  Test Popup
                </button>
              </div>
            </div>
          </div>

          {/* Drawer Body */}
          <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
            {/* NIFTY & BANKNIFTY Sudden Move Meters */}
            <div className="grid grid-cols-2 gap-2.5">
              {[niftyQuote, bankQuote].map((idxQ, i) => {
                const label = idxQ?.symbol || (i === 0 ? 'NIFTY' : 'BANKNIFTY');
                const isUp = Number(idxQ?.dayChangePct || 0) >= 0;
                return (
                  <div
                    key={label}
                    className={`rounded-xl border p-2.5 ${
                      idxQ?.triggered
                        ? 'border-amber-400/60 bg-amber-500/10'
                        : 'border-white/10 bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-extrabold text-white">{label}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                          idxQ?.triggered
                            ? 'bg-amber-500/30 text-amber-200'
                            : 'bg-white/10 text-slate-300'
                        }`}
                      >
                        {idxQ?.speedLabel || 'SCANNING'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-baseline justify-between">
                      <span className="text-sm font-extrabold text-white">
                        {idxQ?.ltp ? Number(idxQ.ltp).toLocaleString('en-IN') : '—'}
                      </span>
                      <span className={`text-[11px] font-bold ${isUp ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {idxQ ? `${idxQ.dayChangePct > 0 ? '+' : ''}${idxQ.dayChangePct}%` : '—'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                      <span>Live Δ: {idxQ?.recentDeltaPts || 0} pts</span>
                      <span>±{idxQ?.thresholdPts || (label === 'NIFTY' ? 22 : 60)} pt trigger</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Coverage Bar */}
            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-[11px] text-slate-300">
              <div className="flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5 text-emerald-400" />
                <span>
                  Tracking <strong>{stats.trackedCount || 0}</strong> / {stats.totalUniverse || 100} NIFTY 100
                </span>
              </div>
              <span className="text-[10px] text-slate-400">
                {stats.marketSession || 'SCANNING'} · {stats.lastSweepIst || 'Warming up'}
              </span>
            </div>

            {/* Fast Moving High Liquidity Stocks List */}
            <div>
              <div className="mb-2 flex items-center justify-between text-xs font-bold text-slate-200">
                <span>Top Fast-Moving High Liquidity Stocks</span>
                <span className="text-[10px] font-medium text-emerald-300">
                  {activatedStocks.length} Activated
                </span>
              </div>

              {topFastMovers.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-center text-xs text-slate-400">
                  Scanning NIFTY 100 live quotes &amp; turnover liquidity...
                </div>
              ) : (
                <div className="space-y-2">
                  {topFastMovers.slice(0, 12).map((stock) => {
                    const isBull = stock.direction === 'BUY MOMENTUM';
                    return (
                      <div
                        key={stock.symbol}
                        className={`rounded-xl border p-2.5 transition ${
                          stock.isActivated
                            ? isBull
                              ? 'border-emerald-400/40 bg-emerald-500/[0.08]'
                              : 'border-rose-400/40 bg-rose-500/[0.08]'
                            : 'border-white/10 bg-white/[0.02]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-extrabold text-white">{stock.symbol}</span>
                            {stock.isActivated && (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-extrabold text-amber-200">
                                ACTIVE
                              </span>
                            )}
                            <span className="text-[10px] text-slate-400">
                              ₹{stock.turnoverCr} Cr
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-right">
                            <span className="text-xs font-bold text-white">{formatInr(stock.ltp)}</span>
                            <span
                              className={`text-[11px] font-extrabold ${
                                stock.dayChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {stock.dayChangePct > 0 ? '+' : ''}
                              {stock.dayChangePct}%
                            </span>
                          </div>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-300">
                          <span>
                            SL <strong className="text-rose-300">{formatInr(stock.stopLoss)}</strong> · T1{' '}
                            <strong className="text-emerald-300">{formatInr(stock.target1)}</strong> · T2{' '}
                            <strong className="text-emerald-200">{formatInr(stock.target2)}</strong>
                          </span>
                          <div className="flex items-center gap-1.5">
                            {onSelectSymbol && (
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectSymbol(stock.symbol);
                                  setDrawerOpen(false);
                                }}
                                className="rounded bg-blue-500/20 px-2 py-0.5 text-[10px] font-semibold text-blue-200 hover:bg-blue-500/30"
                              >
                                Chart
                              </button>
                            )}
                            {onAskAi && (
                              <button
                                type="button"
                                onClick={() => {
                                  onAskAi(stock.symbol);
                                  setDrawerOpen(false);
                                }}
                                className="rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                              >
                                Ask AI
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

