import { Clock, PauseCircle, Play, Power, RotateCcw, ShieldAlert } from 'lucide-react';

export default function KillSwitchBanner({
  killSwitch = null,
  scopeName = 'Live Feeds',
  isAdmin = false,
  busy = false,
  onAction = null,
  compact = false,
}) {
  if (!killSwitch?.killed) return null;

  return (
    <div
      role="status"
      className={`glass-panel rounded-2xl border border-rose-400/45 bg-gradient-to-r from-rose-950/75 via-slate-950/85 to-amber-950/60 ${
        compact ? 'px-3.5 py-2.5' : 'p-5 sm:p-6'
      } shadow-[0_12px_36px_-14px_rgba(244,63,94,0.45)]`}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div
            className={`flex shrink-0 items-center justify-center rounded-xl border border-rose-400/50 bg-rose-500/20 text-rose-200 ${
              compact ? 'h-8 w-8' : 'h-11 w-11'
            }`}
          >
            {killSwitch.isHoliday ? (
              <ShieldAlert className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
            ) : (
              <Power className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
            )}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/50 bg-rose-500/25 px-2.5 py-0.5 text-[10px] font-black tracking-wider text-rose-100 uppercase">
                <PauseCircle className="h-3 w-3" />
                Master Kill Switch ON · Last Scanned Results
              </span>
              <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                {scopeName}
              </span>
            </div>
            <h3 className={`${compact ? 'text-xs' : 'text-sm sm:text-base'} font-extrabold text-white`}>
              {killSwitch.reasonLabel || 'Live updates paused — showing the last scanned results read-only.'}
            </h3>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 text-amber-300" />
                {killSwitch.nextTransitionLabel || 'Schedule: 09:15 AM – 04:00 PM IST (Mon–Fri, excl. NSE Holidays)'}
              </span>
              {killSwitch.istTimeLabel && (
                <span className="text-slate-400">IST: {killSwitch.istTimeLabel}</span>
              )}
            </p>
          </div>
        </div>

        {isAdmin && typeof onAction === 'function' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction('restart')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/55 bg-emerald-500/25 px-3.5 py-2 text-xs font-extrabold text-emerald-100 transition hover:bg-emerald-500/35 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {busy ? 'Restarting...' : 'Restart Website'}
            </button>
            {killSwitch.mode !== 'AUTO' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onAction('auto')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/45 bg-cyan-500/15 px-3 py-2 text-xs font-bold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Auto (09:15–16:00)
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

