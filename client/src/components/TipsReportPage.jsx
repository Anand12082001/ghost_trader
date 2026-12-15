import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  RefreshCw,
  ShieldAlert,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatINR, formatNumber, formatPct, pnlColor } from '../utils/formatters.js';
import { useOnNseRegularOpen } from '../utils/marketHours.js';

function statusBadgeMeta(status) {
  const s = String(status || '').toUpperCase();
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
      Icon: CheckCircle2,
    };
  }
  if (s === 'STOPLOSS HIT') {
    return {
      cls: 'border-rose-400/50 bg-rose-500/20 text-rose-200',
      Icon: ShieldAlert,
    };
  }
  if (s.startsWith('IMMEDIATE EXIT')) {
    return {
      cls: 'border-rose-400/70 bg-rose-500/30 text-rose-100',
      Icon: ShieldAlert,
    };
  }
  if (s === 'PENDING ENTRY' || s === 'EXPIRED' || s === 'NOT TRIGGERED' || s === 'EOD CLOSED') {
    return {
      cls: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
      Icon: Clock,
    };
  }
  return {
    cls: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200',
    Icon: Activity,
  };
}

function sessionBadge(sessionState) {
  if (sessionState === 'EOD_FINALIZED' || sessionState === 'ARCHIVED_EOD') {
    return {
      label: sessionState === 'ARCHIVED_EOD' ? 'ARCHIVED EOD REPORT' : 'EOD FINALIZED REPORT',
      cls: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
    };
  }
  return {
    label: 'LIVE SESSION TRACKING',
    cls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300',
  };
}

export default function TipsReportPage({ onSelectSymbol = null }) {
  const [report, setReport] = useState(null);
  const [selectedDate, setSelectedDate] = useState('');
  const [originFilter, setOriginFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmMode, setConfirmMode] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [auditInfo, setAuditInfo] = useState(null);
  const [error, setError] = useState('');

  const loadReport = useCallback(async ({ date = '', refresh = false } = {}) => {
    try {
      setError('');
      const [res, auditRes] = await Promise.all([
        api.getTipsReport({ date, refresh }),
        api.getMyViewAudit().catch(() => null),
      ]);
      setReport(res);
      if (auditRes) setAuditInfo(auditRes);
      if (res?.selectedDate) {
        setSelectedDate(res.selectedDate);
      }
    } catch (err) {
      setError(err.message || 'Unable to load EOD tips report.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    loadReport({ date: selectedDate, refresh: false });
  }, [selectedDate, loadReport]);

  useOnNseRegularOpen(() => {
    void loadReport({ date: selectedDate, refresh: true });
  });

  const handleFollowRefresh = async () => {
    setRefreshing(true);
    try {
      await loadReport({ date: selectedDate, refresh: true });
    } finally {
      setRefreshing(false);
    }
  };

  const summary = report?.summary || {
    totalTips: 0,
    activeCount: 0,
    target1HitCount: 0,
    target2HitCount: 0,
    targetsCompletedCount: 0,
    stoplossHitCount: 0,
    winRatePct: 0,
    avgPnlPct: 0,
  };
  const activeDateKey = selectedDate || report?.selectedDate || '';
  const hasDeletableReport =
    summary.totalTips > 0 ||
    Boolean(report?.updatedAt) ||
    (report?.availableDates?.length || 0) > 1;

  const handleDeleteDate = async () => {
    if (!activeDateKey) return;
    setDeleting(true);
    setError('');
    try {
      const res = await api.deleteTipsReportByDate(activeDateKey);
      if (res?.report) {
        setReport(res.report);
        setSelectedDate(res.report.selectedDate || '');
      }
      setConfirmMode('');
    } catch (err) {
      setError(err.message || `Failed to delete EOD report for ${activeDateKey}.`);
    } finally {
      setDeleting(false);
    }
  };

  const handleDeleteAll = async () => {
    setDeleting(true);
    setError('');
    try {
      const res = await api.deleteAllTipsReports();
      if (res?.report) {
        setReport(res.report);
        setSelectedDate(res.report.selectedDate || '');
      }
      setConfirmMode('');
    } catch (err) {
      setError(err.message || 'Failed to delete all EOD reports.');
    } finally {
      setDeleting(false);
    }
  };

  const filteredItems = useMemo(() => {
    const raw = report?.items || [];
    return raw.filter((item) => {
      if (originFilter !== 'ALL' && item.origin !== originFilter) return false;
      if (statusFilter === 'TARGET' && item.outcome !== 'TARGET') return false;
      if (statusFilter === 'STOPLOSS' && item.outcome !== 'STOPLOSS') return false;
      if (statusFilter === 'EXIT' && item.outcome !== 'EXIT') return false;
      if (statusFilter === 'ACTIVE' && item.status !== 'ACTIVE') return false;
      return true;
    });
  }, [report, originFilter, statusFilter]);

  const handleExportCsv = () => {
    const rows = filteredItems;
    if (rows.length === 0) return;

    const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const headers = [
      'Date',
      'Origin',
      'Symbol',
      'Direction',
      'Generated Time (IST)',
      'Entry Price',
      'Stop Loss',
      'Target 1',
      'Target 2',
      'Current / Exit LTP',
      'Status',
      'Completed Time (IST)',
      'P&L Pts',
      'P&L %',
      'Reason',
    ];
    const lines = [
      headers.join(','),
      ...rows.map((r) =>
        [
          report?.selectedDate || '',
          r.originLabel,
          r.symbol,
          r.direction,
          r.generatedTimeIst,
          r.entryPrice,
          r.stopLoss,
          r.target1,
          r.target2,
          r.completed && r.completedLtp ? r.completedLtp : r.currentLtp,
          r.status,
          r.completedTimeIst || r.target1HitTimeIst || '',
          r.pnlPts,
          r.pnlPct,
          r.reason,
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ghost-trader-tips-report-${report?.selectedDate || 'today'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sBadge = sessionBadge(report?.sessionState);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="glass-panel-glow rounded-2xl p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-cyan-500 text-white shadow-lg shadow-emerald-500/25">
              <ClipboardCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-black tracking-tight text-white">
                  End-of-Day Tips Report &amp; Live Follow-Up
                </h2>
                <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold uppercase ${sBadge.cls}`}>
                  {sBadge.label}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-300">
                Separate chronological audit log tracking every tip&apos;s Generated Time (IST), live price follow-up, Target / Stoploss completion time &amp; EOD status
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {report?.availableDates?.length > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#070d22] px-3 py-1.5 text-xs">
                <Calendar className="h-3.5 w-3.5 text-cyan-400" />
                <select
                  value={selectedDate || report.selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="bg-transparent font-bold text-slate-100 focus:outline-none"
                >
                  {report.availableDates.map((d) => (
                    <option key={d} value={d} className="bg-[#070d22] text-white">
                      {d}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredItems.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/25 bg-white/5 px-3.5 py-2 text-xs font-bold text-slate-200 hover:bg-white/10 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5 text-cyan-300" />
              Export CSV
            </button>

            <button
              type="button"
              onClick={handleFollowRefresh}
              disabled={refreshing}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Following Live...' : 'Follow & Refresh Status'}
            </button>

            {activeDateKey && (
              confirmMode === 'DATE' ? (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/15 px-2.5 py-1.5 text-xs">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleDeleteDate}
                    className="rounded-lg bg-rose-600 px-2.5 py-1 font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    {deleting ? 'Deleting...' : `Confirm Delete ${activeDateKey}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmMode('')}
                    className="rounded-lg px-2 py-1 text-slate-300 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmMode('DATE')}
                  disabled={!hasDeletableReport}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Archive {activeDateKey}
                </button>
              )
            )}

            {(report?.availableDates?.length > 0 || summary.totalTips > 0) && (
              confirmMode === 'ALL' ? (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/15 px-2.5 py-1.5 text-xs">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleDeleteAll}
                    className="rounded-lg bg-rose-600 px-2.5 py-1 font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    {deleting ? 'Archiving...' : 'Confirm Archive All (Audit Kept)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmMode('')}
                    className="rounded-lg px-2 py-1 text-slate-300 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmMode('ALL')}
                  disabled={!hasDeletableReport}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Archive View (Audit Kept)
                </button>
              )
            )}
          </div>
        </div>

        {/* Summary KPI Grid */}
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-xl border border-white/10 bg-[#060c20]/90 p-3.5">
            <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">Total Tips Generated</div>
            <div className="mt-1 text-2xl font-black text-white tabular-nums">{summary.totalTips}</div>
          </div>
          <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/10 p-3.5">
            <div className="text-[10px] font-bold tracking-wider text-emerald-300 uppercase">
              Targets Completed
            </div>
            <div className="mt-1 text-2xl font-black text-emerald-200 tabular-nums">
              {summary.targetsCompletedCount}
              <span className="ml-1.5 text-xs font-semibold text-emerald-300/80">
                (T2: {summary.target2HitCount} · T1: {summary.target1HitCount})
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-rose-400/25 bg-rose-500/10 p-3.5">
            <div className="text-[10px] font-bold tracking-wider text-rose-300 uppercase">Stoploss Hit</div>
            <div className="mt-1 text-2xl font-black text-rose-200 tabular-nums">{summary.stoplossHitCount}</div>
          </div>
          <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/10 p-3.5">
            <div className="text-[10px] font-bold tracking-wider text-cyan-300 uppercase">Still Active / EOD Open</div>
            <div className="mt-1 text-2xl font-black text-cyan-200 tabular-nums">{summary.activeCount}</div>
          </div>
          <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 p-3.5">
            <div className="text-[10px] font-bold tracking-wider text-amber-300 uppercase">Win Rate &amp; Avg P&amp;L</div>
            <div className="mt-1 flex items-baseline gap-2 text-2xl font-black text-white tabular-nums">
              <span>{summary.winRatePct}%</span>
              <span className={`text-xs font-bold ${pnlColor(summary.avgPnlPct)}`}>
                {formatPct(summary.avgPnlPct)}
              </span>
            </div>
            {(summary.avgPeakMovePct > 0 || summary.trailedToCostCount > 0 || summary.nearT1ReversedCount > 0) && (
              <div className="mt-1 text-[10px] text-slate-300 tabular-nums">
                Peak +{summary.avgPeakMovePct ?? 0}% · Trailed {summary.trailedToCostCount ?? 0} · Near-T1 Rev {summary.nearT1ReversedCount ?? 0}
              </div>
            )}
          </div>
        </div>

        {/* Origin Breakdown Strip */}
        {report?.byOrigin?.length > 0 && (
          <div
            className={`mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2 ${
              report.byOrigin.length >= 5 ? 'xl:grid-cols-5' : 'xl:grid-cols-4'
            }`}
          >
            {report.byOrigin.map((grp) => (
              <div
                key={grp.origin}
                className="rounded-xl border border-white/10 bg-[#050a1b]/90 px-3.5 py-2.5 text-xs"
              >
                <div className="font-bold text-slate-200">{grp.originLabel}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400 tabular-nums">
                  <span>
                    Total: <b className="text-white">{grp.total}</b>
                  </span>
                  <span>
                    Target: <b className="text-emerald-300">{grp.targetsHit}</b>
                  </span>
                  <span>
                    SL: <b className="text-rose-300">{grp.stoplossHit}</b>
                  </span>
                  <span>
                    Open: <b className="text-cyan-300">{grp.active}</b>
                  </span>
                  <span>
                    Win: <b className="text-amber-300">{grp.winRatePct}%</b>
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-400/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Filter Bar + Chronological Tips Ledger */}
      <section className="glass-panel rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {[
              { id: 'ALL', label: 'All Origins' },
              { id: 'NIFTY_BIAS_INDICATORS', label: '1 · Equity Tips' },
              { id: 'MARKET_BIAS_OI_LEVELS', label: '2 · Index Options' },
              { id: 'LIVE_FUTURES_ANALYSIS', label: '3 · Futures' },
              { id: 'GANN_SQ9_FILTER', label: '4 · Gann Sq 9' },
              { id: 'EXCLUSIVE_NIFTY_PRO', label: '5 · Exclusive PRO' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setOriginFilter(tab.id)}
                className={`rounded-xl border px-3 py-1.5 font-bold transition ${
                  originFilter === tab.id
                    ? 'border-blue-400/45 bg-blue-500/20 text-cyan-200'
                    : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {[
              { id: 'ALL', label: 'All Statuses' },
              { id: 'TARGET', label: 'Targets Hit' },
              { id: 'STOPLOSS', label: 'Stoploss Hit' },
              { id: 'EXIT', label: 'Immediate Exit' },
              { id: 'ACTIVE', label: 'Active Only' },
            ].map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStatusFilter(st.id)}
                className={`rounded-xl border px-3 py-1.5 font-bold transition ${
                  statusFilter === st.id
                    ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                    : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="h-24 animate-pulse rounded-xl bg-white/5" />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-xl border border-slate-700/70 bg-[#060c1f]/80 p-6 text-center text-xs text-slate-400">
            No tips recorded for this filter/date yet. Open the <b className="text-white">Exclusive Nifty</b> or <b className="text-white">Gann Sq 9</b> tab to generate and track live tips.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredItems.map((item) => {
              const stMeta = statusBadgeMeta(item.status);
              const StIcon = stMeta.Icon;
              const isSell = String(item.direction || '').toUpperCase().includes('SELL');
              const exitOrLiveLtp = item.completed && item.completedLtp ? item.completedLtp : item.currentLtp;
              const canChart =
                onSelectSymbol &&
                (item.origin === 'NIFTY_BIAS_INDICATORS' || item.origin === 'GANN_SQ9_FILTER');

              return (
                <article
                  key={item.callKey}
                  className="rounded-2xl border border-white/10 bg-[#060c20]/90 p-4 transition hover:border-blue-400/35"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md border border-white/15 bg-white/10 px-2 py-0.5 text-[10px] font-bold text-slate-200">
                          {item.originLabel}
                        </span>
                        <span className="text-base font-black text-white">{item.symbol}</span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-black ${
                            isSell
                              ? 'border-rose-400/40 bg-rose-500/20 text-rose-300'
                              : 'border-emerald-400/40 bg-emerald-500/20 text-emerald-300'
                          }`}
                        >
                          {isSell ? <TrendingDown className="h-3 w-3" /> : <TrendingUp className="h-3 w-3" />}
                          {item.direction}
                        </span>
                        <span className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-0.5 text-[11px] font-black ${stMeta.cls}`}>
                          <StIcon className="h-3.5 w-3.5" />
                          {item.status}
                        </span>
                        {item.trailedToCost && (
                          <span className="rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                            SL @ Cost {formatINR(item.trailingStopLoss ?? item.entryPrice)}
                          </span>
                        )}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-300 tabular-nums">
                        <span className="inline-flex items-center gap-1 text-cyan-300">
                          <Clock className="h-3 w-3" />
                          Generated: <b>{item.generatedTimeIst}</b>
                        </span>
                        {item.target1HitTimeIst && (
                          <span className="text-emerald-300">
                            T1 Hit: <b>{item.target1HitTimeIst}</b> ({formatINR(item.target1HitLtp)})
                          </span>
                        )}
                        {item.completedTimeIst && (
                          <span
                            className={
                              item.outcome === 'STOPLOSS' || item.outcome === 'EXIT'
                                ? 'text-rose-300'
                                : 'text-emerald-200'
                            }
                          >
                            {item.outcome === 'EXIT' ? 'Immediate Exit:' : 'Completed:'}{' '}
                            <b>{item.completedTimeIst}</b> ({formatINR(item.completedLtp)})
                          </span>
                        )}
                        {!item.completed && item.lastCheckedTimeIst && (
                          <span className="text-slate-400">Followed @ {item.lastCheckedTimeIst}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-start gap-3">
                      <div className="text-right tabular-nums">
                        <div className={`text-base font-black ${pnlColor(item.pnlPct)}`}>
                          {formatPct(item.pnlPct)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {item.pnlPts >= 0 ? '+' : ''}
                          {formatNumber(item.pnlPts, 2)} pts · {item.completed ? 'Exit' : 'Live'} {formatINR(exitOrLiveLtp)}
                          {item.peakFavorablePct > 0 ? ` · Peak +${item.peakFavorablePct}%` : ''}
                        </div>
                      </div>
                      {canChart && (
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

                  <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] text-slate-300 tabular-nums sm:grid-cols-4">
                    <div className="rounded-lg border border-blue-400/20 bg-blue-500/10 px-2.5 py-1.5">
                      Entry: <b className="text-white">{formatINR(item.entryPrice)}</b>
                    </div>
                    <div className="rounded-lg border border-rose-400/20 bg-rose-500/10 px-2.5 py-1.5">
                      Stoploss: <b className="text-rose-200">{formatINR(item.stopLoss)}</b>
                    </div>
                    <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1.5">
                      Target 1: <b className="text-emerald-200">{formatINR(item.target1)}</b>
                    </div>
                    <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1.5">
                      Target 2: <b className="text-emerald-200">{formatINR(item.target2)}</b>
                    </div>
                  </div>

                  {item.reason && (
                    <p className="mt-2.5 text-xs leading-relaxed text-slate-300">
                      <b className="text-cyan-300">Reason: </b>
                      {item.reason}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Immutable Audit & Net Score Calibration Summary */}
      {auditInfo?.calibration && (
        <section className="glass-panel rounded-2xl border border-blue-400/20 p-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div>
              <h3 className="text-sm font-black text-white">
                Append-Only Calibration &amp; Post-Cost Net Ledger (Origins 1–3)
              </h3>
              <p className="text-[11px] text-slate-400">
                Preserves all winners, losers &amp; archived dates ({auditInfo.archivedDaysCount || 0} archived days ·{' '}
                {auditInfo.auditEventsCount || 0} immutable events · Telegram Bot:{' '}
                <b className={auditInfo.telegramConfigured ? 'text-emerald-300' : 'text-amber-300'}>
                  {auditInfo.telegramConfigured ? 'Configured' : 'Queued Only (Set TELEGRAM_BOT_TOKEN)'}
                </b>
                )
              </p>
            </div>
            <div className="text-right tabular-nums">
              <div className={`text-sm font-black ${pnlColor(auditInfo.calibration.overall?.netPnlInr)}`}>
                Net PnL: {formatINR(auditInfo.calibration.overall?.netPnlInr)}
              </div>
              <div className="text-[10px] text-slate-400">
                Max DD {formatINR(auditInfo.calibration.overall?.maxDrawdownInr)} · Friction{' '}
                {formatINR(auditInfo.calibration.overall?.totalFrictionInr)}
              </div>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3 tabular-nums">
            {Object.entries(auditInfo.calibration.byScoreBucket || {}).map(([bucket, m]) => (
              <div key={bucket} className="rounded-xl border border-white/10 bg-[#050a1b] p-3">
                <div className="text-[10px] font-bold text-cyan-300">{bucket}</div>
                <div className="mt-1 text-slate-200">
                  Closed: <b>{m.closedCount}</b>/{m.totalEmitted} · Realized Win Rate:{' '}
                  <b className="text-white">{m.realizedWinRatePct != null ? `${m.realizedWinRatePct}%` : 'Pending N'}</b>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">
                  Net Expectancy:{' '}
                  <b className={pnlColor(m.netExpectancyInr)}>
                    {m.netExpectancyInr != null ? formatINR(m.netExpectancyInr) : '—'}
                  </b>{' '}
                  · Fill {m.fillRatePct}%
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2.5 text-[10px] text-slate-400">{auditInfo.calibration.disclaimer}</p>
        </section>
      )}
    </div>
  );
}

