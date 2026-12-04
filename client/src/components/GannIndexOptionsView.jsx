import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  BellRing,
  Clock,
  Grid3x3,
  RefreshCw,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  formatDateTime,
  formatINR,
  formatTimeOnly,
} from '../utils/formatters.js';
import GannSignalBoards from './GannSignalBoards.jsx';

export default function GannIndexOptionsView({
  scanData,
  loading = false,
  syncing = false,
  error = '',
  marketOpen = false,
  autoRefresh = true,
  onToggleAutoRefresh,
  onManualSync,
  onResetState,
  onBackToStocks,
  soundEnabled = true,
  onToggleSound,
  toasts = [],
  onDismissToast,
}) {
  const [desktopPerm, setDesktopPerm] = useState(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );

  const summary = scanData?.summary || {};
  const intimations = scanData?.intimations || [];
  const activeIntimations = useMemo(
    () => intimations.filter((i) => i.eventType !== 'REMOVED'),
    [intimations]
  );

  const handleEnableDesktopAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setDesktopPerm(perm);
    } catch {
      // ignore permission prompt error
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Intimation Pop-ups when any of the 6 Index/Future scripts keeps accurate Gann H/L */}
      {toasts.length > 0 && (
        <div className="fixed top-20 right-4 z-50 flex w-[min(92vw,24rem)] flex-col gap-2">
          {toasts.map((t) => {
            const isBuy = t.side === 'BUY';
            const isRemoved = t.eventType === 'REMOVED';
            return (
              <div
                key={t.id}
                className={`rounded-2xl border p-3.5 shadow-2xl backdrop-blur-xl transition-all ${
                  isRemoved
                    ? 'border-amber-400/50 bg-[#171104]/95 text-amber-100'
                    : isBuy
                      ? 'border-emerald-400/50 bg-[#051a12]/95 text-emerald-100'
                      : 'border-rose-400/50 bg-[#1c0610]/95 text-rose-100'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold">
                    <BellRing className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                    <span>
                      {isRemoved
                        ? 'Gann Broken'
                        : t.eventType === 'TARGET_HIT'
                          ? 'Target Hit Intimation'
                          : 'Kept Accurate Intimation'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDismissToast?.(t.id)}
                    className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white"
                    title="Dismiss intimation"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="mt-1 text-[11px] font-semibold leading-snug text-white">
                  {t.message}
                </p>
                <div className="mt-2 flex items-center justify-between gap-2 text-[10px] opacity-90 tabular-nums">
                  <span>
                    Entry {t.entryTime ? formatTimeOnly(t.entryTime) : '—'} · LTP {formatINR(t.currentLtp)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Header & Summary Strip */}
      <div className="glass-panel-glow rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 via-fuchsia-500 to-cyan-400 text-white shadow-lg shadow-fuchsia-500/30">
              <Grid3x3 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold tracking-tight text-white">
                  Gann Square of 9 — Index Options &amp; Futures Scanner (6 Scripts)
                </h2>
                <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                  {scanData?.totalTracked ?? 6} SCRIPTS MONITORED
                </span>
                <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-200">
                  STRICT ≤ 0.002% ERROR FILTER
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Monitoring NIFTY, NIFTY FUT, SENSEX, SENSEX FUT, BANKNIFTY &amp; BANKNIFTY FUT — intimates immediately when kept accurate &amp; drops on High/Low break
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onBackToStocks && (
              <button
                type="button"
                onClick={onBackToStocks}
                className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/25 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                NIFTY 500 Scan
              </button>
            )}

            <button
              type="button"
              onClick={onToggleSound}
              title={soundEnabled ? 'Mute Gann Intimation Chime' : 'Unmute Gann Intimation Chime'}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                soundEnabled
                  ? 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
                  : 'border-slate-700 bg-white/5 text-slate-400'
              }`}
            >
              {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              {soundEnabled ? 'Intimation Sound ON' : 'Muted'}
            </button>

            {desktopPerm !== 'unsupported' && desktopPerm !== 'granted' && (
              <button
                type="button"
                onClick={handleEnableDesktopAlerts}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/20"
              >
                <Bell className="h-3.5 w-3.5" />
                Desktop Alerts
              </button>
            )}

            <button
              type="button"
              onClick={onResetState}
              disabled={syncing}
              title="Reset today's broken high/low removal watch for the 6 scripts"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-amber-400/40 hover:text-amber-200 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Watch
            </button>

            <button
              type="button"
              onClick={onToggleAutoRefresh}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                !marketOpen
                  ? 'border-slate-700 bg-slate-900 text-slate-400'
                  : autoRefresh
                    ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                    : 'border-blue-400/20 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {!marketOpen ? 'Market Closed · Saved Scan' : autoRefresh ? 'Live Track (10s)' : 'Auto Paused'}
            </button>

            <button
              type="button"
              onClick={onManualSync}
              disabled={syncing}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Scanning 6 Scripts...' : 'Scan Index Options'}
            </button>
          </div>
        </div>

        {/* 4 Summary KPI Boxes */}
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4 tabular-nums">
          <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5">
            <div className="text-[10px] font-bold text-slate-400 uppercase">Index &amp; Futures Monitored</div>
            <div className="mt-1 text-2xl font-extrabold text-white">{scanData?.totalTracked ?? 6}</div>
            <div className="text-[10px] text-cyan-300">
              {scanData?.fetchedAt ? `Updated ${formatDateTime(scanData.fetchedAt)}` : 'Live NSE/BSE Feed'}
            </div>
          </div>

          <div className="rounded-xl border border-rose-400/25 bg-rose-500/[0.08] p-3.5">
            <div className="text-[10px] font-bold text-rose-300 uppercase">Gann SELL (Res High)</div>
            <div className="mt-1 text-2xl font-extrabold text-rose-300">
              {summary.sellTriggeredCount ?? 0}
            </div>
            <div className="text-[10px] text-slate-400">Accurate High = Gann Resistance</div>
          </div>

          <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.08] p-3.5">
            <div className="text-[10px] font-bold text-emerald-300 uppercase">Gann BUY (Sup Low)</div>
            <div className="mt-1 text-2xl font-extrabold text-emerald-300">
              {summary.buyTriggeredCount ?? 0}
            </div>
            <div className="text-[10px] text-slate-400">Accurate Low = Gann Support</div>
          </div>

          <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.08] p-3.5">
            <div className="text-[10px] font-bold text-amber-300 uppercase">Removed (Crossed H/L)</div>
            <div className="mt-1 text-2xl font-extrabold text-amber-200">
              {summary.removedCount ?? 0}
            </div>
            <div className="text-[10px] text-slate-400">Immediately dropped on break</div>
          </div>
        </div>
      </div>

      {/* Live Kept-Accurate Intimations Banner */}
      <div
        className={`glass-panel rounded-2xl border p-4 ${
          activeIntimations.length > 0
            ? 'border-cyan-400/45 bg-gradient-to-r from-cyan-500/10 via-fuchsia-500/10 to-amber-500/10'
            : 'border-blue-400/15'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-extrabold tracking-wide text-white uppercase">
            <BellRing
              className={`h-4 w-4 ${activeIntimations.length > 0 ? 'animate-pulse text-amber-300' : 'text-cyan-300'}`}
            />
            <span>Live Kept-Accurate Intimations ({intimations.length})</span>
          </div>
          <span className="text-[11px] text-slate-400">
            NIFTY · NIFTY FUT · SENSEX · SENSEX FUT · BANKNIFTY · BANKNIFTY FUT
          </span>
        </div>

        {intimations.length === 0 ? (
          <p className="mt-2 text-xs text-slate-400">
            No index/future script has kept an accurate ≤ 0.002% Gann level yet in this session — monitoring live High/Low and will intimate immediately upon entry.
          </p>
        ) : (
          <div className="mt-3 grid gap-2.5 md:grid-cols-2 tabular-nums">
            {intimations.map((item) => (
              <div
                key={item.id}
                className={`rounded-xl border p-3 text-xs ${
                  item.eventType === 'REMOVED'
                    ? 'border-amber-400/35 bg-amber-500/[0.07]'
                    : item.side === 'BUY'
                      ? 'border-emerald-400/35 bg-emerald-500/[0.08]'
                      : 'border-rose-400/35 bg-rose-500/[0.08]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-extrabold text-white">{item.displayName}</span>
                    {item.contractSymbol && (
                      <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                        {item.contractSymbol}
                      </span>
                    )}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        item.eventType === 'REMOVED'
                          ? 'bg-amber-400/20 text-amber-200'
                          : item.side === 'BUY'
                            ? 'bg-emerald-400/20 text-emerald-200'
                            : 'bg-rose-400/20 text-rose-200'
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-cyan-200">
                    {item.eventTime ? formatTimeOnly(item.eventTime) : '—'}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-snug text-slate-200">{item.message}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-400/35 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {loading && !scanData ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          Fetching live Index Spot &amp; Active Near-Month Futures quotes for all 6 scripts...
        </div>
      ) : (
        <GannSignalBoards
          scanData={scanData}
          entityLabel="Index & Futures"
          exportPrefix="ghost-trader-gann-index-options"
        />
      )}
    </div>
  );
}
