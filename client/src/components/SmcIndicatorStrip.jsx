import { Layers, ShieldCheck, Zap } from 'lucide-react';

function smcColors(bias, confluence) {
  const b = String(bias || '').toUpperCase();
  const c = String(confluence || '').toUpperCase();
  const biasBadge =
    b === 'BULLISH'
      ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
      : b === 'BEARISH'
        ? 'border-rose-400/45 bg-rose-500/20 text-rose-200'
        : 'border-amber-400/40 bg-amber-500/15 text-amber-200';

  const confBadge =
    c === 'ALIGNED'
      ? 'border-emerald-300/60 bg-emerald-400/25 text-emerald-100'
      : c === 'CONFLICT'
        ? 'border-rose-400/50 bg-rose-500/20 text-rose-200'
        : 'border-white/15 bg-white/10 text-slate-300';

  const boxBorder =
    b === 'BULLISH'
      ? 'border-emerald-400/25 bg-[#041418]/90'
      : b === 'BEARISH'
        ? 'border-rose-400/25 bg-[#150814]/90'
        : 'border-cyan-400/20 bg-[#060f22]/90';

  return { biasBadge, confBadge, boxBorder };
}

export default function SmcIndicatorStrip({ smc, compact = false }) {
  if (!smc || !smc.available) return null;

  const { biasBadge, confBadge, boxBorder } = smcColors(smc.bias, smc.confluenceWithTrade);
  const hasSweep = smc.liquidity?.sweep && smc.liquidity.sweep !== 'NONE';
  const hasActiveOb = Boolean(smc.orderBlock?.bullish?.inZone || smc.orderBlock?.bearish?.inZone);
  const hasActiveFvg = Boolean(smc.fvg?.bullish?.inZone || smc.fvg?.bearish?.inZone);

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-1 text-[10px] tabular-nums">
        <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-extrabold ${biasBadge}`}>
          {smc.signal} · {smc.score}%
        </span>
        {smc.confluenceWithTrade && smc.confluenceWithTrade !== 'NEUTRAL' && (
          <span className={`rounded border px-1.5 py-0.5 font-bold ${confBadge}`}>
            {smc.confluenceWithTrade}
          </span>
        )}
        <span className="rounded bg-white/5 px-1.5 py-0.5 text-cyan-200">
          {smc.structureEvent} · {smc.zone}
        </span>
      </div>
    );
  }

  return (
    <div className={`mt-2.5 rounded-xl border p-2.5 text-[11px] tabular-nums ${boxBorder}`}>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold tracking-wider text-cyan-300 uppercase">
            <Layers className="h-3 w-3 text-cyan-400" />
            SMC Indicator
          </span>
          <span className={`rounded-md border px-2 py-0.5 text-[10px] font-black ${biasBadge}`}>
            {smc.signal} ({smc.score}%)
          </span>
          {smc.confluenceWithTrade && smc.confluenceWithTrade !== 'NEUTRAL' && (
            <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-black ${confBadge}`}>
              <ShieldCheck className="h-2.5 w-2.5" />
              {smc.confluenceWithTrade}
            </span>
          )}
        </div>
        <span className="text-[10px] font-semibold text-slate-300">
          {smc.zone} ({smc.rangePositionPct}%)
        </span>
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] text-slate-200">
        <span className="rounded-md border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 font-semibold text-cyan-200">
          Structure: <b>{smc.structureEvent}</b>
          {smc.htfTrend && smc.htfTrend !== 'UNAVAILABLE' && smc.htfTrend !== 'INSUFFICIENT'
            ? ` · 1D ${smc.htfTrend}`
            : ''}
        </span>

        {smc.orderBlock?.activeLabel && smc.orderBlock.activeLabel !== 'None active near LTP' && (
          <span
            className={`rounded-md border px-2 py-0.5 font-semibold ${
              hasActiveOb
                ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                : 'border-white/10 bg-white/5 text-slate-300'
            }`}
          >
            OB: <b>{smc.orderBlock.activeLabel}</b>
          </span>
        )}

        {smc.fvg?.activeLabel && smc.fvg.activeLabel !== 'Balanced (No Nearby FVG)' && (
          <span
            className={`rounded-md border px-2 py-0.5 font-semibold ${
              hasActiveFvg
                ? 'border-fuchsia-400/50 bg-fuchsia-500/20 text-fuchsia-200'
                : 'border-white/10 bg-white/5 text-slate-300'
            }`}
          >
            FVG: <b>{smc.fvg.activeLabel}</b>
          </span>
        )}

        <span
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-semibold ${
            hasSweep
              ? 'border-amber-300/55 bg-amber-400/20 text-amber-100'
              : 'border-white/10 bg-white/5 text-slate-300'
          }`}
        >
          {hasSweep && <Zap className="h-2.5 w-2.5 text-amber-300" />}
          Liquidity: <b>{smc.liquidity?.sweepLabel || 'Monitoring'}</b>
        </span>
      </div>
    </div>
  );
}

