import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Ban,
  Calculator,
  CheckCircle2,
  Clock,
  Download,
  Grid3x3,
  RefreshCw,
  RotateCcw,
  Search,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import {
  formatDateTime,
  formatDuration,
  formatINR,
  formatNumber,
  formatPct,
  formatTimeOnly,
  pnlColor,
} from '../utils/formatters.js';
import { isSnapshotMissingTodayEod, useNseMarketOpen } from '../utils/marketHours.js';

function gannSignalBadge(signal, direction) {
  if (direction === 'BUY') {
    return 'border-emerald-400/40 bg-emerald-500/20 text-emerald-300';
  }
  if (direction === 'SELL') {
    return 'border-rose-400/40 bg-rose-500/20 text-rose-300';
  }
  if (signal?.startsWith('REMOVED')) {
    return 'border-amber-400/40 bg-amber-500/15 text-amber-300';
  }
  return 'border-slate-700 bg-slate-800/70 text-slate-400';
}

function cellBgClass(cell) {
  if (cell.isLtpMarker) {
    return 'bg-amber-300 text-slate-950 font-black ring-2 ring-amber-200 shadow-md shadow-amber-400/40';
  }
  if (cell.isBuyEntry) {
    return 'bg-emerald-600/85 text-white font-extrabold ring-2 ring-emerald-300';
  }
  if (cell.isSellEntry) {
    return 'bg-rose-600/85 text-white font-extrabold ring-2 ring-rose-300';
  }
  if (cell.kind === 'center') {
    return 'bg-rose-600/90 text-white font-bold';
  }
  if (cell.kind === 'diagonal') {
    return cell.value != null ? 'bg-emerald-700/80 text-white font-bold' : 'bg-rose-800/45 text-transparent';
  }
  if (cell.kind === 'cardinal') {
    return cell.value != null ? 'bg-purple-700/75 text-white font-bold' : 'bg-rose-800/45 text-transparent';
  }
  return 'bg-rose-900/45 text-transparent';
}

export default function GannSq9Section({ onSelectSymbol = null, onScanUpdated = null }) {
  const [scanData, setScanData] = useState(null);
  const [calcData, setCalcData] = useState(null);
  const [activeSymbol, setActiveSymbol] = useState('REFERENCE 2445 (MANUAL)');
  const [manualPriceInput, setManualPriceInput] = useState('2445');
  const [calcStockSearch, setCalcStockSearch] = useState('');
  const [calcSearchFocused, setCalcSearchFocused] = useState(false);
  const [calcSearchNotice, setCalcSearchNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const marketOpen = useNseMarketOpen();
  const [filterMode, setFilterMode] = useState('SUGGESTED');
  const [trackFilterMode, setTrackFilterMode] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllRows, setShowAllRows] = useState(false);
  const [error, setError] = useState('');
  const eodCatchupTriggeredRef = useRef(false);

  // Initialize Gann Calculator once with manual neutral reference — never overwritten by scanned/chosen stocks
  useEffect(() => {
    let cancelled = false;
    api
      .calcGannSq9(2445)
      .then((res) => {
        if (!cancelled && res?.calculator) {
          setCalcData((prev) => prev || res.calculator);
        }
      })
      .catch(() => {
        // ignore initial calc error
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadScan = useCallback(
    async (force = false) => {
      try {
        setError('');
        const res = await api.getGannNifty500(force);
        setScanData(res);
        onScanUpdated?.(res);
        if (
          !force &&
          !marketOpen &&
          !eodCatchupTriggeredRef.current &&
          res?.cachedSnapshot &&
          isSnapshotMissingTodayEod(res?.fetchedAt)
        ) {
          eodCatchupTriggeredRef.current = true;
          setSyncing(true);
          try {
            const fresh = await api.getGannNifty500(true);
            setScanData(fresh);
            onScanUpdated?.(fresh);
          } catch {
            // keep cached snapshot visible if EOD catch-up transiently fails
          } finally {
            setSyncing(false);
          }
        }
      } catch (err) {
        setError(err.message || 'Unable to run NIFTY 500 Gann Square of 9 scan.');
      } finally {
        setLoading(false);
      }
    },
    [marketOpen, onScanUpdated]
  );

  useEffect(() => {
    loadScan(false);
  }, [loadScan]);

  useEffect(() => {
    if (marketOpen) {
      eodCatchupTriggeredRef.current = false;
    }
    if (!autoRefresh || !marketOpen) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadScan(true);
      }
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, marketOpen, loadScan]);

  const handleManualSync = async () => {
    setSyncing(true);
    try {
      await loadScan(true);
    } finally {
      setSyncing(false);
    }
  };

  const handleResetSession = async () => {
    setSyncing(true);
    try {
      await api.resetGannState();
      await loadScan(true);
    } catch (err) {
      setError(err.message || 'Failed to reset Gann session watch state.');
    } finally {
      setSyncing(false);
    }
  };

  const handleCalculatePrice = async (priceVal, symLabel = 'CUSTOM PRICE') => {
    const num = Number(priceVal);
    if (!Number.isFinite(num) || num <= 0) return;
    setCalcSearchNotice('');
    try {
      const res = await api.calcGannSq9(num);
      if (res?.calculator) {
        setActiveSymbol(symLabel);
        setManualPriceInput(String(num));
        setCalcData(res.calculator);
      }
    } catch {
      // ignore invalid calc input
    }
  };

  const stocks = scanData?.stocks || [];

  const calcMatchingStocks = useMemo(() => {
    const q = calcStockSearch.trim().toUpperCase();
    if (!q) return [];
    const exact = [];
    const prefix = [];
    const contains = [];
    for (const s of stocks) {
      if (s.symbol === q) exact.push(s);
      else if (s.symbol.startsWith(q)) prefix.push(s);
      else if (s.symbol.includes(q)) contains.push(s);
    }
    return [...exact, ...prefix, ...contains].slice(0, 8);
  }, [stocks, calcStockSearch]);

  const handleSelectCalcStock = async (stockRow) => {
    if (!stockRow?.prevClose) return;
    setCalcStockSearch(stockRow.symbol);
    setCalcSearchFocused(false);
    setCalcSearchNotice('');
    await handleCalculatePrice(
      stockRow.prevClose,
      `${stockRow.symbol} (Prev Close ${formatINR(stockRow.prevClose)})`
    );
  };

  const handleSearchStockSubmit = async (e) => {
    e.preventDefault();
    const q = calcStockSearch.trim().toUpperCase();
    if (!q) return;
    const match =
      stocks.find((s) => s.symbol === q) ||
      stocks.find((s) => s.symbol.startsWith(q)) ||
      stocks.find((s) => s.symbol.includes(q));
    if (!match) {
      setCalcSearchNotice(`No tracked stock matching "${q}" found in NIFTY 500 scan.`);
      return;
    }
    await handleSelectCalcStock(match);
  };
  const sellSuggested = scanData?.sellSuggested || [];
  const buySuggested = scanData?.buySuggested || [];
  const removedStocks = scanData?.removedStocks || [];
  const suggested = scanData?.suggestedStocks || [];
  const summary = scanData?.summary || {};

  const endToEndTrack = useMemo(() => {
    if (Array.isArray(scanData?.endToEndTrack) && scanData.endToEndTrack.length > 0) {
      return scanData.endToEndTrack;
    }
    const combined = [...suggested, ...removedStocks];
    return combined.map((r) => ({
      id: `${r.symbol}:${r.direction || (r.signal?.includes('SELL') ? 'SELL' : 'BUY')}`,
      symbol: r.symbol,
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
      if (q && !item.symbol.includes(q)) return false;
      if (trackFilterMode === 'ACTIVE') return item.status !== 'REMOVED';
      if (trackFilterMode === 'TARGETS') return (item.targetsHit?.length || 0) > 0;
      if (trackFilterMode === 'REMOVED') return item.status === 'REMOVED';
      return true;
    });
  }, [endToEndTrack, trackFilterMode, searchQuery]);

  const handleExportTrackCsv = () => {
    const header = [
      'Symbol',
      'Side',
      'Status',
      'Signal',
      'Prev Close',
      'Matched Level',
      'Gann Entry Time (IST)',
      'Chart High Kept Time (IST)',
      'Chart Low Kept Time (IST)',
      'Removed Time (IST)',
      'Duration',
      'Entry LTP',
      'Current/Exit LTP',
      'Stop Loss',
      'Targets',
      'Targets Hit',
      'Peak Move %',
      'Live/Exit Move %',
      'Detail',
    ];
    const rows = filteredTrackRows.map((t) => [
      t.symbol,
      t.side,
      t.status,
      t.signal,
      t.prevClose ?? '',
      t.matchedLevelName,
      t.gannEntryTime || t.entryTime ? formatTimeOnly(t.gannEntryTime || t.entryTime) : '',
      t.highKeptTime ? formatTimeOnly(t.highKeptTime) : '',
      t.lowKeptTime ? formatTimeOnly(t.lowKeptTime) : '',
      t.removedTime ? formatTimeOnly(t.removedTime) : 'Still Active',
      formatDuration(t.durationMs),
      t.entryLtp ?? '',
      t.status === 'REMOVED' && t.exitLtp ? t.exitLtp : t.currentLtp ?? '',
      t.stopLoss ?? '',
      (t.targets || []).map((x) => Number(x).toFixed(2)).join(' / '),
      (t.targetsHit || []).join(', ') || 'None',
      t.bestMovePct ?? 0,
      t.currentMovePct ?? 0,
      t.removalReason || '',
    ]);
    const csv = [header, ...rows]
      .map((cols) => cols.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ghost-trader-gann-track-${scanData?.dateKey || new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return stocks.filter((r) => {
      if (q && !r.symbol.includes(q)) return false;
      if (filterMode === 'SELL') return r.isTriggered && r.direction === 'SELL';
      if (filterMode === 'BUY') return r.isTriggered && r.direction === 'BUY';
      if (filterMode === 'SUGGESTED') return r.isTriggered;
      if (filterMode === 'REMOVED') return r.isRemoved;
      return true;
    });
  }, [stocks, filterMode, searchQuery]);

  return (
    <section className="mx-auto max-w-6xl space-y-6">
      {/* Header & Summary Strip */}
      <div className="glass-panel-glow rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 via-blue-500 to-cyan-400 text-white shadow-lg shadow-blue-500/30">
              <Grid3x3 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold tracking-tight text-white">
                  Gann Square of 9 — Accurate Resistance High &amp; Support Low Scanner
                </h2>
                <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                  {scanData?.totalTracked ?? 500} STOCKS TRACKED
                </span>
                <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-200">
                  STRICT ≤ 0.002% ERROR FILTER
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                SELL only when High matches Gann Resistance within ≤ 0.002% (removed if High crossed) · BUY only when Low matches Gann Support within ≤ 0.002%
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleResetSession}
              disabled={syncing}
              title="Reset today's broken high/low removal list"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-amber-400/40 hover:text-amber-200 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Watch
            </button>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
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
              onClick={handleManualSync}
              disabled={syncing}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Scanning 500 LTPs...' : 'Scan NIFTY 500'}
            </button>
          </div>
        </div>

        {/* 4 Summary KPI Boxes */}
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4 tabular-nums">
          <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5">
            <div className="text-[10px] font-bold text-slate-400 uppercase">NIFTY 500 Monitored</div>
            <div className="mt-1 text-2xl font-extrabold text-white">{scanData?.totalTracked ?? 0}</div>
            <div className="text-[10px] text-cyan-300">
              {scanData?.fetchedAt ? `Updated ${formatDateTime(scanData.fetchedAt)}` : 'Live NSE Feed'}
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

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-400/35 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {loading && !scanData ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-400">
          Tracking live LTP, High &amp; Low of all NIFTY 500 stocks against exact Gann Recommendation levels...
        </div>
      ) : (
        <>
          {/* Strictly Separated SELL (Accurate Resistance High) & BUY (Accurate Support Low) Lists */}
          <div className="grid gap-5 lg:grid-cols-2">
            {/* SELL Stocks List */}
            <div className="glass-panel rounded-2xl border-rose-500/25 p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingDown className="h-4.5 w-4.5 text-rose-400" />
                  <h3 className="text-sm font-extrabold tracking-wide text-rose-200 uppercase">
                    SELL Indicated Stocks (Accurate Res High)
                  </h3>
                </div>
                <span className="rounded-full border border-rose-400/30 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-bold text-rose-300">
                  {sellSuggested.length} Active
                </span>
              </div>

              {sellSuggested.length === 0 ? (
                <div className="rounded-xl border border-rose-500/15 bg-[#050a1c] p-5 text-center text-xs text-slate-400">
                  No stocks currently holding an accurate Gann Resistance High (or broken highs were removed).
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
                          <span className="text-sm font-extrabold text-white">{item.symbol}</span>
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
                          High Kept (Chart): {formatTimeOnly(item.highKeptTime || item.extremeKeptTime || item.entryTime)}
                        </span>
                      </div>

                      <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-5">
                        <div>
                          <div className="text-[9px] text-slate-400">Prev Close</div>
                          <div className="font-extrabold text-cyan-200">{formatINR(item.prevClose)}</div>
                        </div>
                        <div>
                          <div className="text-[9px] text-slate-400">Entry LTP</div>
                          <div className="font-bold text-slate-200">
                            {formatINR(item.entryLtp || item.ltp)}
                          </div>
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
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* BUY Stocks List */}
            <div className="glass-panel rounded-2xl border-emerald-500/25 p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4.5 w-4.5 text-emerald-400" />
                  <h3 className="text-sm font-extrabold tracking-wide text-emerald-200 uppercase">
                    BUY Indicated Stocks (Accurate Sup Low)
                  </h3>
                </div>
                <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                  {buySuggested.length} Active
                </span>
              </div>

              {buySuggested.length === 0 ? (
                <div className="rounded-xl border border-emerald-500/15 bg-[#050a1c] p-5 text-center text-xs text-slate-400">
                  No stocks currently holding an accurate Gann Support Low (or broken lows were removed).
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
                          <span className="text-sm font-extrabold text-white">{item.symbol}</span>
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
                          Low Kept (Chart): {formatTimeOnly(item.lowKeptTime || item.extremeKeptTime || item.entryTime)}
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
                          <div className="font-bold text-slate-200">
                            {formatINR(item.entryLtp || item.ltp)}
                          </div>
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
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Immediately Removed Stocks Log */}
          {removedStocks.length > 0 && (
            <div className="glass-panel rounded-2xl border-amber-400/25 p-4 text-xs">
              <div className="mb-2 flex items-center gap-2 font-bold text-amber-300">
                <Ban className="h-4 w-4" />
                <span>Removed Immediately After Crossing Kept Gann High / Breaking Support Low ({removedStocks.length})</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {removedStocks.slice(0, 16).map((r) => (
                  <span
                    key={r.symbol}
                    title={r.accurateReason}
                    className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-200"
                  >
                    <strong className="text-white">{r.symbol}</strong>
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
                      End-to-End Gann Filtered Stocks Track Up ({filteredTrackRows.length})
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
                    Full session lifecycle for every filtered Gann Sq 9 stock — Entry Time, Target Hits, Peak Move %, Exit/Live LTP, Removed Time &amp; Duration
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
                  onClick={handleExportTrackCsv}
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
                    <th className="px-3 py-3">Gann Entry &amp; Chart High Time</th>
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
                              <span className="font-extrabold text-white">{item.symbol}</span>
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
                              <span className="text-emerald-300 font-sans font-semibold">Still Active</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300">
                            {formatDuration(item.durationMs)}
                          </td>
                          <td className="px-3 py-2.5 text-right text-[11px]">
                            <div className="font-semibold text-slate-200">
                              {formatNumber(item.entryLtp, 2)} →{' '}
                              <span className={isRemoved ? 'text-amber-300' : 'text-white font-bold'}>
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
                              <div className="text-[9px] text-emerald-300">
                                Peak {formatPct(item.bestMovePct)}
                              </div>
                            )}
                          </td>
                          <td className="max-w-[260px] px-3 py-2 text-[10px]" title={item.removalReason || ''}>
                            <div className="truncate font-semibold text-slate-200">
                              {item.signal}
                            </div>
                            <div className="truncate text-slate-400">
                              {item.removalReason ||
                                (item.targets?.length
                                  ? `Targets: ${item.targets.map((x) => formatNumber(x, 2)).join(' · ')}`
                                  : 'Tracking live Gann hold')}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Interactive 7x7 Gann Square of 9 Calculator (Strictly Manual Client Input) */}
          {calcData && (
            <div className="glass-panel rounded-2xl p-5">
              <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div className="flex items-start gap-2.5">
                  <Calculator className="mt-0.5 h-4.5 w-4.5 shrink-0 text-cyan-300" />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-extrabold text-white">
                        Gann Square of 9 Intraday Calculator{' '}
                        {activeSymbol ? `— ${activeSymbol}` : ''}
                      </h3>
                      <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                        Manual Client Search
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Input Price (Prev Day Close / Manual):{' '}
                      <strong className="text-amber-300">{formatNumber(calcData.referencePrice, 2)}</strong>{' '}
                      (√ = {calcData.sqrtPrice}) · Stays locked to your searched stock or price
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-start gap-2">
                  {/* Manual Stock Search Input */}
                  <form onSubmit={handleSearchStockSubmit} className="relative">
                    <div className="flex items-center gap-1.5">
                      <div className="relative">
                        <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-cyan-400" />
                        <input
                          type="text"
                          value={calcStockSearch}
                          onFocus={() => setCalcSearchFocused(true)}
                          onBlur={() => window.setTimeout(() => setCalcSearchFocused(false), 160)}
                          onChange={(e) => {
                            setCalcStockSearch(e.target.value.toUpperCase());
                            setCalcSearchNotice('');
                            setCalcSearchFocused(true);
                          }}
                          placeholder="Search stock (e.g. RELIANCE)..."
                          className="w-48 rounded-xl border border-cyan-400/30 bg-[#050a1c] py-1.5 pr-3 pl-8 font-mono text-xs font-bold uppercase text-white placeholder:font-sans placeholder:normal-case placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none sm:w-56"
                        />
                      </div>
                      <button
                        type="submit"
                        className="rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25"
                      >
                        Load Stock
                      </button>
                    </div>

                    {calcSearchFocused && calcMatchingStocks.length > 0 && (
                      <div className="absolute left-0 z-30 mt-1.5 w-72 overflow-hidden rounded-xl border border-cyan-400/30 bg-[#070f28] shadow-2xl">
                        {calcMatchingStocks.map((m) => (
                          <button
                            key={m.symbol}
                            type="button"
                            onMouseDown={(ev) => {
                              ev.preventDefault();
                              handleSelectCalcStock(m);
                            }}
                            className="flex w-full items-center justify-between border-b border-white/5 px-3 py-2 text-left text-xs transition hover:bg-cyan-500/15 last:border-b-0"
                          >
                            <div>
                              <span className="font-extrabold text-white">{m.symbol}</span>
                              <span className="ml-1.5 text-[10px] text-slate-400">{m.indexGroup}</span>
                            </div>
                            <div className="font-mono text-[11px] text-cyan-200">
                              Prev: {formatNumber(m.prevClose, 2)}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}

                    {calcSearchNotice && (
                      <div className="mt-1 text-[10px] font-semibold text-amber-300">
                        {calcSearchNotice}
                      </div>
                    )}
                  </form>

                  {/* Manual Price Input */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleCalculatePrice(manualPriceInput, 'CUSTOM PRICE (MANUAL)');
                    }}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => handleCalculatePrice(100, 'REFERENCE 100 (MANUAL)')}
                      className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/20"
                    >
                      100 Ref
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCalculatePrice(2445, 'REFERENCE 2445 (MANUAL)')}
                      className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/20"
                    >
                      2445 Ref
                    </button>
                    <input
                      type="number"
                      step="0.05"
                      value={manualPriceInput}
                      onChange={(e) => setManualPriceInput(e.target.value)}
                      placeholder="Manual Price"
                      className="w-28 rounded-xl border border-blue-400/25 bg-[#050a1c] px-3 py-1.5 font-mono text-xs font-bold text-white focus:border-cyan-400 focus:outline-none tabular-nums"
                    />
                    <button
                      type="submit"
                      className="btn-electric rounded-xl px-3.5 py-1.5 text-xs font-bold text-white"
                    >
                      Calculate
                    </button>
                  </form>
                </div>
              </div>

              <div className="grid gap-5 lg:grid-cols-12 tabular-nums">
                <div className="lg:col-span-6">
                  <div className="rounded-xl border border-blue-400/20 bg-[#040714] p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-bold text-slate-400 uppercase">
                      <span>7×7 Gann Square of 9 Spiral Matrix</span>
                      <span className="text-amber-300">Yellow = Ref · Green = Buy · Rose = Sell</span>
                    </div>
                    <div className="overflow-x-auto pb-1">
                      <div className="grid min-w-[340px] grid-cols-7 gap-1 text-center text-[10px] sm:text-[11px]">
                        {calcData.grid.flat().map((cell, idx) => (
                          <div
                            key={idx}
                            className={`flex min-h-[34px] items-center justify-center rounded px-1 py-1 ${cellBgClass(
                              cell
                            )}`}
                          >
                            {cell.value != null ? cell.value.toFixed(2) : ''}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-4 lg:col-span-6">
                  <div className="space-y-3 rounded-xl border border-cyan-400/25 bg-gradient-to-br from-blue-950/50 via-[#070f28] to-cyan-950/35 p-4 text-xs">
                    <div className="text-[11px] font-extrabold tracking-wider text-cyan-300 uppercase">
                      Recommendation Levels (Used Across All NIFTY 500 Stocks)
                    </div>

                    <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.08] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-extrabold text-emerald-300">
                          Buy at / above: {calcData.buyEntry.toFixed(2)}
                        </span>
                        <span className="rounded bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                          Stoploss: {calcData.buyStopLoss.toFixed(2)}
                        </span>
                      </div>
                      <div className="mt-1.5 text-[11px] font-semibold text-emerald-100">
                        Targets: {calcData.buyTargets.map((t) => t.toFixed(2)).join('  ---  ')}
                      </div>
                    </div>

                    <div className="rounded-xl border border-rose-400/25 bg-rose-500/[0.08] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-extrabold text-rose-300">
                          Sell at / below: {calcData.sellEntry.toFixed(2)}
                        </span>
                        <span className="rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                          Stoploss: {calcData.sellStopLoss.toFixed(2)}
                        </span>
                      </div>
                      <div className="mt-1.5 text-[11px] font-semibold text-rose-100">
                        Targets: {calcData.sellTargets.map((t) => t.toFixed(2)).join('  ---  ')}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-blue-400/15 bg-[#050a1c] p-3.5">
                    <div className="mb-2 text-[10px] font-bold tracking-wider text-rose-300 uppercase">
                      Resistance 1 – 5
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-center text-[11px] min-[420px]:grid-cols-5">
                      {calcData.resistances.map((r, i) => (
                        <div key={i} className="rounded-lg bg-rose-500/10 px-1.5 py-1.5">
                          <div className="text-[9px] text-rose-300">R{i + 1}</div>
                          <div className="font-extrabold text-white">{r.toFixed(2)}</div>
                        </div>
                      ))}
                    </div>

                    <div className="mt-3 mb-2 text-[10px] font-bold tracking-wider text-emerald-300 uppercase">
                      Support 1 – 5
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-center text-[11px] min-[420px]:grid-cols-5">
                      {calcData.supports.map((s, i) => (
                        <div key={i} className="rounded-lg bg-emerald-500/10 px-1.5 py-1.5">
                          <div className="text-[9px] text-emerald-300">S{i + 1}</div>
                          <div className="font-extrabold text-white">{s.toFixed(2)}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Full NIFTY 500 Live Gann Scanner Table */}
          <div className="glass-panel overflow-hidden rounded-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 px-5 py-4">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span className="text-sm font-bold text-white">
                  NIFTY 500 Live Gann Scanner ({filteredRows.length})
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-1 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1 text-[11px]">
                  {[
                    { id: 'SUGGESTED', label: `Suggested (${suggested.length})` },
                    { id: 'SELL', label: `Sell High (${summary.sellTriggeredCount ?? 0})` },
                    { id: 'BUY', label: `Buy Low (${summary.buyTriggeredCount ?? 0})` },
                    { id: 'REMOVED', label: `Removed (${summary.removedCount ?? 0})` },
                    { id: 'ALL', label: `All (${stocks.length})` },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setFilterMode(t.id);
                        setShowAllRows(false);
                      }}
                      className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                        filterMode === t.id
                          ? 'btn-electric text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter symbol..."
                    className="w-36 rounded-xl border border-blue-400/20 bg-[#050a1c] py-1.5 pl-8 pr-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="max-h-[520px] overflow-auto">
              <table className="w-full min-w-[960px] text-left text-xs tabular-nums">
                <thead className="sticky top-0 bg-[#050a1c] text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                  <tr>
                    <th className="px-4 py-3">Symbol</th>
                    <th className="px-3 py-3 text-right">Prev Close</th>
                    <th className="px-3 py-3 text-right">Live LTP</th>
                    <th className="px-3 py-3 text-right">% Chg</th>
                    <th className="px-3 py-3 text-right">Low / High</th>
                    <th className="px-3 py-3">Matched Level (Err)</th>
                    <th className="px-3 py-3">Signal</th>
                    <th className="px-3 py-3">Gann Entry / Chart Time / Removed</th>
                    <th className="px-3 py-3">Rec. Targets / Detail</th>
                    <th className="px-3 py-3 text-right">Chart</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-blue-400/10">
                  {(filterMode === 'ALL' && !searchQuery.trim() && !showAllRows
                    ? filteredRows.slice(0, 150)
                    : filteredRows
                  ).map((row) => (
                    <tr key={row.symbol} className="transition hover:bg-blue-500/5">
                      <td className="px-4 py-2.5">
                        <div className="font-bold text-white">{row.symbol}</div>
                        <div className="text-[9px] text-slate-500">{row.indexGroup}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-300">
                        {formatINR(row.prevClose)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-extrabold text-white">
                        {formatINR(row.ltp)}
                      </td>
                      <td className={`px-3 py-2.5 text-right font-bold ${pnlColor(row.pctChange)}`}>
                        {formatPct(row.pctChange)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-300">
                        {formatNumber(row.low, 2)} / {formatNumber(row.high, 2)}
                      </td>
                      <td className="px-3 py-2.5 text-[11px]">
                        {row.matchedLevel ? (
                          <div>
                            <div className="font-bold text-cyan-300">
                              {row.matchedLevel.name} · {formatNumber(row.matchedLevel.price, 2)}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Err: {row.matchedLevel.errPct.toFixed(4)}%
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-500">
                            R0 {formatNumber(row.buyEntry, 2)} / S0 {formatNumber(row.sellEntry, 2)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${gannSignalBadge(
                            row.signal,
                            row.direction
                          )}`}
                        >
                          {row.signal}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[10px]">
                        {row.entryTime || row.highKeptTime ? (
                          <div className="space-y-0.5">
                            {row.entryTime && (
                              <div className="font-bold text-cyan-200">
                                Entry: {formatTimeOnly(row.gannEntryTime || row.entryTime)}
                              </div>
                            )}
                            {row.highKeptTime && (
                              <div className="text-amber-200/90">
                                High: {formatTimeOnly(row.highKeptTime)}
                              </div>
                            )}
                            {row.removedTime ? (
                              <div className="text-rose-300">Out: {formatTimeOnly(row.removedTime)}</div>
                            ) : row.entryTime ? (
                              <div className="font-sans text-emerald-300">Active</div>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="max-w-[290px] px-3 py-2 text-[10px]" title={row.accurateReason}>
                        {row.isTriggered && row.activeTargets?.length > 0 && (
                          <div className="truncate font-semibold text-cyan-200">
                            T: {row.activeTargets.map((t) => t.toFixed(2)).join(' · ')} | SL {row.activeStopLoss?.toFixed(2)}
                          </div>
                        )}
                        <div className="truncate text-slate-400">{row.accurateReason}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {onSelectSymbol ? (
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(row.symbol)}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:border-cyan-400/40 hover:text-white"
                            title="Open Live Chart"
                          >
                            Chart
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {filterMode === 'ALL' && !searchQuery.trim() && !showAllRows && filteredRows.length > 150 && (
              <div className="flex items-center justify-between border-t border-blue-400/15 bg-[#050a1c]/80 px-5 py-3 text-xs text-slate-400">
                <span>Showing top 150 of {filteredRows.length} NIFTY 500 stocks</span>
                <button
                  type="button"
                  onClick={() => setShowAllRows(true)}
                  className="rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 py-1 font-bold text-cyan-300 hover:bg-cyan-500/20"
                >
                  Show All {filteredRows.length} Rows
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
