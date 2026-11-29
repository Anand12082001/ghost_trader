import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Ban,
  Calculator,
  CheckCircle2,
  Clock,
  Grid3x3,
  RefreshCw,
  RotateCcw,
  Search,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime, formatINR, formatNumber, formatPct, pnlColor } from '../utils/formatters.js';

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

export default function GannSq9Section({ onSelectSymbol = null }) {
  const [scanData, setScanData] = useState(null);
  const [calcData, setCalcData] = useState(null);
  const [activeSymbol, setActiveSymbol] = useState('');
  const [manualPriceInput, setManualPriceInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [filterMode, setFilterMode] = useState('SUGGESTED');
  const [searchQuery, setSearchQuery] = useState('');
  const [error, setError] = useState('');

  const loadScan = useCallback(async (force = false) => {
    try {
      setError('');
      const res = await api.getGannNifty100(force);
      setScanData(res);
      setCalcData((prev) => {
        if (prev && !force) return prev;
        if (res?.defaultCalculator) {
          setActiveSymbol(res.defaultCalculator.symbol || '');
          setManualPriceInput(
            String(res.defaultCalculator.prevClose || res.defaultCalculator.referencePrice || '')
          );
          return res.defaultCalculator;
        }
        return prev;
      });
    } catch (err) {
      setError(err.message || 'Unable to run NIFTY 100 Gann Square of 9 scan.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadScan(false);
  }, [loadScan]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadScan(true);
      }
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadScan]);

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

  const handleCalculatePrice = async (priceVal, symLabel = 'CUSTOM INPUT') => {
    const num = Number(priceVal);
    if (!Number.isFinite(num) || num <= 0) return;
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

  const handleInspectStock = async (row) => {
    await handleCalculatePrice(row.prevClose, `${row.symbol} (Prev Close)`);
  };

  const stocks = scanData?.stocks || [];
  const sellSuggested = scanData?.sellSuggested || [];
  const buySuggested = scanData?.buySuggested || [];
  const removedStocks = scanData?.removedStocks || [];
  const suggested = scanData?.suggestedStocks || [];
  const summary = scanData?.summary || {};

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
                  {scanData?.totalTracked ?? 100} STOCKS TRACKED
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
                autoRefresh
                  ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                  : 'border-blue-400/20 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {autoRefresh ? 'Live Track (10s)' : 'Auto Paused'}
            </button>

            <button
              type="button"
              onClick={handleManualSync}
              disabled={syncing}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Scanning 100 LTPs...' : 'Scan NIFTY 100'}
            </button>
          </div>
        </div>

        {/* 4 Summary KPI Boxes */}
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4 tabular-nums">
          <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5">
            <div className="text-[10px] font-bold text-slate-400 uppercase">NIFTY 100 Monitored</div>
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
          Tracking live LTP, High &amp; Low of all NIFTY 100 stocks against exact Gann Recommendation levels...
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
                  {sellSuggested.slice(0, 6).map((item) => (
                    <div
                      key={item.symbol}
                      onClick={() => handleInspectStock(item)}
                      className="cursor-pointer rounded-xl border border-rose-400/20 bg-[#050a1c]/90 p-3.5 transition hover:border-rose-400/55"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-extrabold text-white">{item.symbol}</span>
                          <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] font-bold text-slate-300">
                            {item.matchedLevel?.name}
                          </span>
                        </div>
                        <span className="rounded-full border border-rose-400/35 bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                          High {formatNumber(item.high, 2)} vs Res {formatNumber(item.matchedLevel?.price, 2)}
                        </span>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                        <div>
                          <div className="text-[9px] text-slate-400">Prev Close</div>
                          <div className="font-bold text-slate-200">{formatINR(item.prevClose)}</div>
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
                      <div className="mt-1.5 text-[10px] text-rose-200/90">
                        Targets: {item.activeTargets.map((t) => formatNumber(t, 2)).join(' · ')}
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
                  {buySuggested.slice(0, 6).map((item) => (
                    <div
                      key={item.symbol}
                      onClick={() => handleInspectStock(item)}
                      className="cursor-pointer rounded-xl border border-emerald-400/20 bg-[#050a1c]/90 p-3.5 transition hover:border-emerald-400/55"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-extrabold text-white">{item.symbol}</span>
                          <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] font-bold text-slate-300">
                            {item.matchedLevel?.name}
                          </span>
                        </div>
                        <span className="rounded-full border border-emerald-400/35 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                          Low {formatNumber(item.low, 2)} vs Sup {formatNumber(item.matchedLevel?.price, 2)}
                        </span>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                        <div>
                          <div className="text-[9px] text-slate-400">Prev Close</div>
                          <div className="font-bold text-slate-200">{formatINR(item.prevClose)}</div>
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
                      <div className="mt-1.5 text-[10px] text-emerald-200/90">
                        Targets: {item.activeTargets.map((t) => formatNumber(t, 2)).join(' · ')}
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
                {removedStocks.slice(0, 12).map((r) => (
                  <span
                    key={r.symbol}
                    title={r.accurateReason}
                    className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-200"
                  >
                    {r.symbol}: {r.signal}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Interactive 7x7 Gann Square of 9 Calculator */}
          {calcData && (
            <div className="glass-panel rounded-2xl p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Calculator className="h-4.5 w-4.5 text-cyan-300" />
                  <div>
                    <h3 className="text-sm font-extrabold text-white">
                      Gann Square of 9 Intraday Calculator{' '}
                      {activeSymbol ? `— ${activeSymbol}` : ''}
                    </h3>
                    <p className="text-xs text-slate-400">
                      Input Price (Prev Day Close / CMP):{' '}
                      <strong className="text-amber-300">{formatNumber(calcData.referencePrice, 2)}</strong>{' '}
                      (√ = {calcData.sqrtPrice})
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleCalculatePrice(manualPriceInput, 'CUSTOM PRICE');
                  }}
                  className="flex flex-wrap items-center gap-2"
                >
                  <button
                    type="button"
                    onClick={() => handleCalculatePrice(100, 'REFERENCE 100')}
                    className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/20"
                  >
                    100 Ref
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCalculatePrice(2445, 'REFERENCE 2445')}
                    className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/20"
                  >
                    2445 Ref
                  </button>
                  <input
                    type="number"
                    step="0.05"
                    value={manualPriceInput}
                    onChange={(e) => setManualPriceInput(e.target.value)}
                    placeholder="Prev Close / CMP"
                    className="w-32 rounded-xl border border-blue-400/25 bg-[#050a1c] px-3 py-1.5 font-mono text-xs font-bold text-white focus:border-cyan-400 focus:outline-none tabular-nums"
                  />
                  <button
                    type="submit"
                    className="btn-electric rounded-xl px-3.5 py-1.5 text-xs font-bold text-white"
                  >
                    Calculate
                  </button>
                </form>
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
                      Recommendation Levels (Used Across All NIFTY 100 Stocks)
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

          {/* Full NIFTY 100 Live Gann Scanner Table */}
          <div className="glass-panel overflow-hidden rounded-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 px-5 py-4">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span className="text-sm font-bold text-white">
                  NIFTY 100 Live Gann Scanner ({filteredRows.length})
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
                      onClick={() => setFilterMode(t.id)}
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
                    <th className="px-3 py-3">Rec. Targets / Detail</th>
                    <th className="px-3 py-3 text-right">Matrix</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-blue-400/10">
                  {filteredRows.map((row) => (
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
                      <td className="max-w-[290px] px-3 py-2 text-[10px]" title={row.accurateReason}>
                        {row.isTriggered && row.activeTargets?.length > 0 && (
                          <div className="truncate font-semibold text-cyan-200">
                            T: {row.activeTargets.map((t) => t.toFixed(2)).join(' · ')} | SL {row.activeStopLoss?.toFixed(2)}
                          </div>
                        )}
                        <div className="truncate text-slate-400">{row.accurateReason}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex gap-1">
                          <button
                            type="button"
                            onClick={() => handleInspectStock(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-400/25 bg-blue-500/10 px-2 py-1 text-[10px] font-bold text-cyan-300 hover:bg-blue-500/25"
                          >
                            Sq 9
                          </button>
                          {onSelectSymbol && (
                            <button
                              type="button"
                              onClick={() => onSelectSymbol(row.symbol)}
                              className="inline-flex items-center rounded-lg border border-white/10 bg-white/5 px-1.5 py-1 text-[10px] text-slate-300 hover:text-white"
                              title="Open Live Chart"
                            >
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
