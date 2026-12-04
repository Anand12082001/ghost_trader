import { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Database,
  Download,
  Eye,
  History,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime, formatINR } from '../utils/formatters.js';
import { BiasGaugeMeter } from './BuySellBiasSection.jsx';

function captureBadge(mode) {
  if (mode === 'auto_eod') return 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300';
  if (mode === 'manual') return 'border-cyan-500/35 bg-cyan-500/15 text-cyan-300';
  return 'border-blue-400/35 bg-blue-500/15 text-blue-300';
}

function captureLabel(mode) {
  if (mode === 'auto_eod') return 'Auto EOD';
  if (mode === 'manual') return 'Manual Save';
  return 'Auto Live';
}

export default function HistoryPage() {
  const [records, setRecords] = useState([]);
  const [schedulerStatus, setSchedulerStatus] = useState(null);
  const [savedFile, setSavedFile] = useState('server/data/bias-history.json');
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [confirmMode, setConfirmMode] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loadHistory = useCallback(async () => {
    setErrorMsg('');
    try {
      const res = await api.getHistory();
      const list = res?.records || [];
      setRecords(list);
      setSchedulerStatus(res?.schedulerStatus || null);
      if (res?.savedFile) setSavedFile(res.savedFile);
      if (list.length > 0) {
        setSelectedRecord((prev) =>
          prev ? list.find((r) => r.date === prev.date) || list[0] : list[0]
        );
      } else {
        setSelectedRecord(null);
      }
    } catch (err) {
      setErrorMsg(err.message || 'Unable to load daily history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleCaptureNow = async () => {
    setCapturing(true);
    setErrorMsg('');
    try {
      const res = await api.captureHistory(15);
      const list = res?.records || [];
      setRecords(list);
      if (res?.record) setSelectedRecord(res.record);
      await loadHistory();
    } catch (err) {
      setErrorMsg(err.message || 'Failed to save today snapshot.');
    } finally {
      setCapturing(false);
    }
  };

  const handleDelete = async (dateKey, e) => {
    e?.stopPropagation?.();
    setDeleting(true);
    setErrorMsg('');
    try {
      const res = await api.deleteHistory(dateKey);
      const list = res?.records || [];
      setRecords(list);
      setConfirmMode('');
      if (selectedRecord?.date === dateKey) {
        setSelectedRecord(list[0] || null);
      }
    } catch (err) {
      setErrorMsg(err.message || 'Delete failed.');
    } finally {
      setDeleting(false);
    }
  };

  const handleDeleteAllHistory = async () => {
    setDeleting(true);
    setErrorMsg('');
    try {
      const res = await api.deleteAllHistory();
      setRecords(res?.records || []);
      setSelectedRecord(null);
      setConfirmMode('');
    } catch (err) {
      setErrorMsg(err.message || 'Failed to delete all history.');
    } finally {
      setDeleting(false);
    }
  };

  const handleExportCsv = () => {
    if (!records.length) return;
    const headers = [
      'Date',
      'Capture Mode',
      'NIFTY CMP',
      'Final SELL %',
      'Final BUY %',
      'Dominant',
      'Excel SELL (25%)',
      'Excel BUY (25%)',
      'Indicators SELL (50%)',
      'Indicators BUY (50%)',
      'Manual SELL (25%)',
      'Manual BUY (25%)',
      'All Stocks',
      'Sell Stocks',
      'Sell Target',
      'Sell SL',
      'Buy Stocks',
      'Buy Target',
      'Buy SL',
      'Gap Up Stocks',
      'Gap Down Stocks',
      'Neutral Stocks',
    ];
    const rows = records.map((r) => [
      r.date,
      r.captureMode,
      r.niftyCmp,
      r.niftyBias?.sellPct ?? 0,
      r.niftyBias?.buyPct ?? 0,
      r.niftyBias?.dominant ?? '',
      r.weights?.excel?.sellPct ?? 0,
      r.weights?.excel?.buyPct ?? 0,
      r.weights?.indicators?.sellPct ?? 0,
      r.weights?.indicators?.buyPct ?? 0,
      r.weights?.manual?.sellPct ?? 0,
      r.weights?.manual?.buyPct ?? 0,
      r.stockCounts?.all ?? 0,
      r.stockCounts?.sell ?? 0,
      r.stockCounts?.sellTarget ?? 0,
      r.stockCounts?.sellStoploss ?? 0,
      r.stockCounts?.buy ?? 0,
      r.stockCounts?.buyTarget ?? 0,
      r.stockCounts?.buyStoploss ?? 0,
      r.stockCounts?.gapUp ?? 0,
      r.stockCounts?.gapDown ?? 0,
      r.stockCounts?.neutral ?? 0,
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ghost-trader-nifty-bias-history.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const latest = records[0] || null;

  return (
    <div className="space-y-6">
      {/* Header & Automation Banner */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-[0_0_22px_rgba(37,99,235,0.5)]">
            <History className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-white">
              Daily NIFTY Bias &amp; Stock Filter History
            </h2>
            <p className="text-xs text-slate-400">
              Automatically logs final NIFTY Bias (25% + 50% + 25%), all 10 indicators, and stock filter counts daily
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadHistory}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/20 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={records.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/20 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5 text-cyan-300" />
            Export CSV
          </button>

          <button
            type="button"
            onClick={handleCaptureNow}
            disabled={capturing}
            className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
          >
            <Save className={`h-3.5 w-3.5 ${capturing ? 'animate-pulse' : ''}`} />
            {capturing ? 'Capturing Today...' : 'Save Today Snapshot Now'}
          </button>

          {records.length > 0 && selectedRecord?.date && (
            confirmMode === 'DATE' ? (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/15 px-2.5 py-1.5 text-xs">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => handleDelete(selectedRecord.date)}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                >
                  {deleting ? 'Deleting...' : `Confirm Delete ${selectedRecord.date}`}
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
                title={`Delete selected date (${selectedRecord.date})`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete {selectedRecord.date}
              </button>
            )
          )}

          {records.length > 0 && (
            confirmMode === 'ALL' ? (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/15 px-2.5 py-1.5 text-xs">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDeleteAllHistory}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                >
                  {deleting ? 'Clearing...' : `Confirm Delete All (${records.length})`}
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
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete All History
              </button>
            )
          )}
        </div>
      </div>

      {/* Automation Status Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 font-semibold text-emerald-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
            Daily Automation Active
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <CalendarClock className="h-4 w-4 text-cyan-300" />
            {schedulerStatus?.scheduleIst || '15:35 IST (Mon–Fri) + Auto-Save on Live Calc'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 text-cyan-300" />
            <code className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-cyan-300">
              {savedFile}
            </code>
          </span>
          {schedulerStatus?.todaySaved && (
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Today ({schedulerStatus.todayDate}) saved
            </span>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Summary KPIs */}
      {latest && (
        <div className="grid gap-4 md:grid-cols-3">
          <div className="glass-panel rounded-2xl p-5">
            <div className="text-xs font-semibold text-slate-400">Trading Days Logged</div>
            <div className="mt-2 text-3xl font-extrabold text-white tabular-nums">
              {records.length}
            </div>
            <div className="mt-1 text-xs text-slate-400">
              Latest entry: <strong className="text-cyan-300">{latest.date}</strong>
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5">
            <div className="text-xs font-semibold text-slate-400">
              Latest Final NIFTY Bias ({latest.date})
            </div>
            <div className="mt-2 flex items-baseline gap-4 tabular-nums">
              <span className="text-2xl font-extrabold text-rose-400">
                SELL {Number(latest.niftyBias?.sellPct ?? 0).toFixed(1)}%
              </span>
              <span className="text-2xl font-extrabold text-emerald-400">
                BUY {Number(latest.niftyBias?.buyPct ?? 0).toFixed(1)}%
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-400">
              NIFTY CMP: <strong className="text-white">{formatINR(latest.niftyCmp)}</strong>
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5">
            <div className="text-xs font-semibold text-slate-400">
              Latest Stock Filter Counts ({latest.stockCounts?.all ?? 50} Stocks)
            </div>
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-bold tabular-nums">
              <span className="rounded-lg border border-rose-500/30 bg-rose-500/15 px-2.5 py-1 text-rose-300">
                Sell: {latest.stockCounts?.sell ?? 0}
              </span>
              <span className="rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-emerald-300">
                Buy: {latest.stockCounts?.buy ?? 0}
              </span>
              <span className="rounded-lg border border-cyan-500/30 bg-cyan-500/15 px-2.5 py-1 text-cyan-300">
                Gap Up: {latest.stockCounts?.gapUp ?? 0}
              </span>
              <span className="rounded-lg border border-amber-500/30 bg-amber-500/15 px-2.5 py-1 text-amber-300">
                Gap Down: {latest.stockCounts?.gapDown ?? 0}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Daily History Log Table */}
      <div className="glass-panel overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-400/15 px-5 py-4">
          <div>
            <h3 className="text-sm font-bold text-white">Daily Saved History ({records.length})</h3>
            <p className="text-xs text-slate-400">
              Click any row to inspect full weightage, 10 indicator signals, and filtered stock lists
            </p>
          </div>
        </div>

        {loading && records.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">Loading history log...</div>
        ) : records.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No daily records saved yet. Click <strong>Save Today Snapshot Now</strong> or visit{' '}
            <strong>NIFTY Bias</strong> to capture today&apos;s snapshot automatically.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#050a1c]/90 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                <tr>
                  <th className="px-4 py-3">Date &amp; Mode</th>
                  <th className="px-4 py-3 text-right">NIFTY CMP</th>
                  <th className="px-4 py-3 text-right">Final SELL</th>
                  <th className="px-4 py-3 text-right">Final BUY</th>
                  <th className="px-4 py-3 text-right">Excel (25%)</th>
                  <th className="px-4 py-3 text-right">10 Ind (50%)</th>
                  <th className="px-4 py-3 text-right">Manual (25%)</th>
                  <th className="px-4 py-3 text-right">Sell (Tgt/SL)</th>
                  <th className="px-4 py-3 text-right">Buy (Tgt/SL)</th>
                  <th className="px-4 py-3 text-right">Gap Up</th>
                  <th className="px-4 py-3 text-right">Gap Down</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-400/10 tabular-nums">
                {records.map((rec) => {
                  const isSelected = selectedRecord?.date === rec.date;
                  return (
                    <tr
                      key={rec.date}
                      onClick={() => setSelectedRecord(rec)}
                      className={`cursor-pointer transition ${
                        isSelected ? 'bg-blue-500/15' : 'hover:bg-blue-500/5'
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="font-bold text-white">{rec.date}</div>
                        <span
                          className={`mt-1 inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${captureBadge(
                            rec.captureMode
                          )}`}
                        >
                          {captureLabel(rec.captureMode)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-200">
                        {formatINR(rec.niftyCmp)}
                      </td>
                      <td className="px-4 py-3 text-right font-extrabold text-rose-400">
                        {Number(rec.niftyBias?.sellPct ?? 0).toFixed(1)}%
                      </td>
                      <td className="px-4 py-3 text-right font-extrabold text-emerald-400">
                        {Number(rec.niftyBias?.buyPct ?? 0).toFixed(1)}%
                      </td>
                      <td className="px-4 py-3 text-right text-slate-300">
                        <span className="text-rose-300">
                          {Number(rec.weights?.excel?.sellPct ?? 0).toFixed(1)}
                        </span>{' '}
                        /{' '}
                        <span className="text-emerald-300">
                          {Number(rec.weights?.excel?.buyPct ?? 0).toFixed(1)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right text-slate-300">
                        <span className="text-rose-300">
                          {Number(rec.weights?.indicators?.sellPct ?? 0).toFixed(0)}
                        </span>{' '}
                        /{' '}
                        <span className="text-emerald-300">
                          {Number(rec.weights?.indicators?.buyPct ?? 0).toFixed(0)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right text-slate-300">
                        <span className="text-rose-300">
                          {Number(rec.weights?.manual?.sellPct ?? 0).toFixed(1)}
                        </span>{' '}
                        /{' '}
                        <span className="text-emerald-300">
                          {Number(rec.weights?.manual?.buyPct ?? 0).toFixed(1)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="font-bold text-rose-300">{rec.stockCounts?.sell ?? 0}</div>
                        <div className="text-[10px] text-slate-500">
                          {rec.stockCounts?.sellTarget ?? 0}T / {rec.stockCounts?.sellStoploss ?? 0}SL
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="font-bold text-emerald-300">{rec.stockCounts?.buy ?? 0}</div>
                        <div className="text-[10px] text-slate-500">
                          {rec.stockCounts?.buyTarget ?? 0}T / {rec.stockCounts?.buyStoploss ?? 0}SL
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-cyan-300">
                        {rec.stockCounts?.gapUp ?? 0}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-amber-300">
                        {rec.stockCounts?.gapDown ?? 0}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedRecord(rec);
                            }}
                            className="rounded-lg border border-blue-400/20 bg-white/5 p-1.5 text-slate-300 hover:text-white"
                            title="Inspect Day Snapshot"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => handleDelete(rec.date, e)}
                            className="rounded-lg border border-rose-500/25 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                            title="Delete Day Record"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Selected Day Full Inspection Drawer */}
      {selectedRecord && (
        <div className="glass-panel-glow space-y-5 rounded-3xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 pb-4">
            <div>
              <div className="text-xs font-bold tracking-wider text-cyan-300 uppercase">
                Historical Snapshot Details · {selectedRecord.date}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                Saved at {formatDateTime(selectedRecord.savedAt)} · NIFTY CMP:{' '}
                <strong className="text-white">{formatINR(selectedRecord.niftyCmp)}</strong>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedRecord(null)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <BiasGaugeMeter
              label="SELL BIAS"
              percentage={selectedRecord.niftyBias?.sellPct ?? 0}
              variant="sell"
              size="sm"
            />
            <BiasGaugeMeter
              label="BUY BIAS"
              percentage={selectedRecord.niftyBias?.buyPct ?? 0}
              variant="buy"
              size="sm"
            />
          </div>

          {/* Filtered Stock Symbols for That Day */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <SymbolGroup
              title={`Sell Filter (${selectedRecord.stockCounts?.sell ?? 0})`}
              symbols={selectedRecord.filterSymbols?.sell || []}
              badgeClass="border-rose-500/35 bg-rose-500/15 text-rose-300"
            />
            <SymbolGroup
              title={`Buy Filter (${selectedRecord.stockCounts?.buy ?? 0})`}
              symbols={selectedRecord.filterSymbols?.buy || []}
              badgeClass="border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
            />
            <SymbolGroup
              title={`Gap Up Filter (${selectedRecord.stockCounts?.gapUp ?? 0})`}
              symbols={selectedRecord.filterSymbols?.gapUp || []}
              badgeClass="border-cyan-500/35 bg-cyan-500/15 text-cyan-300"
            />
            <SymbolGroup
              title={`Gap Down Filter (${selectedRecord.stockCounts?.gapDown ?? 0})`}
              symbols={selectedRecord.filterSymbols?.gapDown || []}
              badgeClass="border-amber-500/35 bg-amber-500/15 text-amber-300"
            />
          </div>

          {/* 10 Indicators Saved for That Day */}
          {Array.isArray(selectedRecord.weights?.indicators?.items) &&
            selectedRecord.weights.indicators.items.length > 0 && (
              <div>
                <h4 className="mb-3 text-xs font-bold tracking-wider text-slate-300 uppercase">
                  10 Technical Indicators ({selectedRecord.weights.indicators.timeframe})
                </h4>
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                  {selectedRecord.weights.indicators.items.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-white">{item.name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            item.signal === 'BUY'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : item.signal === 'SELL'
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {item.signal}
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-xs font-semibold text-cyan-300">
                        {item.valueLabel}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
        </div>
      )}
    </div>
  );
}

function SymbolGroup({ title, symbols, badgeClass }) {
  return (
    <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/80 p-3.5">
      <div className="mb-2 text-xs font-bold text-white">{title}</div>
      {symbols.length === 0 ? (
        <div className="text-[11px] text-slate-500">None</div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {symbols.map((sym) => (
            <span
              key={sym}
              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${badgeClass}`}
            >
              {sym}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

