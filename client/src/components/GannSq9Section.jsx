import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BellRing,
  Calculator,
  CheckCircle2,
  Clock,
  Grid3x3,
  Layers,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { api } from '../services/api.js';
import { PAUSED_FEATURES } from '../config/pausedFeatures.js';
import {
  formatDateTime,
  formatINR,
  formatNumber,
  formatPct,
  formatTimeOnly,
  pnlColor,
} from '../utils/formatters.js';
import {
  isSnapshotMissingTodayEod,
  useNseMarketOpen,
  useOnNseRegularOpen,
} from '../utils/marketHours.js';
import GannIndexOptionsView from './GannIndexOptionsView.jsx';
import GannSignalBoards from './GannSignalBoards.jsx';
import SmcIndicatorStrip from './SmcIndicatorStrip.jsx';
import { cellBgClass, gannSignalBadge, playGannAlertTone } from './gannUtils.js';

export default function GannSq9Section({
  onSelectSymbol = null,
  onScanUpdated = null,
  onIndexScanUpdated = null,
  initialSubView = 'stocks',
}) {
  const isNifty500Paused = PAUSED_FEATURES.gannNifty500;
  const [activeSubView, setActiveSubView] = useState(() => {
    if (typeof window !== 'undefined' && window.location.hash.toLowerCase() === '#gann-nifty500') {
      return 'stocks';
    }
    if (typeof window !== 'undefined' && window.location.hash.toLowerCase() === '#gann-index-options') {
      return 'index-options';
    }
    if (isNifty500Paused) return 'index-options';
    return initialSubView === 'index-options' ? 'index-options' : 'stocks';
  });
  const [scanData, setScanData] = useState(null);
  const [indexScanData, setIndexScanData] = useState(null);
  const [indexLoading, setIndexLoading] = useState(true);
  const [indexSyncing, setIndexSyncing] = useState(false);
  const [indexError, setIndexError] = useState('');
  const [indexToasts, setIndexToasts] = useState([]);
  const [soundEnabled, setSoundEnabled] = useState(() => {
    try {
      return localStorage.getItem('gt_gann_index_sound') !== 'off';
    } catch {
      return true;
    }
  });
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
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllRows, setShowAllRows] = useState(false);
  const [error, setError] = useState('');
  const eodCatchupTriggeredRef = useRef(false);
  const indexEodCatchupTriggeredRef = useRef(false);
  const seenIntimationIdsRef = useRef(new Set());
  const firstIndexLoadRef = useRef(true);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  useEffect(() => {
    const syncSubHash = () => {
      const h = window.location.hash.toLowerCase();
      if (h === '#gann-index-options') setActiveSubView('index-options');
      else if (h === '#gann-nifty500') setActiveSubView('stocks');
    };
    window.addEventListener('hashchange', syncSubHash);
    return () => window.removeEventListener('hashchange', syncSubHash);
  }, []);

  const handleSelectSubView = (nextView, e = null) => {
    e?.preventDefault?.();
    setActiveSubView(nextView);
    if (typeof window !== 'undefined') {
      const nextHash = nextView === 'index-options' ? '#gann-index-options' : '#gann-nifty500';
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, '', nextHash);
      }
    }
  };

  const handleToggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('gt_gann_index_sound', next ? 'on' : 'off');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const ingestIndexIntimations = useCallback((res) => {
    const incoming = Array.isArray(res?.intimations) ? res.intimations : [];
    if (incoming.length === 0) {
      firstIndexLoadRef.current = false;
      return;
    }

    if (firstIndexLoadRef.current) {
      firstIndexLoadRef.current = false;
      incoming.forEach((item) => seenIntimationIdsRef.current.add(item.id));
      const initialActive = incoming.filter((i) => i.eventType !== 'REMOVED').slice(0, 2);
      if (initialActive.length > 0) {
        setIndexToasts(initialActive);
      }
      return;
    }

    const freshItems = [];
    for (const item of incoming) {
      if (!seenIntimationIdsRef.current.has(item.id)) {
        seenIntimationIdsRef.current.add(item.id);
        freshItems.push(item);
      }
    }

    if (freshItems.length > 0) {
      setIndexToasts((prev) => [...freshItems, ...prev].slice(0, 3));
      if (soundEnabledRef.current) {
        playGannAlertTone(freshItems[0]?.eventType);
      }
      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        freshItems.slice(0, 2).forEach((item) => {
          try {
            new Notification(`Ghost Trader Gann: ${item.displayName || item.symbol}`, {
              body: item.message,
              tag: item.id,
            });
          } catch {
            // ignore desktop notification failure
          }
        });
      }
    }
  }, []);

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
      if (isNifty500Paused) {
        setLoading(false);
        return;
      }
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
    [isNifty500Paused, marketOpen, onScanUpdated]
  );

  const loadIndexScan = useCallback(
    async (force = false) => {
      try {
        setIndexError('');
        const res = await api.getGannIndexOptions(force);
        setIndexScanData(res);
        onIndexScanUpdated?.(res);
        ingestIndexIntimations(res);
        if (
          !force &&
          !marketOpen &&
          !indexEodCatchupTriggeredRef.current &&
          res?.cachedSnapshot &&
          isSnapshotMissingTodayEod(res?.fetchedAt)
        ) {
          indexEodCatchupTriggeredRef.current = true;
          setIndexSyncing(true);
          try {
            const fresh = await api.getGannIndexOptions(true);
            setIndexScanData(fresh);
            onIndexScanUpdated?.(fresh);
            ingestIndexIntimations(fresh);
          } catch {
            // keep cached snapshot visible if EOD catch-up transiently fails
          } finally {
            setIndexSyncing(false);
          }
        }
      } catch (err) {
        setIndexError(err.message || 'Unable to scan Index Options & Futures.');
      } finally {
        setIndexLoading(false);
      }
    },
    [ingestIndexIntimations, marketOpen, onIndexScanUpdated]
  );

  useEffect(() => {
    if (!isNifty500Paused) {
      loadScan(false);
    } else {
      setLoading(false);
    }
    loadIndexScan(false);
  }, [isNifty500Paused, loadScan, loadIndexScan]);

  useEffect(() => {
    if (marketOpen) {
      eodCatchupTriggeredRef.current = false;
      indexEodCatchupTriggeredRef.current = false;
    }
    if (!autoRefresh || !marketOpen) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        if (!isNifty500Paused) {
          loadScan(activeSubView === 'stocks');
        }
        loadIndexScan(true);
      }
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, marketOpen, activeSubView, isNifty500Paused, loadScan, loadIndexScan]);

  useOnNseRegularOpen(() => {
    if (!autoRefresh) return;
    eodCatchupTriggeredRef.current = false;
    indexEodCatchupTriggeredRef.current = false;
    if (!isNifty500Paused) {
      void loadScan(true);
    }
    void loadIndexScan(true);
  });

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

  const handleManualIndexSync = async () => {
    setIndexSyncing(true);
    try {
      await loadIndexScan(true);
    } finally {
      setIndexSyncing(false);
    }
  };

  const handleResetIndexSession = async () => {
    setIndexSyncing(true);
    try {
      await api.resetGannIndexOptionsState();
      seenIntimationIdsRef.current.clear();
      firstIndexLoadRef.current = true;
      setIndexToasts([]);
      await loadIndexScan(true);
    } catch (err) {
      setIndexError(err.message || 'Failed to reset Index Options session watch state.');
    } finally {
      setIndexSyncing(false);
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
  const indexScripts = indexScanData?.stocks || [];
  const searchableUniverse = useMemo(() => {
    const combined = [...indexScripts, ...stocks];
    const seen = new Set();
    return combined.filter((item) => {
      if (!item?.symbol || seen.has(item.symbol)) return false;
      seen.add(item.symbol);
      return true;
    });
  }, [indexScripts, stocks]);

  const calcMatchingStocks = useMemo(() => {
    const q = calcStockSearch.trim().toUpperCase();
    if (!q) return [];
    const exact = [];
    const prefix = [];
    const contains = [];
    for (const s of searchableUniverse) {
      const sym = String(s.symbol || '').toUpperCase();
      const disp = String(s.displayName || '').toUpperCase();
      if (sym === q || disp === q) exact.push(s);
      else if (sym.startsWith(q) || disp.startsWith(q)) prefix.push(s);
      else if (sym.includes(q) || disp.includes(q)) contains.push(s);
    }
    return [...exact, ...prefix, ...contains].slice(0, 8);
  }, [searchableUniverse, calcStockSearch]);

  const handleSelectCalcStock = async (stockRow) => {
    if (!stockRow?.prevClose) return;
    setCalcStockSearch(stockRow.symbol);
    setCalcSearchFocused(false);
    setCalcSearchNotice('');
    await handleCalculatePrice(
      stockRow.prevClose,
      `${stockRow.displayName || stockRow.symbol} (Prev Close ${formatINR(stockRow.prevClose)})`
    );
  };

  const handleSearchStockSubmit = async (e) => {
    e.preventDefault();
    const q = calcStockSearch.trim().toUpperCase();
    if (!q) return;
    const match =
      searchableUniverse.find((s) => s.symbol === q || s.displayName?.toUpperCase() === q) ||
      searchableUniverse.find((s) => s.symbol.startsWith(q) || s.displayName?.toUpperCase().startsWith(q)) ||
      searchableUniverse.find((s) => s.symbol.includes(q) || s.displayName?.toUpperCase().includes(q));
    if (!match) {
      setCalcSearchNotice(`No tracked script matching "${q}" found in Gann Index/NIFTY 500 scans.`);
      return;
    }
    await handleSelectCalcStock(match);
  };
  const suggested = scanData?.suggestedStocks || [];
  const summary = scanData?.summary || {};
  const stockAccurateCount = Number(summary.accurateEntryCount ?? suggested.length ?? 0);
  const indexAccurateCount = Number(
    indexScanData?.summary?.accurateEntryCount ?? indexScanData?.suggestedStocks?.length ?? 0
  );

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
      {/* Dedicated Sub-Links Inside Gann Sq 9 Page: NIFTY 500 Scan vs Index Options (6 Scripts) */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="#gann-nifty500"
            onClick={(e) => handleSelectSubView('stocks', e)}
            className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
              activeSubView === 'stocks'
                ? 'border-emerald-400/50 bg-emerald-500/20 text-white shadow-sm'
                : 'border-white/10 bg-white/5 text-slate-300 hover:border-white/25 hover:text-white'
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5 text-emerald-300" />
            <span>NIFTY 500 Stocks Scan</span>
            {isNifty500Paused ? (
              <span className="rounded-full border border-amber-400/45 bg-amber-500/20 px-2 py-0.5 text-[9px] font-black tracking-wider text-amber-200 uppercase">
                PAUSED
              </span>
            ) : (
              stockAccurateCount > 0 && (
                <span className="inline-flex h-4.5 min-w-[1.15rem] items-center justify-center rounded-full bg-amber-400 px-1.5 text-[10px] font-black text-slate-950 tabular-nums">
                  {stockAccurateCount}
                </span>
              )
            )}
          </a>

          <a
            href="#gann-index-options"
            onClick={(e) => handleSelectSubView('index-options', e)}
            className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
              activeSubView === 'index-options'
                ? 'border-fuchsia-400/55 bg-fuchsia-500/20 text-white shadow-sm'
                : 'border-cyan-400/30 bg-cyan-500/10 text-cyan-100 hover:border-cyan-400/55 hover:bg-cyan-500/20'
            }`}
          >
            <Layers className="h-3.5 w-3.5 text-amber-300" />
            <span>Index Options (NIFTY · SENSEX · BANKNIFTY Spot &amp; Fut)</span>
            {indexAccurateCount > 0 ? (
              <span
                title={`${indexAccurateCount} Index/Future script${indexAccurateCount === 1 ? '' : 's'} kept accurate in Gann Sq 9`}
                className="inline-flex h-4.5 min-w-[1.15rem] items-center justify-center rounded-full bg-amber-400 px-1.5 text-[10px] font-black text-slate-950 shadow-[0_0_10px_rgba(251,191,36,0.55)] tabular-nums"
              >
                {indexAccurateCount}
              </span>
            ) : (
              <span className="rounded-full border border-cyan-400/30 bg-cyan-500/15 px-1.5 py-0.5 text-[9px] font-bold text-cyan-200">
                6 SCRIPTS
              </span>
            )}
          </a>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          <BellRing className={`h-3.5 w-3.5 ${indexAccurateCount > 0 ? 'text-amber-300' : 'text-cyan-400'}`} />
          <span>
            {activeSubView === 'index-options'
              ? 'Viewing dedicated 6-Script Index & Futures Monitor + Intimations'
              : 'Click Index Options for live 6-script monitoring & kept-accurate alerts'}
          </span>
        </div>
      </div>

      {activeSubView === 'index-options' ? (
        <GannIndexOptionsView
          scanData={indexScanData}
          loading={indexLoading}
          syncing={indexSyncing}
          error={indexError}
          marketOpen={marketOpen}
          autoRefresh={autoRefresh}
          onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
          onManualSync={handleManualIndexSync}
          onResetState={handleResetIndexSession}
          onBackToStocks={() => handleSelectSubView('stocks')}
          soundEnabled={soundEnabled}
          onToggleSound={handleToggleSound}
          toasts={indexToasts}
          onDismissToast={(id) => setIndexToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      ) : isNifty500Paused ? (
        <div className="glass-panel-glow rounded-3xl border border-amber-400/40 bg-gradient-to-br from-amber-500/10 via-slate-950/80 to-cyan-500/10 p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/45 bg-amber-500/20 px-3 py-1 text-[11px] font-black tracking-wider text-amber-200 uppercase">
                <Clock className="h-3.5 w-3.5" />
                Temporarily Paused
              </div>
              <h2 className="text-lg font-extrabold text-white sm:text-xl">
                Gann Square of 9 — NIFTY 500 Stocks Scanning Paused
              </h2>
              <p className="max-w-2xl text-xs leading-relaxed text-slate-300 sm:text-sm">
                Live automated scanning of all 500 NIFTY 500 equities has been paused cleanly across background schedulers, cron jobs, and the UI until you prompt to resume it.
                <strong> Index Options (6 Scripts)</strong> and the manual <strong>7×7 Gann Calculator</strong> below remain active.
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleSelectSubView('index-options')}
              className="btn-electric inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white"
            >
              <Layers className="h-3.5 w-3.5" />
              Open Active Index Options Monitor
            </button>
          </div>
        </div>
      ) : (
        <>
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
            <GannSignalBoards
              scanData={scanData}
              searchQuery={searchQuery}
              entityLabel="Stocks"
              exportPrefix="ghost-trader-gann-track"
            />
          )}
        </>
      )}

          {/* Interactive 7x7 Gann Square of 9 Calculator (NIFTY 500 View Only — Strictly Manual Client Input) */}
          {activeSubView === 'stocks' && calcData && (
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
                          placeholder="Search stock / index / fut (e.g. NIFTY FUT)..."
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
                              <span className="font-extrabold text-white">{m.displayName || m.symbol}</span>
                              <span className="ml-1.5 text-[10px] text-slate-400">{m.contractSymbol || m.indexGroup}</span>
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
                      Recommendation Levels (Used Across Index Options &amp; NIFTY 500)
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

          {/* Full NIFTY 500 Live Gann Scanner Table (when NIFTY 500 Stocks sub-view active) */}
          {activeSubView === 'stocks' && !loading && scanData && (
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
                      <td className="max-w-[290px] px-3 py-2 text-[10px]" title={row.smc?.summary || row.accurateReason}>
                        {row.isTriggered && row.activeTargets?.length > 0 && (
                          <div className="truncate font-semibold text-cyan-200">
                            T: {row.activeTargets.map((t) => t.toFixed(2)).join(' · ')} | SL {row.activeStopLoss?.toFixed(2)}
                          </div>
                        )}
                        {row.smc?.available && (
                          <div className="mt-1">
                            <SmcIndicatorStrip smc={row.smc} compact />
                          </div>
                        )}
                        <div className="mt-0.5 truncate text-slate-400">{row.accurateReason}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {onSelectSymbol ? (
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(row.symbol)}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:border-cyan-400/40 hover:text-white"
                            title="Open in Watchlist & Chart"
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
          )}
    </section>
  );
}
