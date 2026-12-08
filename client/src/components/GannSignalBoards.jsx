import { useMemo, useState } from 'react';
import {
  Activity,
  Ban,
  Clock,
  Download,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  formatDuration,
  formatINR,
  formatNumber,
  formatPct,
  formatTimeOnly,
  pnlColor,
} from '../utils/formatters.js';
import { exportGannTrackCsv } from './gannUtils.js';
import SmcIndicatorStrip from './SmcIndicatorStrip.jsx';

export default function GannSignalBoards({
  scanData,
  searchQuery = '',
  entityLabel = 'Stocks',
  exportPrefix = 'ghost-trader-gann-track',
}) {
  const [trackFilterMode, setTrackFilterMode] = useState('ALL');

  const sellSuggested = scanData?.sellSuggested || [];
  const buySuggested = scanData?.buySuggested || [];
  const removedStocks = scanData?.removedStocks || [];
  const suggested = scanData?.suggestedStocks || [];

  const endToEndTrack = useMemo(() => {
    if (Array.isArray(scanData?.endToEndTrack) && scanData.endToEndTrack.length > 0) {
      return scanData.endToEndTrack;
    }
    const combined = [...suggested, ...removedStocks];
    return combined.map((r) => ({
      id: `${r.symbol}:${r.direction || (r.signal?.includes('SELL') ? 'SELL' : 'BUY')}`,
      symbol: r.symbol,
      displayName: r.displayName,
      contractSymbol: r.contractSymbol,
      indexGroup: r.indexGroup,
      side: r.direction === 'SELL' || r.signal?.includes('SELL') ? 'SELL' : 'BUY',
      signal: r.signal,
      status: r.isRemoved ? 'REMOVED' : r.targetsHit?.length ? 'TARGET HIT' : 'ACTIVE',
      prevClose: r.prevClose ?? null,
      matchedLevelName: r.matchedLevel?.name || '—',
      matchedLevelPrice: r.matchedLevel?.price || null,
      errPct: r.matchedLevel?.errPct ?? null,
      entryTime: r.gannEntryTime || r.entryTime || scanData?.fetchedAt || null,
      gannEntryTime: r.gannEntryTime || r.entryTime || scanData?.fetchedAt || null,
      highKeptTime: r.highKeptTime || null,
      lowKeptTime: r.lowKeptTime || null,
      extremeKeptTime: r.extremeKeptTime || r.highKeptTime || r.lowKeptTime || null,
      removedTime: r.removedTime || (r.isRemoved ? scanData?.fetchedAt || null : null),
      durationMs: r.durationMs ?? 0,
      entryPrice: r.activeEntry || r.high || r.low,
      entryLtp: r.entryLtp || r.ltp,
      exitLtp: r.exitLtp || null,
      currentLtp: r.ltp,
      stopLoss: r.activeStopLoss || null,
      targets: r.activeTargets || [],
      targetsHit: r.targetsHit || [],
      bestMovePct: r.bestMovePct ?? 0,
      currentMovePct: r.currentMovePct ?? 0,
      removalReason: r.isRemoved ? r.accurateReason : null,
    }));
  }, [scanData?.endToEndTrack, scanData?.fetchedAt, suggested, removedStocks]);

  const filteredTrackRows = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return endToEndTrack.filter((item) => {
      const matchText = `${item.symbol || ''} ${item.displayName || ''} ${item.contractSymbol || ''}`.toUpperCase();
      if (q && !matchText.includes(q)) return false;
      if (trackFilterMode === 'ACTIVE') return item.status !== 'REMOVED';
      if (trackFilterMode === 'TARGETS') return (item.targetsHit?.length || 0) > 0;
      if (trackFilterMode === 'REMOVED') return item.status === 'REMOVED';
      return true;
    });
  }, [endToEndTrack, trackFilterMode, searchQuery]);

  return (
    <>
      {/* Strictly Separated SELL (Accurate Resistance High) & BUY (Accurate Support Low) Lists */}
      <div className="grid gap-5 lg:grid-cols-2">
        {/* SELL List */}
        <div className="glass-panel rounded-2xl border-rose-500/25 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingDown className="h-4.5 w-4.5 text-rose-400" />
              <h3 className="text-sm font-extrabold tracking-wide text-rose-200 uppercase">
                SELL Indicated {entityLabel} (Accurate Res High)
              </h3>
            </div>
            <span className="rounded-full border border-rose-400/30 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-bold text-rose-300">
              {sellSuggested.length} Active
            </span>
          </div>

          {sellSuggested.length === 0 ? (
            <div className="rounded-xl border border-rose-500/15 bg-[#050a1c] p-5 text-center text-xs text-slate-400">
              No {entityLabel.toLowerCase()} currently holding an accurate Gann Resistance High (or broken highs were removed).
            </div>
          ) : (
            <div className="space-y-2.5 tabular-nums">
              {sellSuggested.slice(0, 12).map((item) => (
                <div
                  key={item.symbol}
                  className="rounded-xl border border-rose-400/20 bg-[#050a1c]/90 p-3.5 transition hover:border-rose-400/45"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-extrabold text-white">
                        {item.displayName || item.symbol}
                      </span>
                      {item.contractSymbol && (
                        <span className="rounded bg-blue-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-cyan-200">
                          {item.contractSymbol}
                        </span>
                      )}
                      <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] font-bold text-slate-300">
                        {item.matchedLevel?.name}
                      </span>
                    </div>
                    <span className="rounded-full border border-rose-400/35 bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                      High {formatNumber(item.high, 2)} vs Res {formatNumber(item.matchedLevel?.price, 2)}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                      <Clock className="h-2.5 w-2.5" />
                      Gann Entry: {formatTimeOnly(item.gannEntryTime || item.entryTime)}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                      <Clock className="h-2.5 w-2.5" />
                      High Kept{item.scriptType === 'FUTURE' ? '' : ' (Chart)'}:{' '}
                      {formatTimeOnly(item.highKeptTime || item.extremeKeptTime || item.entryTime)}
                    </span>
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-5">
                    <div>
                      <div className="text-[9px] text-slate-400">Prev Close</div>
                      <div className="font-extrabold text-cyan-200">{formatINR(item.prevClose)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">Entry LTP</div>
                      <div className="font-bold text-slate-200">{formatINR(item.entryLtp || item.ltp)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">Live LTP</div>
                      <div className="font-extrabold text-rose-300">{formatINR(item.ltp)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">SL (Res High)</div>
                      <div className="font-bold text-amber-300">{formatNumber(item.activeStopLoss, 2)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">Error % (≤0.002%)</div>
                      <div className="font-bold text-cyan-300">{item.matchedLevel?.errPct.toFixed(4)}%</div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-rose-200/90">
                    <span>Targets: {item.activeTargets.map((t) => formatNumber(t, 2)).join(' · ')}</span>
                    {item.targetsHit?.length > 0 && (
                      <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 font-extrabold text-emerald-200">
                        Hit: {item.targetsHit.join(', ')} ({formatPct(item.bestMovePct)})
                      </span>
                    )}
                  </div>
                  <SmcIndicatorStrip smc={item.smc} />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* BUY List */}
        <div className="glass-panel rounded-2xl border-emerald-500/25 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4.5 w-4.5 text-emerald-400" />
              <h3 className="text-sm font-extrabold tracking-wide text-emerald-200 uppercase">
                BUY Indicated {entityLabel} (Accurate Sup Low)
              </h3>
            </div>
            <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
              {buySuggested.length} Active
            </span>
          </div>

          {buySuggested.length === 0 ? (
            <div className="rounded-xl border border-emerald-500/15 bg-[#050a1c] p-5 text-center text-xs text-slate-400">
              No {entityLabel.toLowerCase()} currently holding an accurate Gann Support Low (or broken lows were removed).
            </div>
          ) : (
            <div className="space-y-2.5 tabular-nums">
              {buySuggested.slice(0, 12).map((item) => (
                <div
                  key={item.symbol}
                  className="rounded-xl border border-emerald-400/20 bg-[#050a1c]/90 p-3.5 transition hover:border-emerald-400/45"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-extrabold text-white">
                        {item.displayName || item.symbol}
                      </span>
                      {item.contractSymbol && (
                        <span className="rounded bg-blue-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-cyan-200">
                          {item.contractSymbol}
                        </span>
                      )}
                      <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] font-bold text-slate-300">
                        {item.matchedLevel?.name}
                      </span>
                    </div>
                    <span className="rounded-full border border-emerald-400/35 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                      Low {formatNumber(item.low, 2)} vs Sup {formatNumber(item.matchedLevel?.price, 2)}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                      <Clock className="h-2.5 w-2.5" />
                      Gann Entry: {formatTimeOnly(item.gannEntryTime || item.entryTime)}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                      <Clock className="h-2.5 w-2.5" />
                      Low Kept{item.scriptType === 'FUTURE' ? '' : ' (Chart)'}:{' '}
                      {formatTimeOnly(item.lowKeptTime || item.extremeKeptTime || item.entryTime)}
                    </span>
                    {item.highKeptTime && (
                      <span className="inline-flex items-center gap-1 rounded bg-white/5 px-2 py-0.5 text-[10px] text-slate-300">
                        High Kept: {formatTimeOnly(item.highKeptTime)}
                      </span>
                    )}
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-5">
                    <div>
                      <div className="text-[9px] text-slate-400">Prev Close</div>
                      <div className="font-extrabold text-cyan-200">{formatINR(item.prevClose)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">Entry LTP</div>
                      <div className="font-bold text-slate-200">{formatINR(item.entryLtp || item.ltp)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">Live LTP</div>
                      <div className="font-extrabold text-emerald-300">{formatINR(item.ltp)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">SL (Sup Low)</div>
                      <div className="font-bold text-amber-300">{formatNumber(item.activeStopLoss, 2)}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-400">Error % (≤0.002%)</div>
                      <div className="font-bold text-cyan-300">{item.matchedLevel?.errPct.toFixed(4)}%</div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-emerald-200/90">
                    <span>Targets: {item.activeTargets.map((t) => formatNumber(t, 2)).join(' · ')}</span>
                    {item.targetsHit?.length > 0 && (
                      <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 font-extrabold text-emerald-200">
                        Hit: {item.targetsHit.join(', ')} ({formatPct(item.bestMovePct)})
                      </span>
                    )}
                  </div>
                  <SmcIndicatorStrip smc={item.smc} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Immediately Removed Log */}
      {removedStocks.length > 0 && (
        <div className="glass-panel rounded-2xl border-amber-400/25 p-4 text-xs">
          <div className="mb-2 flex items-center gap-2 font-bold text-amber-300">
            <Ban className="h-4 w-4" />
            <span>
              Removed Immediately After Crossing Kept Gann High / Breaking Support Low ({removedStocks.length})
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {removedStocks.slice(0, 16).map((r) => (
              <span
                key={r.symbol}
                title={r.accurateReason}
                className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-200"
              >
                <strong className="text-white">{r.displayName || r.symbol}</strong>
                <span>· {r.signal}</span>
                {r.entryTime && (
                  <span className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                    In {formatTimeOnly(r.entryTime)}
                  </span>
                )}
                {r.removedTime && (
                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] text-rose-200">
                    Out {formatTimeOnly(r.removedTime)}
                  </span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* End-to-End Gann Filtered Session Track Up */}
      <div className="glass-panel overflow-hidden rounded-2xl border-cyan-400/20">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 px-5 py-4">
          <div className="flex items-start gap-2.5">
            <Activity className="mt-0.5 h-4.5 w-4.5 shrink-0 text-cyan-300" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-extrabold text-white">
                  End-to-End Gann Filtered {entityLabel} Track Up ({filteredTrackRows.length})
                </h3>
                <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                  {endToEndTrack.filter((t) => t.status !== 'REMOVED').length} Active
                </span>
                <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                  {endToEndTrack.filter((t) => (t.targetsHit?.length || 0) > 0).length} Target Hits
                </span>
                <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                  {endToEndTrack.filter((t) => t.status === 'REMOVED').length} Removed
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Full session lifecycle — Entry Time, Target Hits, Peak Move %, Exit/Live LTP, Removed Time &amp; Duration
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1 text-[11px]">
              {[
                { id: 'ALL', label: `All Tracked (${endToEndTrack.length})` },
                { id: 'ACTIVE', label: 'Active' },
                { id: 'TARGETS', label: 'Targets Hit' },
                { id: 'REMOVED', label: 'Removed' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTrackFilterMode(opt.id)}
                  className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                    trackFilterMode === opt.id
                      ? 'btn-electric text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => exportGannTrackCsv(filteredTrackRows, exportPrefix, scanData?.dateKey)}
              disabled={filteredTrackRows.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export Track CSV
            </button>
          </div>
        </div>

        <div className="max-h-[420px] overflow-auto">
          <table className="w-full min-w-[1140px] text-left text-xs tabular-nums">
            <thead className="sticky top-0 bg-[#050a1c] text-[10px] font-bold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-4 py-3">#</th>
                <th className="px-3 py-3">Symbol / Level</th>
                <th className="px-3 py-3 text-right">Prev Close</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3">Gann Entry &amp; High/Low Time</th>
                <th className="px-3 py-3">Removed Time</th>
                <th className="px-3 py-3">Duration</th>
                <th className="px-3 py-3 text-right">Entry LTP → Live/Exit</th>
                <th className="px-3 py-3">Targets Hit / SL</th>
                <th className="px-3 py-3 text-right">Move %</th>
                <th className="px-3 py-3">End-to-End Track Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-400/10">
              {filteredTrackRows.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-5 py-8 text-center text-xs text-slate-400">
                    No filtered Gann Sq 9 entries recorded yet in this session matching your filter.
                  </td>
                </tr>
              ) : (
                filteredTrackRows.map((item, idx) => {
                  const isRemoved = item.status === 'REMOVED';
                  const isTargetHit = item.status === 'TARGET HIT';
                  const refLtp = isRemoved && item.exitLtp ? item.exitLtp : item.currentLtp;
                  const gannTime = item.gannEntryTime || item.entryTime;
                  return (
                    <tr key={item.id || `${item.symbol}-${idx}`} className="transition hover:bg-blue-500/5">
                      <td className="px-4 py-2.5 font-mono text-slate-400">{idx + 1}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-extrabold text-white">{item.displayName || item.symbol}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-extrabold ${
                              item.side === 'BUY'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {item.side}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-cyan-300">
                          {item.matchedLevelName}
                          {item.matchedLevelPrice ? ` · ${formatNumber(item.matchedLevelPrice, 2)}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-cyan-200">
                        {formatINR(item.prevClose)}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                            isRemoved
                              ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                              : isTargetHit
                                ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                                : 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                          }`}
                        >
                          {isTargetHit && <Target className="h-2.5 w-2.5" />}
                          {item.status}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[10px]">
                        <div className="font-bold text-cyan-200">
                          Entry: {gannTime ? formatTimeOnly(gannTime) : '—'}
                        </div>
                        <div className="text-amber-200/90">
                          High Kept: {item.highKeptTime ? formatTimeOnly(item.highKeptTime) : '—'}
                        </div>
                        {item.side === 'BUY' && item.lowKeptTime && (
                          <div className="text-emerald-200/90">
                            Low Kept: {formatTimeOnly(item.lowKeptTime)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px]">
                        {item.removedTime ? (
                          <span className="text-rose-300">{formatTimeOnly(item.removedTime)}</span>
                        ) : (
                          <span className="font-sans font-semibold text-emerald-300">Still Active</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300">
                        {formatDuration(item.durationMs)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-[11px]">
                        <div className="font-semibold text-slate-200">
                          {formatNumber(item.entryLtp, 2)} →{' '}
                          <span className={isRemoved ? 'text-amber-300' : 'font-bold text-white'}>
                            {formatNumber(refLtp, 2)}
                          </span>
                        </div>
                        {item.entryPrice && (
                          <div className="text-[9px] text-slate-400">
                            {item.side === 'SELL' ? 'Res High' : 'Sup Low'} {formatNumber(item.entryPrice, 2)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-[10px]">
                        <div className="flex flex-wrap gap-1">
                          {item.targetsHit?.length > 0 ? (
                            item.targetsHit.map((tTag) => (
                              <span
                                key={tTag}
                                className="rounded border border-emerald-400/40 bg-emerald-500/20 px-1.5 py-0.5 font-bold text-emerald-200"
                              >
                                {tTag} ✓
                              </span>
                            ))
                          ) : (
                            <span className="text-slate-400">Pending</span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[9px] text-amber-300/90">
                          SL: {item.stopLoss ? formatNumber(item.stopLoss, 2) : '—'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-[11px]">
                        <div className={`font-bold ${pnlColor(item.currentMovePct)}`}>
                          {formatPct(item.currentMovePct)}
                        </div>
                        {item.bestMovePct > 0 && (
                          <div className="text-[9px] text-emerald-300">Peak {formatPct(item.bestMovePct)}</div>
                        )}
                      </td>
                      <td className="max-w-[260px] px-3 py-2 text-[10px]" title={item.removalReason || item.smc?.summary || ''}>
                        <div className="truncate font-semibold text-slate-200">{item.signal}</div>
                        <div className="truncate text-slate-400">
                          {item.removalReason ||
                            (item.targets?.length
                              ? `Targets: ${item.targets.map((x) => formatNumber(x, 2)).join(' · ')}`
                              : 'Tracking live Gann hold')}
                        </div>
                        {item.smc?.available && (
                          <div className="mt-1">
                            <SmcIndicatorStrip smc={item.smc} compact />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

