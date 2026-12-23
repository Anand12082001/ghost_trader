import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  BellOff,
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
import { useNseMarketOpen, useOnNseRegularOpen } from '../utils/marketHours.js';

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

export default function CornerMomentumMonitor({
  onSelectSymbol,
  onAskAi,
  onSnapshotUpdated = null,
  scannerData = null,
  scanner4hData = null,
  scanner1dData = null,
  siteKilled = false,
  onOpenScanner = null,
}) {
  const [snapshot, setSnapshot] = useState(null);
  const [visiblePopups, setVisiblePopups] = useState([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const marketOpen = useNseMarketOpen();
  const [soundEnabled, setSoundEnabled] = useState(() => {
    try {
      return localStorage.getItem('gt_monitor_sound') !== 'off';
    } catch {
      return true;
    }
  });
  const [popupsEnabled, setPopupsEnabled] = useState(() => {
    try {
      return localStorage.getItem('gt_popups_enabled') !== 'off';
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
  const seenScannerIdsRef = useRef(new Set());
  const firstBootRef = useRef(true);
  const firstScannerBootRef = useRef(true);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const popupsEnabledRef = useRef(popupsEnabled);
  popupsEnabledRef.current = popupsEnabled;

  // Combine Scanner 1 (1H->15m) + Scanner 2 (4H->1H) + Scanner 3 (1D->4H) filtered scripts touching for the 1st time after signal came
  const scannerFirstTouchAlerts = [];
  for (const scanPayload of [scannerData, scanner4hData, scanner1dData]) {
    const rawAlerts = Array.isArray(scanPayload?.radarFirstTouchAlerts)
      ? scanPayload.radarFirstTouchAlerts
      : [];
    for (const a of rawAlerts) {
      if (a && a.id) scannerFirstTouchAlerts.push(a);
    }
  }
  const scannerAlertsSig = scannerFirstTouchAlerts.map((a) => a.id).join('|');

  useEffect(() => {
    if (scannerFirstTouchAlerts.length === 0) {
      if (scannerData || scanner4hData || scanner1dData) firstScannerBootRef.current = false;
      return;
    }

    if (firstScannerBootRef.current) {
      firstScannerBootRef.current = false;
      scannerFirstTouchAlerts.forEach((a) => seenScannerIdsRef.current.add(a.id));
      const bootScannerPopups = scannerFirstTouchAlerts.slice(0, 2);
      if (!siteKilled && popupsEnabledRef.current && bootScannerPopups.length > 0) {
        setVisiblePopups((prev) => {
          const merged = [
            ...bootScannerPopups,
            ...prev.filter((p) => !bootScannerPopups.some((b) => b.id === p.id)),
          ];
          return merged.slice(0, 5);
        });
      }
      return;
    }

    const freshScannerAlerts = [];
    for (const a of scannerFirstTouchAlerts) {
      if (!seenScannerIdsRef.current.has(a.id)) {
        seenScannerIdsRef.current.add(a.id);
        freshScannerAlerts.push(a);
      }
    }

    if (!siteKilled && freshScannerAlerts.length > 0 && popupsEnabledRef.current) {
      if (soundEnabledRef.current) {
        playAlertTone(false);
      }
      setVisiblePopups((prev) => {
        const merged = [
          ...freshScannerAlerts,
          ...prev.filter((p) => !freshScannerAlerts.some((f) => f.id === p.id)),
        ];
        return merged.slice(0, 5);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scannerAlertsSig, Boolean(scannerData), Boolean(scanner4hData), Boolean(scanner1dData)]);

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

  const handleTogglePopups = () => {
    setPopupsEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('gt_popups_enabled', next ? 'on' : 'off');
      } catch {
        // ignore
      }
      if (!next) {
        setVisiblePopups([]);
      }
      return next;
    });
  };

  const ingestSnapshot = useCallback((data) => {
    if (!data) return;
    setSnapshot(data);
    onSnapshotUpdated?.(data);
    const incomingAlerts = Array.isArray(data.alerts)
      ? data.alerts.filter((a) => a && a.kind !== 'INDEX_SPIKE')
      : [];
    if (incomingAlerts.length === 0) {
      firstBootRef.current = false;
      return;
    }

    if (firstBootRef.current) {
      firstBootRef.current = false;
      const bootAlerts = incomingAlerts.slice(0, 2);
      incomingAlerts.forEach((a) => seenIdsRef.current.add(a.id));
      if (!siteKilled && popupsEnabledRef.current && bootAlerts.length > 0) {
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

    if (!siteKilled && freshAlerts.length > 0 && popupsEnabledRef.current) {
      if (soundEnabledRef.current) {
        playAlertTone(false);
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
    [ingestSnapshot, onSnapshotUpdated]
  );

  useEffect(() => {
    fetchMonitor(false);
    // Pause background memory polling when market is closed or Master Kill Switch is ON; last snapshot remains visible
    if (!marketOpen || siteKilled) return undefined;
    // Server sweeps quotes periodically; poll memory snapshot every 60s while tab is visible to keep Vercel usage low
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      fetchMonitor(false);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [fetchMonitor, marketOpen, siteKilled]);

  useOnNseRegularOpen(() => {
    if (!siteKilled) {
      void fetchMonitor(true);
    }
  });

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
    if (!popupsEnabled) {
      setPopupsEnabled(true);
      try {
        localStorage.setItem('gt_popups_enabled', 'on');
      } catch {
        // ignore
      }
    }
    const firstTouchSample = scannerFirstTouchAlerts[0];
    const topMover = snapshot?.activatedStocks?.[0] || snapshot?.topFastMovers?.[0];
    const previewId = `PREVIEW-${Date.now()}`;
    const previewAlert = firstTouchSample
      ? {
          ...firstTouchSample,
          id: previewId,
          catalyst: `${firstTouchSample.catalyst} (Popup Preview)`,
          isPreview: true,
        }
      : topMover
      ? {
          id: previewId,
          kind: 'FAST_MOVING_STOCK',
          severity: 'HIGH',
          symbol: topMover.symbol,
          direction: topMover.direction,
          ltp: topMover.ltp,
          dayChangePct: topMover.dayChangePct,
          shortMovePct: topMover.shortMovePct || 3.42,
          windowMinutes: topMover.windowMinutes || 6,
          turnoverCr: topMover.turnoverCr > 50 ? topMover.turnoverCr : 84.5,
          entryZone: topMover.entryZone,
          stopLoss: topMover.stopLoss,
          target1: topMover.target1,
          target2: topMover.target2,
          riskReward: topMover.riskReward,
          triggeredAtIst: snapshot?.monitorStats?.istTime || 'Live Preview',
          catalyst: `${topMover.catalyst} (Popup Preview)`,
          isPreview: true,
        }
      : {
          id: previewId,
          kind: 'FAST_MOVING_STOCK',
          severity: 'HIGH',
          symbol: 'RELIANCE',
          direction: 'BUY MOMENTUM',
          ltp: 1418.5,
          dayChangePct: 3.42,
          shortMovePct: 3.42,
          windowMinutes: 6,
          turnoverCr: 185.4,
          entryZone: '₹1416.40 – ₹1420.60',
          stopLoss: 1404.2,
          target1: 1435.0,
          target2: 1452.5,
          riskReward: '1:1.2',
          triggeredAtIst: snapshot?.monitorStats?.istTime || 'Live Preview',
          catalyst: '+3.42% in 6m · Turnover ₹185.4 Cr · High Volume (Preview)',
          isPreview: true,
        };

    if (soundEnabled) playAlertTone(false);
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
      {popupsEnabled && visiblePopups.length > 0 && (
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
            const isScannerFirstTouch = alert.kind === 'SCANNER_FIRST_TOUCH';
            const isBull = isScannerFirstTouch
              ? alert.signal === 'BUY'
              : String(alert.direction || '').includes('BUY') ||
                String(alert.direction || '').includes('SURGE') ||
                Number(alert.deltaPts ?? alert.dayChangePct ?? 0) >= 0;

            return (
              <div
                key={alert.id}
                className={`pointer-events-auto w-full rounded-2xl border p-3.5 shadow-[0_14px_40px_rgba(2,6,23,0.75)] backdrop-blur-xl transition-all ${
                  isScannerFirstTouch
                    ? isBull
                      ? 'border-cyan-400/65 bg-gradient-to-br from-cyan-950/95 via-slate-950/95 to-slate-900/95'
                      : 'border-fuchsia-400/65 bg-gradient-to-br from-fuchsia-950/95 via-slate-950/95 to-slate-900/95'
                    : isIndex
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
                        isScannerFirstTouch
                          ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/45'
                          : isIndex
                            ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                            : isBull
                              ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                              : 'bg-rose-500/25 text-rose-200 border border-rose-400/40'
                      }`}
                    >
                      <Zap className="h-3 w-3" />
                      {isScannerFirstTouch
                        ? `${
                            alert.preset === '1d_4h'
                              ? 'SCANNER 3 (1D→4H)'
                              : alert.preset === '4h_1h'
                                ? 'SCANNER 2 (4H→1H)'
                                : 'SCANNER 1 (1H→15m)'
                          } · 1ST TOUCH`
                        : isIndex
                          ? 'SUDDEN INDEX MOVE'
                          : `HIGH VOL · >3% (${alert.windowMinutes || '5–10'}m)`}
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
                      {isScannerFirstTouch && (
                        <span className="inline-flex h-5 w-5 shrink-0 overflow-hidden rounded-md border border-emerald-400/70 bg-black/80 shadow-[0_0_10px_rgba(16,185,129,0.45)]">
                          <img
                            src="/logos/ghost-trader-candlestick.jpg"
                            alt="Ghost Trader Today Touch"
                            className="h-full w-full object-cover"
                          />
                        </span>
                      )}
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
                      {isScannerFirstTouch ? (
                        <>
                          {alert.exchange === 'MCX' ? 'MCX · ' : ''}Gap {alert.liveDistancePct ?? 0}% · 0 before
                        </>
                      ) : isIndex ? (
                        <>
                          {alert.deltaPts > 0 ? '+' : ''}
                          {alert.deltaPts} pts ({alert.deltaPct > 0 ? '+' : ''}
                          {alert.deltaPct}%)
                        </>
                      ) : (
                        <>
                          {Number(alert.shortMovePct ?? alert.dayChangePct ?? 0) > 0 ? '+' : ''}
                          {alert.shortMovePct ?? alert.dayChangePct}% ({alert.windowMinutes || '5–10'}m) · ₹{alert.turnoverCr} Cr
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Setup Details */}
                {isScannerFirstTouch ? (
                  <div className="mt-2.5 grid grid-cols-4 gap-1 rounded-xl border border-white/10 bg-black/35 px-2 py-2 text-center text-[10px]">
                    <div>
                      <span className="block text-slate-400">Entry</span>
                      <span className="font-bold text-white">{formatInr(alert.entryPrice ?? alert.ltp)}</span>
                    </div>
                    <div>
                      <span className="block text-slate-400">SL (0.5%)</span>
                      <span className="font-bold text-rose-300">{formatInr(alert.stopLoss)}</span>
                    </div>
                    <div>
                      <span className="block text-slate-400">Target (1%)</span>
                      <span className="font-bold text-emerald-300">{formatInr(alert.target)}</span>
                    </div>
                    <div>
                      <span className="block text-slate-400">POP %</span>
                      <span className="font-bold text-cyan-200">{alert.popPct != null ? `${alert.popPct}%` : '—'}</span>
                    </div>
                  </div>
                ) : isIndex ? (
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
                    {onSelectSymbol && alert.exchange !== 'MCX' && (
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
                    {isScannerFirstTouch && onOpenScanner && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenScanner(alert.preset);
                          setDrawerOpen(false);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30"
                      >
                        <Radio className="h-3 w-3" />
                        Scanner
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

      {/* Compact Floating Radar Launcher & Direct Pop-Up Enable/Disable Pill (Bottom-Left) */}
      <div className="fixed bottom-3 left-3 z-40 flex items-center gap-2 sm:bottom-5 sm:left-5">
        <button
          type="button"
          onClick={() => setDrawerOpen((prev) => !prev)}
          className="inline-flex items-center gap-2 rounded-2xl border border-emerald-400/35 bg-slate-950/90 px-2.5 py-2 text-left text-[11px] font-bold text-white shadow-[0_12px_36px_rgba(2,6,23,0.7)] backdrop-blur-xl transition-all hover:border-emerald-400/70 hover:bg-slate-900 sm:gap-2.5 sm:px-3.5 sm:py-2.5 sm:text-xs"
        >
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            {!stats.paused && marketOpen && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            )}
            <span
              className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                stats.paused || !marketOpen ? 'bg-amber-400' : 'bg-emerald-400'
              }`}
            />
          </span>
          <div>
            <div className="flex items-center gap-1.5">
              <span>Radar</span>
              <span className="hidden sm:inline">{marketOpen ? '2m' : 'Closed'}</span>
              <span className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-300">
                {activatedStocks.length} Fast
              </span>
              {scannerFirstTouchAlerts.length > 0 && (
                <span className="rounded-md bg-cyan-500/25 px-1.5 py-0.5 text-[10px] font-extrabold text-cyan-200">
                  {scannerFirstTouchAlerts.length} 1st Touch
                </span>
              )}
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

        <button
          type="button"
          onClick={handleTogglePopups}
          aria-pressed={popupsEnabled}
          title={popupsEnabled ? 'Disable pop-up notifications' : 'Enable pop-up notifications'}
          className={`inline-flex items-center gap-1.5 rounded-2xl border px-3 py-2.5 text-[11px] font-extrabold shadow-[0_12px_36px_rgba(2,6,23,0.7)] backdrop-blur-xl transition-all sm:text-xs ${
            popupsEnabled
              ? 'border-emerald-400/45 bg-emerald-950/90 text-emerald-200 hover:bg-emerald-900/90'
              : 'border-rose-400/45 bg-slate-950/90 text-rose-300 hover:bg-rose-950/70'
          }`}
        >
          {popupsEnabled ? <Bell className="h-3.5 w-3.5 text-emerald-300" /> : <BellOff className="h-3.5 w-3.5 text-rose-400" />}
          <span>{popupsEnabled ? 'Pop-ups ON' : 'Pop-ups OFF'}</span>
        </button>
      </div>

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
                    NIFTY 100 Strict Momentum Radar
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    2m Check · &gt;3% Move (5–10m) · &gt;₹50 Cr Turnover · High Vol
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
                <span className="px-1.5 text-slate-400">Corner:</span>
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

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTogglePopups}
                  aria-pressed={popupsEnabled}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-bold transition ${
                    popupsEnabled
                      ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                      : 'border-rose-400/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                  }`}
                >
                  {popupsEnabled ? <Bell className="h-3 w-3" /> : <BellOff className="h-3 w-3" />}
                  {popupsEnabled ? 'Pop-ups: Enabled' : 'Pop-ups: Disabled'}
                </button>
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
                  title={stats.paused ? 'Resume 2m scanning' : 'Pause 2m scanning'}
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
            {/* Active Pop-Up Trigger Rules Box */}
            <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/[0.06] px-3 py-2.5 text-[11px]">
              <div className="flex items-center justify-between font-bold text-cyan-200">
                <span>Strict Pop-Up Trigger Conditions</span>
                <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px]">
                  Every 2m Check
                </span>
              </div>
              <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[10px] text-slate-300">
                <div className="rounded-lg bg-black/35 px-2 py-1">
                  <div className="text-slate-400">5–10m Move</div>
                  <div className="font-extrabold text-white">&gt; 3.0%</div>
                </div>
                <div className="rounded-lg bg-black/35 px-2 py-1">
                  <div className="text-slate-400">Liquidity</div>
                  <div className="font-extrabold text-white">&gt; ₹50 Cr</div>
                </div>
                <div className="rounded-lg bg-black/35 px-2 py-1">
                  <div className="text-slate-400">Volume</div>
                  <div className="font-extrabold text-white">High (≥ 1L)</div>
                </div>
              </div>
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

            {/* Scanner 1 & 2 First-Touch Filtered Signals */}
            <div>
              <div className="mb-2 flex items-center justify-between text-xs font-bold text-slate-200">
                <span>Scanner 1 &amp; 2 · 1st Touch After Signal</span>
                <span className="text-[10px] font-bold text-cyan-300">
                  {scannerFirstTouchAlerts.length} Triggered
                </span>
              </div>
              {scannerFirstTouchAlerts.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3 text-center text-[11px] text-slate-400">
                  Monitoring Scanner 1 (1H→15m) &amp; Scanner 2 (4H→1H) for scripts touching Supertrend S/R for the 1st time after flip.
                </div>
              ) : (
                <div className="space-y-2">
                  {scannerFirstTouchAlerts.slice(0, 12).map((alert) => {
                    const isBuy = alert.signal === 'BUY';
                    return (
                      <div
                        key={alert.id}
                        className={`rounded-xl border p-2.5 ${
                          isBuy
                            ? 'border-cyan-400/45 bg-cyan-500/[0.08]'
                            : 'border-fuchsia-400/45 bg-fuchsia-500/[0.08]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex h-4 w-4 shrink-0 overflow-hidden rounded border border-emerald-400/70 bg-black/80">
                              <img
                                src="/logos/ghost-trader-candlestick.jpg"
                                alt="Ghost Trader"
                                className="h-full w-full object-cover"
                              />
                            </span>
                            <span className="text-xs font-extrabold text-white">{alert.symbol}</span>
                            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-bold text-cyan-200">
                              {alert.preset === '4h_1h' ? 'Scanner 2 (4H→1H)' : 'Scanner 1 (1H→15m)'}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[9px] font-black ${
                                isBuy ? 'bg-emerald-500/25 text-emerald-200' : 'bg-rose-500/25 text-rose-200'
                              }`}
                            >
                              {alert.signal} · 1st Touch
                            </span>
                          </div>
                          <span className="text-xs font-bold text-white">{formatInr(alert.ltp)}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-300">
                          <span>
                            Entry <strong className="text-white">{formatInr(alert.entryPrice)}</strong> · SL{' '}
                            <strong className="text-rose-300">{formatInr(alert.stopLoss)}</strong> · Tgt{' '}
                            <strong className="text-emerald-300">{formatInr(alert.target)}</strong>
                            {alert.popPct != null ? ` · POP ${alert.popPct}%` : ''}
                          </span>
                          <div className="flex items-center gap-1">
                            {onOpenScanner && (
                              <button
                                type="button"
                                onClick={() => {
                                  onOpenScanner();
                                  setDrawerOpen(false);
                                }}
                                className="rounded bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/30"
                              >
                                Scanner
                              </button>
                            )}
                            {onSelectSymbol && alert.exchange !== 'MCX' && (
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectSymbol(alert.symbol);
                                  setDrawerOpen(false);
                                }}
                                className="rounded bg-blue-500/20 px-2 py-0.5 text-[10px] font-semibold text-blue-200 hover:bg-blue-500/30"
                              >
                                Chart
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
                              ₹{stock.turnoverCr} Cr · {(Number(stock.volume || 0) / 100_000).toFixed(1)}L
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-right">
                            <span className="text-xs font-bold text-white">{formatInr(stock.ltp)}</span>
                            <span
                              className={`text-[11px] font-extrabold ${
                                (stock.windowMinutes > 0 ? stock.shortMovePct : stock.dayChangePct) >= 0
                                  ? 'text-emerald-400'
                                  : 'text-rose-400'
                              }`}
                            >
                              {stock.windowMinutes > 0
                                ? `${stock.shortMovePct > 0 ? '+' : ''}${stock.shortMovePct}% (${stock.windowMinutes}m)`
                                : `${stock.dayChangePct > 0 ? '+' : ''}${stock.dayChangePct}%`}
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

