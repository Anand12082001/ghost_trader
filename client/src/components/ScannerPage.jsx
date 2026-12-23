import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Bell,
  BellRing,
  CandlestickChart,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileSpreadsheet,
  Info,
  Layers,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Target,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatINR, formatNumber, formatPct } from '../utils/formatters.js';
import { getNseMarketState, useOnNseRegularOpen } from '../utils/marketHours.js';
import SmcIndicatorStrip from './SmcIndicatorStrip.jsx';

const DEFAULT_PARAMS = {
  period: 10,
  multiplier: 3,
  tolerancePct: 0.1,
};

const SCANNER_TABS = [
  {
    id: '1h_15m',
    label: 'Scanner 1 · 1H → 15m',
    rule1Label: '1H',
    rule2Label: '15m',
    shortUniverseLabel: 'NIFTY 50',
    universeLabel: '50 NIFTY stocks',
    defaultUniverseCount: 50,
    openRefreshSec: 60,
    hasExcel: false,
    subtitle: 'NIFTY 50 · Rule 1 (1H) → Rule 2 (15m) → Rule 3 (15m S/R Touch)',
  },
  {
    id: '4h_1h',
    label: 'Scanner 2 · 4H → 1H',
    rule1Label: '4H',
    rule2Label: '1H',
    shortUniverseLabel: 'NSE F&O',
    universeLabel: '218 NSE F&O stocks',
    defaultUniverseCount: 218,
    openRefreshSec: 180,
    hasExcel: true,
    excelTitle: 'Scanner 2 Daily Auto-Saved Excel (.xlsx)',
    excelPrefix: 'scanner2-4h-1h',
    subtitle: 'All NSE F&O (218) · Rule 1 (4H) → Rule 2 (1H) → Rule 3 (1H S/R Touch)',
  },
  {
    id: '1d_4h',
    label: 'Scanner 3 · 1D → 4H',
    rule1Label: '1D',
    rule2Label: '4H',
    shortUniverseLabel: 'NSE F&O',
    universeLabel: '218 NSE F&O stocks',
    defaultUniverseCount: 218,
    openRefreshSec: 300,
    hasExcel: true,
    excelTitle: 'Scanner 3 Daily Auto-Saved Excel (.xlsx)',
    excelPrefix: 'scanner3-1d-4h',
    subtitle: 'All NSE F&O (218) · Rule 1 (1D) → Rule 2 (4H) → Rule 3 (4H S/R Touch)',
  },
];

const AUTO_SCAN_OPEN_SEC = 60;
const AUTO_SCAN_CLOSED_SEC = 180;

function normalizePresetId(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === '4h_1h' || clean === '4h-1h') return '4h_1h';
  if (clean === '1d_4h' || clean === '1d-4h') return '1d_4h';
  return '1h_15m';
}

function getRefreshSeconds(data, presetId = '1h_15m') {
  if (!data?.marketOpen) return AUTO_SCAN_CLOSED_SEC;
  const tab = SCANNER_TABS.find((t) => t.id === presetId);
  return tab?.openRefreshSec || AUTO_SCAN_OPEN_SEC;
}

function formatStLevel(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return formatINR(value);
}

function GhostTraderTouchLogo({ size = 'md', pulse = false, title = 'Touched Today (IST)' }) {
  const dimCls =
    size === 'lg'
      ? 'h-9 w-9 rounded-xl'
      : size === 'sm'
      ? 'h-4 w-4 rounded-[5px]'
      : size === 'xs'
      ? 'h-3.5 w-3.5 rounded-[4px]'
      : 'h-7 w-7 rounded-lg';

  return (
    <span
      title={title}
      className={`relative inline-flex shrink-0 overflow-hidden border border-emerald-400/70 bg-black/80 shadow-[0_0_16px_rgba(16,185,129,0.5)] ${dimCls}`}
    >
      <img
        src="/logos/ghost-trader-candlestick.jpg"
        alt="Ghost Trader Today Touch"
        className="h-full w-full object-cover"
      />
      {pulse && (
        <span className="pointer-events-none absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]" />
      )}
    </span>
  );
}

function isItemTouchedToday(item, payloadDateKey, currentIstDateKey) {
  if (!item || typeof item !== 'object') return false;
  if (item.touchedToday && (item.touchedTodayDateKey || payloadDateKey) === currentIstDateKey) {
    return true;
  }
  if (item.lastTouch?.candleDateKey && item.lastTouch.candleDateKey === currentIstDateKey) {
    return true;
  }
  return false;
}

function playScannerEntryChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [740, 987.77].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);
      gain.gain.setValueAtTime(0.05, now + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.18);
    });
    window.setTimeout(() => ctx.close?.().catch(() => {}), 500);
  } catch {
    // Ignore autoplay restrictions
  }
}

export default function ScannerPage({
  activePreset: activePresetProp = null,
  onPresetChange = null,
  siteKilled = false,
  killSwitch = null,
  onSelectSymbol = null,
  onScanUpdated = null,
  onOpenNotifications = null,
}) {
  const [activePreset, setActivePreset] = useState(() => normalizePresetId(activePresetProp));
  const [dataByPreset, setDataByPreset] = useState({
    '1h_15m': null,
    '4h_1h': null,
    '1d_4h': null,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const data = dataByPreset[activePreset] || null;
  const activeTabMeta = SCANNER_TABS.find((t) => t.id === activePreset) || SCANNER_TABS[0];
  const rule1TfLabel = data?.rule1Timeframe || activeTabMeta.rule1Label;
  const rule2TfLabel = data?.rule2Timeframe || activeTabMeta.rule2Label;
  const universeShortLabel = data?.universe || activeTabMeta.shortUniverseLabel;

  const [appliedParams, setAppliedParams] = useState(DEFAULT_PARAMS);
  const [periodInput, setPeriodInput] = useState(String(DEFAULT_PARAMS.period));
  const [multiplierInput, setMultiplierInput] = useState(String(DEFAULT_PARAMS.multiplier));
  const [toleranceInput, setToleranceInput] = useState(DEFAULT_PARAMS.tolerancePct.toFixed(2));
  const [showSettings, setShowSettings] = useState(false);
  const [showRulesGuide, setShowRulesGuide] = useState(false);
  const [showFailed, setShowFailed] = useState(false);
  const [showBatchFeed, setShowBatchFeed] = useState(true);
  const [showTradeMonitors, setShowTradeMonitors] = useState(true);
  const [dailyExcelDatesByPreset, setDailyExcelDatesByPreset] = useState({
    '4h_1h': [],
    '1d_4h': [],
  });
  const [selectedExcelDateByPreset, setSelectedExcelDateByPreset] = useState({
    '4h_1h': '',
    '1d_4h': '',
  });
  const dailyExcelDates = dailyExcelDatesByPreset[activePreset] || [];
  const selectedExcelDate = selectedExcelDateByPreset[activePreset] || '';
  const [downloadingExcel, setDownloadingExcel] = useState(false);
  const [downloadingMaster, setDownloadingMaster] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [freshEntryIds, setFreshEntryIds] = useState([]);

  const [autoRefresh, setAutoRefresh] = useState(true);
  const [countdownSec, setCountdownSec] = useState(AUTO_SCAN_OPEN_SEC);

  const [stageView, setStageView] = useState('final'); // 'final' | 'rule2' | 'rule1'
  const [touchMode, setTouchMode] = useState('since_flip'); // 'since_flip' | 'today' | 'touching_now'
  const [signalFilter, setSignalFilter] = useState('ALL'); // 'ALL' | 'BUY' | 'SELL'
  const [sortBy, setSortBy] = useState('today_first'); // 'today_first' | 'live_touch' | 'most_prior' | 'fresh_touch'
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedSymbol, setHighlightedSymbol] = useState('');

  const inFlightPresetsRef = useRef(new Set());
  const dataByPresetRef = useRef({ '1h_15m': null, '4h_1h': null, '1d_4h': null });
  const activePresetRef = useRef(activePreset);
  activePresetRef.current = activePreset;
  const seenNotificationIdsByPresetRef = useRef({
    '1h_15m': new Set(),
    '4h_1h': new Set(),
    '1d_4h': new Set(),
  });
  const firstScanDoneByPresetRef = useRef({
    '1h_15m': false,
    '4h_1h': false,
    '1d_4h': false,
  });

  const runScan = useCallback(
    async ({ force = false, params = appliedParams, silent = false, preset = activePresetRef.current } = {}) => {
      if (siteKilled && force) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      const targetPreset = normalizePresetId(preset);
      if (inFlightPresetsRef.current.has(targetPreset)) return;
      inFlightPresetsRef.current.add(targetPreset);
      if (!silent && !dataByPresetRef.current[targetPreset]) {
        setLoading(true);
      } else if (targetPreset === activePresetRef.current) {
        setRefreshing(true);
      }
      if (!silent) setErrorMsg('');

      try {
        const res = await api.getScanner({
          preset: targetPreset,
          force,
          period: params.period,
          multiplier: params.multiplier,
          tolerancePct: params.tolerancePct,
          includeMcx: false,
        });
        dataByPresetRef.current = {
          ...dataByPresetRef.current,
          [targetPreset]: res,
        };
        setDataByPreset((prev) => ({
          ...prev,
          [targetPreset]: res,
        }));
        if (targetPreset === activePresetRef.current) {
          setCountdownSec(getRefreshSeconds(res, targetPreset));
        }
        setErrorMsg('');
        onScanUpdated?.(res, targetPreset);

        if ((targetPreset === '4h_1h' || targetPreset === '1d_4h') && res?.dailyExcelExport) {
          const av = Array.isArray(res.dailyExcelExport.availableDates)
            ? res.dailyExcelExport.availableDates
            : [];
          if (av.length > 0) {
            setDailyExcelDatesByPreset((prev) => ({ ...prev, [targetPreset]: av }));
            setSelectedExcelDateByPreset((prev) => ({
              ...prev,
              [targetPreset]: prev[targetPreset] || res.dailyExcelExport.dateKey || av[0]?.dateKey || '',
            }));
          } else if (res.dailyExcelExport.dateKey) {
            setSelectedExcelDateByPreset((prev) => ({
              ...prev,
              [targetPreset]: prev[targetPreset] || res.dailyExcelExport.dateKey,
            }));
          }
        }

        const batchItems = Array.isArray(res?.notificationBatch) ? res.notificationBatch : [];
        const seenSet = seenNotificationIdsByPresetRef.current[targetPreset];
        if (!firstScanDoneByPresetRef.current[targetPreset]) {
          firstScanDoneByPresetRef.current[targetPreset] = true;
          batchItems.forEach((b) => seenSet.add(b.id));
        } else {
          const arrivals = [];
          for (const b of batchItems) {
            if (b?.id && !seenSet.has(b.id)) {
              seenSet.add(b.id);
              arrivals.push(b.id);
            }
          }
          if (arrivals.length > 0) {
            setFreshEntryIds((prev) => [...arrivals, ...prev].slice(0, 50));
            if (soundEnabled) {
              playScannerEntryChime();
            }
          }
        }
      } catch (err) {
        if (!silent || targetPreset === activePresetRef.current) {
          setErrorMsg(err?.message || 'Unable to run Supertrend scanner.');
        }
      } finally {
        inFlightPresetsRef.current.delete(targetPreset);
        if (targetPreset === activePresetRef.current || inFlightPresetsRef.current.size === 0) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [appliedParams, onScanUpdated, siteKilled, soundEnabled]
  );

  const loadExcelLogsForPreset = useCallback((targetPreset) => {
    const clean = normalizePresetId(targetPreset);
    if (clean !== '4h_1h' && clean !== '1d_4h') return;
    api
      .getScannerExcelDailyLogs(clean)
      .then((logs) => {
        if (Array.isArray(logs?.dates) && logs.dates.length > 0) {
          setDailyExcelDatesByPreset((prev) => ({ ...prev, [clean]: logs.dates }));
          setSelectedExcelDateByPreset((prev) => ({
            ...prev,
            [clean]: prev[clean] || logs.dates[0].dateKey,
          }));
        } else if (logs?.todayDateKey) {
          setSelectedExcelDateByPreset((prev) => ({
            ...prev,
            [clean]: prev[clean] || logs.todayDateKey,
          }));
        }
      })
      .catch(() => {});
  }, []);

  // Load last scanned snapshots once on mount even when killed (and re-sync cleanly on Restart)
  useEffect(() => {
    const initial = activePresetRef.current;
    runScan({ force: false, params: appliedParams, preset: initial });
    loadExcelLogsForPreset(initial);
    for (const tab of SCANNER_TABS) {
      if (tab.id !== initial) {
        runScan({ force: false, params: appliedParams, silent: true, preset: tab.id });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKilled]);

  const handleSelectPreset = useCallback(
    (nextPreset, notifyParent = true) => {
      const clean = normalizePresetId(nextPreset);
      setActivePreset(clean);
      setErrorMsg('');
      if (notifyParent) {
        onPresetChange?.(clean);
      }
      loadExcelLogsForPreset(clean);
      const cached = dataByPresetRef.current[clean];
      setCountdownSec(getRefreshSeconds(cached, clean));
      if (!cached) {
        setLoading(true);
        runScan({ force: false, params: appliedParams, preset: clean });
      }
    },
    [appliedParams, loadExcelLogsForPreset, onPresetChange, runScan]
  );

  // Sync external dropdown selection from App navbar into ScannerPage
  useEffect(() => {
    if (!activePresetProp) return;
    const cleanProp = normalizePresetId(activePresetProp);
    if (cleanProp !== activePresetRef.current) {
      handleSelectPreset(cleanProp, false);
    }
  }, [activePresetProp, handleSelectPreset]);

  const handleDownloadDailyExcel = async () => {
    setDownloadingExcel(true);
    setErrorMsg('');
    try {
      await api.downloadScannerDailyExcel(activePreset, selectedExcelDate || data?.dateKey || '');
    } catch (err) {
      setErrorMsg(err?.message || `Unable to download ${activeTabMeta.label} daily Excel sheet.`);
    } finally {
      setDownloadingExcel(false);
    }
  };

  const handleDownloadMasterExcel = async () => {
    setDownloadingMaster(true);
    setErrorMsg('');
    try {
      await api.downloadScannerMasterExcel(activePreset);
    } catch (err) {
      setErrorMsg(err?.message || `Unable to download ${activeTabMeta.label} Master Excel workbook.`);
    } finally {
      setDownloadingMaster(false);
    }
  };

  // Live automatic rescan timer with visibility guard (paused completely when Master Kill Switch ON)
  useEffect(() => {
    if (!autoRefresh || siteKilled) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const curPreset = activePresetRef.current;
      if (inFlightPresetsRef.current.has(curPreset)) return;
      setCountdownSec((prev) => {
        if (prev <= 1) {
          const currentData = dataByPresetRef.current[curPreset];
          runScan({
            force: false,
            params: appliedParams,
            silent: true,
            preset: curPreset,
          });
          return getRefreshSeconds(currentData, curPreset);
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, appliedParams, runScan, siteKilled]);

  useOnNseRegularOpen(() => {
    if (!autoRefresh || siteKilled) return;
    void runScan({ force: true, params: appliedParams, silent: activePresetRef.current !== '1h_15m', preset: '1h_15m' });
    void runScan({ force: true, params: appliedParams, silent: activePresetRef.current !== '4h_1h', preset: '4h_1h' });
    void runScan({ force: true, params: appliedParams, silent: activePresetRef.current !== '1d_4h', preset: '1d_4h' });
  });

  const handleApplyParams = (e) => {
    e.preventDefault();
    const parsedPeriod = Math.min(50, Math.max(2, Math.round(Number(periodInput) || DEFAULT_PARAMS.period)));
    const parsedMultiplier = Math.min(10, Math.max(0.5, Number(multiplierInput) || DEFAULT_PARAMS.multiplier));
    const parsedTolerance = Math.min(3, Math.max(0, Number(toleranceInput) ?? DEFAULT_PARAMS.tolerancePct));
    const nextParams = {
      period: parsedPeriod,
      multiplier: Number(parsedMultiplier.toFixed(2)),
      tolerancePct: Number(parsedTolerance.toFixed(3)),
    };
    setPeriodInput(String(nextParams.period));
    setMultiplierInput(String(nextParams.multiplier));
    setToleranceInput(nextParams.tolerancePct.toFixed(2));
    setAppliedParams(nextParams);
    runScan({ force: true, params: nextParams });
  };

  const handleResetParams = () => {
    setPeriodInput(String(DEFAULT_PARAMS.period));
    setMultiplierInput(String(DEFAULT_PARAMS.multiplier));
    setToleranceInput(DEFAULT_PARAMS.tolerancePct.toFixed(2));
    setAppliedParams(DEFAULT_PARAMS);
    runScan({ force: true, params: DEFAULT_PARAMS });
  };

  const summary = data?.summary || {};
  const activeParams = data?.params || appliedParams;
  const formattedTolPct = Number(activeParams?.tolerancePct ?? DEFAULT_PARAMS.tolerancePct).toFixed(2);
  const currentIstDateKey = getNseMarketState().dateKey;

  const stageItems = useMemo(() => {
    if (!data) return [];
    if (stageView === 'rule1') return data.rule1Matches || [];
    if (stageView === 'rule2') return data.rule2Matches || [];
    return data.finalMatches || [];
  }, [data, stageView]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    const list = stageItems.filter((item) => {
      if ((item.exchange || 'NSE') === 'MCX') {
        return false;
      }
      if (stageView === 'final' && touchMode === 'touching_now' && !item.touchingNow) {
        return false;
      }
      if (
        stageView === 'final' &&
        touchMode === 'today' &&
        !isItemTouchedToday(item, data?.dateKey, currentIstDateKey)
      ) {
        return false;
      }
      if (signalFilter !== 'ALL' && item.signal !== signalFilter) {
        return false;
      }
      if (q) {
        const symMatch = String(item.symbol || '').toUpperCase().includes(q);
        const labelMatch = String(item.label || '').toUpperCase().includes(q);
        const secMatch = String(item.sector || '').toUpperCase().includes(q);
        if (!symMatch && !labelMatch && !secMatch) return false;
      }
      return true;
    });

    if (sortBy === 'today_first') {
      return [...list].sort((a, b) => {
        const aToday = isItemTouchedToday(a, data?.dateKey, currentIstDateKey);
        const bToday = isItemTouchedToday(b, data?.dateKey, currentIstDateKey);
        if (aToday !== bToday) return aToday ? -1 : 1;
        if (aToday && bToday) {
          if (Boolean(a.touchingNow) !== Boolean(b.touchingNow)) return a.touchingNow ? -1 : 1;
          const timeDiff = (b.touchedTodayTimeSec ?? 0) - (a.touchedTodayTimeSec ?? 0);
          if (timeDiff !== 0) return timeDiff;
        }
        if (Boolean(a.touchingNow) !== Boolean(b.touchingNow)) return a.touchingNow ? -1 : 1;
        return Math.abs(a.liveDistancePct ?? 999) - Math.abs(b.liveDistancePct ?? 999);
      });
    }
    if (sortBy === 'most_prior') {
      return [...list].sort(
        (a, b) =>
          (b.priorTouchCount ?? 0) - (a.priorTouchCount ?? 0) ||
          (b.touchCount ?? 0) - (a.touchCount ?? 0) ||
          Math.abs(a.liveDistancePct ?? 999) - Math.abs(b.liveDistancePct ?? 999)
      );
    }
    if (sortBy === 'fresh_touch') {
      return [...list].sort(
        (a, b) =>
          (a.priorTouchCount ?? 0) - (b.priorTouchCount ?? 0) ||
          (a.touchingNow === b.touchingNow ? 0 : a.touchingNow ? -1 : 1) ||
          Math.abs(a.liveDistancePct ?? 999) - Math.abs(b.liveDistancePct ?? 999)
      );
    }
    return list;
  }, [stageItems, stageView, touchMode, signalFilter, sortBy, searchQuery, data?.dateKey, currentIstDateKey]);

  const notificationBatch = useMemo(() => {
    const raw = Array.isArray(data?.notificationBatch) ? data.notificationBatch : [];
    return raw.filter((item) => (item.exchange || 'NSE') !== 'MCX');
  }, [data]);

  const latestBatchSummary = data?.latestEntryBatch || data?.liveEntryBatches?.[0] || null;
  const freshSet = useMemo(() => new Set(freshEntryIds), [freshEntryIds]);
  const tradeSummary = data?.tradeSummary || {};
  const monitoredTrades = useMemo(() => {
    const raw = Array.isArray(data?.monitoredTrades) ? data.monitoredTrades : [];
    return raw.filter((item) => (item.exchange || 'NSE') !== 'MCX');
  }, [data]);

  const finalCounts = useMemo(() => {
    const finals = (data?.finalMatches || []).filter((x) => (x.exchange || 'NSE') !== 'MCX');
    const todayMatches = finals
      .filter((x) => isItemTouchedToday(x, data?.dateKey, currentIstDateKey))
      .sort((a, b) => (b.touchedTodayTimeSec ?? 0) - (a.touchedTodayTimeSec ?? 0));
    return {
      sinceFlip: finals.length,
      touchingNow: finals.filter((x) => x.touchingNow).length,
      touchedToday: todayMatches.length,
      todayMatches,
    };
  }, [data, currentIstDateKey]);

  const todayTouchedSymbolSet = useMemo(
    () => new Set(finalCounts.todayMatches.map((x) => `${x.exchange || 'NSE'}:${x.symbol}`)),
    [finalCounts.todayMatches]
  );

  const jumpToTodayStock = (item) => {
    const sym = typeof item === 'string' ? item : item?.symbol;
    if (!sym) return;
    setStageView('final');
    if (touchMode === 'touching_now') {
      setTouchMode('today');
    }
    if (signalFilter !== 'ALL' && item?.signal && item.signal !== signalFilter) {
      setSignalFilter('ALL');
    }
    if (searchQuery.trim() && !sym.toUpperCase().includes(searchQuery.trim().toUpperCase())) {
      setSearchQuery('');
    }
    setHighlightedSymbol(sym);
    window.setTimeout(() => {
      document
        .getElementById(`scanner-card-${activePreset}-${sym}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    window.setTimeout(() => {
      setHighlightedSymbol((prev) => (prev === sym ? '' : prev));
    }, 3500);
  };

  const handleSelectStage = (nextStage) => {
    setStageView(nextStage);
  };

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="glass-panel rounded-2xl border border-cyan-400/25 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-extrabold tracking-wide text-cyan-200 uppercase">
                <Radio className="h-3.5 w-3.5 text-cyan-300" />
                {universeShortLabel} · Multi-Timeframe Scanner
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                  autoRefresh
                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-500/40 bg-slate-800/70 text-slate-300'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    autoRefresh ? 'animate-pulse bg-emerald-400' : 'bg-slate-400'
                  }`}
                />
                {autoRefresh
                  ? refreshing
                    ? `Scanning ${universeShortLabel}...`
                    : `Auto-Live (${countdownSec}s)`
                  : 'Auto-Scan Paused'}
              </span>
              {data?.marketClosed && (
                <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-200">
                  Markets Closed · Last Session Snapshot
                </span>
              )}
              {data?.cachedSnapshot && (
                <span className="rounded-full border border-indigo-400/35 bg-indigo-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-indigo-200">
                  Saved Snapshot
                </span>
              )}
            </div>

            <h2 className="text-lg font-extrabold tracking-tight text-white sm:text-xl">
              Live {rule1TfLabel} + {rule2TfLabel} Supertrend Support / Resistance Pullback Scanner
            </h2>
            <p className="max-w-3xl text-xs text-slate-300">
              Automatically scans <strong className="text-white">{summary.universeCount ?? activeTabMeta.defaultUniverseCount} {universeShortLabel} stocks</strong> across 3 sequential rules:
              <span className="text-cyan-200"> Rule 1 ({rule1TfLabel} Supertrend BUY/SELL)</span> →
              <span className="text-indigo-200"> Rule 2 ({rule2TfLabel} Supertrend Match)</span> →
              <span className="text-emerald-200"> Rule 3 ({rule2TfLabel} Support / Resistance Touch ±{formattedTolPct}%)</span>.
            </p>

            {/* Triple Scanner Preset Switcher (Scanner 1: 1H->15m, Scanner 2: 4H->1H, Scanner 3: 1D->4H F&O) */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div className="inline-flex flex-wrap rounded-xl border border-white/15 bg-slate-950/75 p-1">
                {SCANNER_TABS.map((tab) => {
                  const isActive = activePreset === tab.id;
                  const tabPayload = dataByPreset[tab.id];
                  const tabFinalCount = tabPayload?.summary?.finalCount;
                  const tabTodayCount = Array.isArray(tabPayload?.finalMatches)
                    ? tabPayload.finalMatches.filter((x) =>
                        isItemTouchedToday(x, tabPayload?.dateKey, currentIstDateKey)
                      ).length
                    : 0;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => handleSelectPreset(tab.id)}
                      title={tab.subtitle}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                        isActive
                          ? tab.id === '1d_4h'
                            ? 'bg-gradient-to-r from-fuchsia-500/35 to-purple-500/35 text-fuchsia-100 ring-1 ring-fuchsia-400/50'
                            : tab.id === '4h_1h'
                              ? 'bg-gradient-to-r from-amber-500/35 to-orange-500/35 text-amber-100 ring-1 ring-amber-400/50'
                              : 'bg-gradient-to-r from-cyan-500/35 to-indigo-500/35 text-cyan-100 ring-1 ring-cyan-400/50'
                          : 'text-slate-400 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {Number.isFinite(Number(tabFinalCount)) && (
                        <span className="rounded-md bg-black/40 px-1.5 py-0.5 text-[10px] text-white tabular-nums">
                          {tabFinalCount}
                        </span>
                      )}
                      {tabTodayCount > 0 && (
                        <span
                          title={`${tabTodayCount} stocks touched S/R today in ${tab.label}`}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-400/55 bg-emerald-500/25 px-1.5 py-0.5 text-[10px] font-black text-emerald-100 tabular-nums"
                        >
                          <GhostTraderTouchLogo size="xs" />
                          <span>{tabTodayCount}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <span className="text-[11px] font-semibold text-slate-400">
                {activeTabMeta.subtitle}
              </span>
            </div>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRulesGuide((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                showRulesGuide
                  ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                  : 'border-white/15 bg-white/5 text-slate-200 hover:border-cyan-400/40'
              }`}
            >
              <Info className="h-3.5 w-3.5 text-cyan-300" />
              Rules
            </button>

            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                showSettings
                  ? 'border-amber-400/50 bg-amber-500/20 text-amber-100'
                  : 'border-white/15 bg-white/5 text-slate-200 hover:border-amber-400/40'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-amber-300" />
              ST ({activeParams.period}, {activeParams.multiplier}) · ±{formattedTolPct}%
            </button>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                autoRefresh
                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25'
                  : 'border-white/15 bg-white/5 text-slate-200 hover:border-emerald-400/40'
              }`}
            >
              {autoRefresh ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {autoRefresh ? 'Pause Live' : 'Resume Live'}
            </button>

            <button
              type="button"
              onClick={() => runScan({ force: true, params: appliedParams })}
              disabled={refreshing || loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-gradient-to-r from-cyan-500/25 to-blue-500/25 px-3.5 py-1.5 text-xs font-extrabold text-white transition hover:border-cyan-300 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing || loading ? 'animate-spin' : ''}`} />
              {refreshing || loading ? 'Scanning...' : 'Scan Now'}
            </button>
          </div>
        </div>

        {/* Meta Telemetry Strip */}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/10 pt-2.5 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5 text-cyan-300" />
            Last Scan: <strong className="text-slate-200">{data?.scannedAtIst || 'Running initial scan...'}</strong>
          </span>
          {Number.isFinite(Number(data?.scanDurationMs)) && (
            <span>
              Speed: <strong className="text-slate-200">{data.scanDurationMs} ms</strong>
            </span>
          )}
          <span>
            Evaluated: <strong className="text-slate-200">{summary.evaluated1hCount ?? 0}</strong> /{' '}
            {summary.universeCount ?? activeTabMeta.defaultUniverseCount} stocks
          </span>
          {data?.cached && (
            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
              Cached
            </span>
          )}
        </div>

        {/* Collapsible 3-Rule Breakdown Guide */}
        {showRulesGuide && (
          <div className="mt-3 grid gap-2.5 rounded-xl border border-cyan-400/20 bg-slate-950/60 p-3 sm:grid-cols-3">
            <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5">
              <div className="text-[11px] font-extrabold text-cyan-300 uppercase">Rule 1 · {rule1TfLabel} Supertrend</div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                Scans all {universeShortLabel} equities on <strong>{rule1TfLabel} candles</strong> using Supertrend ({activeParams.period},{' '}
                {activeParams.multiplier}) to identify active <strong>BUY</strong> or <strong>SELL</strong> trends.
              </p>
            </div>
            <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5">
              <div className="text-[11px] font-extrabold text-indigo-300 uppercase">Rule 2 · {rule2TfLabel} Alignment</div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                Re-scans Rule 1 setups on <strong>{rule2TfLabel} candles</strong> with Supertrend ({activeParams.period},{' '}
                {activeParams.multiplier}). Keeps only setups with the <strong>same BUY/SELL signal</strong> on both {rule1TfLabel} &amp; {rule2TfLabel}.
              </p>
            </div>
            <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5">
              <div className="text-[11px] font-extrabold text-emerald-300 uppercase">
                Rule 3 · {rule2TfLabel} Support / Resistance Touch
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                Checks if price pulled back to touch (within <strong>±{formattedTolPct}%</strong>) the active {rule2TfLabel} Supertrend{' '}
                <strong>Support</strong> (for BUY) or <strong>Resistance</strong> (for SELL) after the trend flip without reversing. Rule 3 matches also receive 0.5% SL, 1.0% Target, POP %, and 1H SMC.
              </p>
            </div>
          </div>
        )}

        {/* Collapsible Supertrend Parameter Form */}
        {showSettings && (
          <form
            onSubmit={handleApplyParams}
            className="mt-3 flex flex-wrap items-end gap-3 rounded-xl border border-amber-400/25 bg-slate-950/70 p-3"
          >
            <div>
              <label className="block text-[10px] font-bold tracking-wide text-slate-400 uppercase">
                ATR Period
              </label>
              <input
                type="number"
                min="2"
                max="50"
                step="1"
                value={periodInput}
                onChange={(e) => setPeriodInput(e.target.value)}
                className="mt-1 w-24 rounded-lg border border-white/15 bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-white focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold tracking-wide text-slate-400 uppercase">
                Multiplier
              </label>
              <input
                type="number"
                min="0.5"
                max="10"
                step="0.5"
                value={multiplierInput}
                onChange={(e) => setMultiplierInput(e.target.value)}
                className="mt-1 w-24 rounded-lg border border-white/15 bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-white focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold tracking-wide text-slate-400 uppercase">
                Touch Buffer %
              </label>
              <input
                type="number"
                min="0"
                max="3"
                step="0.05"
                value={toleranceInput}
                onChange={(e) => setToleranceInput(e.target.value)}
                className="mt-1 w-28 rounded-lg border border-white/15 bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-white focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={refreshing || loading}
              className="rounded-lg border border-cyan-400/50 bg-cyan-500/20 px-3.5 py-1.5 text-xs font-extrabold text-cyan-100 transition hover:bg-cyan-500/30 disabled:opacity-60"
            >
              Apply &amp; Rescan
            </button>
            <button
              type="button"
              onClick={handleResetParams}
              disabled={refreshing || loading}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-white/30"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Default (10, 3, 0.10%)
            </button>
          </form>
        )}
      </div>

      {/* Error Alert */}
      {siteKilled && (
        <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber-100">
          Showing last scanned results (read-only). Live auto-scanning is paused by Master Kill Switch ({killSwitch?.reasonLabel || 'Market Closed'}).
        </div>
      )}
      {errorMsg && !siteKilled && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => runScan({ force: true, params: appliedParams })}
            className="rounded-lg border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-500/30"
          >
            Retry
          </button>
        </div>
      )}

      {/* Scanner 2 & Scanner 3 Auto-Saved Daily Dated Excel Export Strip */}
      {activeTabMeta.hasExcel && (
        <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-400/30 bg-emerald-500/[0.06] px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-400/40 bg-emerald-500/20 text-emerald-200">
              <FileSpreadsheet className="h-4 w-4" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2 font-extrabold text-white">
                <span>{activeTabMeta.excelTitle}</span>
                <span className="rounded-full border border-emerald-400/45 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-black text-emerald-200">
                  {data?.dailyExcelExport?.scripsCount ?? summary.finalCount ?? 0} scrips saved ·{' '}
                  {data?.dailyExcelExport?.fileName ||
                    `${activeTabMeta.excelPrefix}-${data?.dateKey || 'daily'}.xlsx`}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-300">
                Automatically collects end-to-end Rule 3 telemetry ({rule1TfLabel} &amp; {rule2TfLabel} Supertrend, touches, 0.5% SL / 1.0% Target, Hit Monitor, POP % &amp; 1H SMC) daily with date stamps.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {dailyExcelDates.length > 0 && (
              <select
                aria-label="Select Dated Excel Export"
                value={selectedExcelDate || dailyExcelDates[0]?.dateKey || ''}
                onChange={(e) =>
                  setSelectedExcelDateByPreset((prev) => ({
                    ...prev,
                    [activePreset]: e.target.value,
                  }))
                }
                className="rounded-xl border border-white/15 bg-slate-950/80 px-2.5 py-1.5 text-xs font-bold text-slate-100 outline-none focus:border-emerald-400"
              >
                {dailyExcelDates.map((d) => (
                  <option key={d.dateKey} value={d.dateKey}>
                    {d.dateKey} ({d.scripsCount ?? 0} scrips)
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={handleDownloadDailyExcel}
              disabled={downloadingExcel || downloadingMaster}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/55 bg-emerald-500/25 px-3 py-1.5 text-xs font-extrabold text-emerald-100 transition hover:bg-emerald-500/35 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingExcel ? 'Exporting Daily...' : 'Download Daily (.xlsx)'}
            </button>
            <button
              type="button"
              onClick={handleDownloadMasterExcel}
              disabled={downloadingMaster || downloadingExcel}
              title="Downloads one combined Master Excel (.xlsx) with All Dates Combined sheet + Daily Overview + per-date tabs"
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/55 bg-cyan-500/25 px-3 py-1.5 text-xs font-extrabold text-cyan-100 transition hover:bg-cyan-500/35 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {downloadingMaster
                ? 'Building Master...'
                : `Download Combined Master (${Math.max(1, dailyExcelDates.length || data?.dailyExcelExport?.masterDatesCount || 1)}d)`}
            </button>
          </div>
        </div>
      )}

      {/* 3-Rule Funnel Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="glass-panel rounded-2xl border border-white/10 p-3.5">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-400 uppercase">
            <span>Universe</span>
            <Layers className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-1.5 text-2xl font-black text-white">
            {summary.universeCount ?? summary.niftyCount ?? activeTabMeta.defaultUniverseCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {universeShortLabel} Equities · {summary.evaluated1hCount ?? 0} fetched
          </div>
        </div>

        <button
          type="button"
          onClick={() => handleSelectStage('rule1')}
          className={`glass-panel rounded-2xl border p-3.5 text-left transition ${
            stageView === 'rule1'
              ? 'border-cyan-400/70 bg-cyan-500/15 shadow-[0_0_20px_-4px_rgba(34,211,238,0.45)]'
              : 'border-white/10 hover:border-cyan-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-cyan-300 uppercase">
            <span>Rule 1 · {rule1TfLabel} Signal</span>
            <Activity className="h-4 w-4 text-cyan-300" />
          </div>
          <div className="mt-1.5 text-2xl font-black text-white">
            {summary.rule1Count ?? 0}
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px]">
            <span className="font-bold text-emerald-300">{summary.rule1BuyCount ?? 0} BUY</span>
            <span className="text-slate-500">·</span>
            <span className="font-bold text-rose-300">{summary.rule1SellCount ?? 0} SELL</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => handleSelectStage('rule2')}
          className={`glass-panel rounded-2xl border p-3.5 text-left transition ${
            stageView === 'rule2'
              ? 'border-indigo-400/70 bg-indigo-500/15 shadow-[0_0_20px_-4px_rgba(129,140,248,0.45)]'
              : 'border-white/10 hover:border-indigo-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-indigo-300 uppercase">
            <span>Rule 2 · {rule1TfLabel} + {rule2TfLabel} Match</span>
            <CheckCircle2 className="h-4 w-4 text-indigo-300" />
          </div>
          <div className="mt-1.5 text-2xl font-black text-white">
            {summary.rule2Count ?? 0}
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px]">
            <span className="font-bold text-emerald-300">{summary.rule2BuyCount ?? 0} BUY</span>
            <span className="text-slate-500">·</span>
            <span className="font-bold text-rose-300">{summary.rule2SellCount ?? 0} SELL</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => handleSelectStage('final')}
          className={`glass-panel rounded-2xl border p-3.5 text-left transition ${
            stageView === 'final'
              ? 'border-emerald-400/75 bg-emerald-500/15 shadow-[0_0_22px_-4px_rgba(16,185,129,0.5)]'
              : 'border-emerald-400/25 hover:border-emerald-400/50'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-emerald-300 uppercase">
            <span>Rule 3 · Final Matches</span>
            <Target className="h-4 w-4 text-emerald-300" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-black text-white">{summary.finalCount ?? 0}</span>
            {finalCounts.touchedToday > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/55 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-black text-emerald-100">
                <GhostTraderTouchLogo size="xs" />
                {finalCounts.touchedToday} today
              </span>
            )}
            <span className="text-[11px] font-bold text-cyan-200">
              ({summary.touchingNowCount ?? 0} touching now)
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px]">
            <span className="font-bold text-emerald-300">{summary.finalBuyCount ?? 0} BUY</span>
            <span className="text-slate-500">·</span>
            <span className="font-bold text-rose-300">{summary.finalSellCount ?? 0} SELL</span>
          </div>
        </button>
      </div>

      {/* Filter & Touch-Mode Toolbar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Rule 3 Mode Toggle: Touched Since Flip vs Today Touching (Logo) vs Touching Now */}
          <div className="inline-flex flex-wrap rounded-xl border border-white/15 bg-slate-950/70 p-0.5">
            <button
              type="button"
              onClick={() => {
                setStageView('final');
                setTouchMode('since_flip');
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                stageView === 'final' && touchMode === 'since_flip'
                  ? 'bg-emerald-500/25 text-emerald-100 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Touched Since Flip ({finalCounts.sinceFlip})
            </button>
            <button
              type="button"
              onClick={() => {
                setStageView('final');
                setTouchMode('today');
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                stageView === 'final' && touchMode === 'today'
                  ? 'border border-emerald-400/50 bg-emerald-500/30 text-emerald-50 shadow-[0_0_14px_rgba(16,185,129,0.35)]'
                  : 'text-emerald-200/85 hover:bg-emerald-500/15 hover:text-white'
              }`}
            >
              <GhostTraderTouchLogo size="sm" pulse={finalCounts.touchedToday > 0} />
              <span>Today Touching ({finalCounts.touchedToday})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStageView('final');
                setTouchMode('touching_now');
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                stageView === 'final' && touchMode === 'touching_now'
                  ? 'bg-cyan-500/30 text-cyan-100 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Touching Now ({finalCounts.touchingNow})
            </button>
          </div>

          {/* Signal Filter */}
          <div className="inline-flex rounded-xl border border-white/15 bg-slate-950/70 p-0.5">
            {['ALL', 'BUY', 'SELL'].map((sig) => (
              <button
                key={sig}
                type="button"
                onClick={() => setSignalFilter(sig)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-extrabold transition ${
                  signalFilter === sig
                    ? sig === 'BUY'
                      ? 'bg-emerald-500/25 text-emerald-200'
                      : sig === 'SELL'
                      ? 'bg-rose-500/25 text-rose-200'
                      : 'bg-blue-500/25 text-blue-100'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {sig}
              </button>
            ))}
          </div>
        </div>

        {/* Search, Sort & Active Stage Indicator */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Sort scanner results"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="rounded-xl border border-white/15 bg-slate-950/70 px-2.5 py-1.5 text-xs font-semibold text-slate-200 focus:border-cyan-400 focus:outline-none"
          >
            <option value="today_first">Sort: Today Touch Logo First</option>
            <option value="live_touch">Sort: Closest / Live</option>
            <option value="most_prior">Sort: Most Touched Before</option>
            <option value="fresh_touch">Sort: Fresh 1st Touch</option>
          </select>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter symbol or sector..."
              className="w-44 rounded-xl border border-white/15 bg-slate-950/70 py-1.5 pr-3 pl-8 text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none sm:w-52"
            />
          </div>
          <span className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-300">
            Showing <strong className="text-white">{filteredItems.length}</strong> in{' '}
            <strong className="text-cyan-200">
              {stageView === 'final'
                ? touchMode === 'today'
                  ? 'Final (Today Touching)'
                  : touchMode === 'touching_now'
                  ? 'Final (Touching Now)'
                  : 'Final (Touched Since Flip)'
                : stageView === 'rule2'
                ? `Rule 2 (${rule1TfLabel} + ${rule2TfLabel})`
                : `Rule 1 (${rule1TfLabel} Only)`}
            </strong>
          </span>
        </div>
      </div>

      {/* Today Touching Quick Spotlight Strip (with Ghost Trader Logo) */}
      <div
        className={`glass-panel rounded-2xl border px-3.5 py-3 text-xs transition ${
          finalCounts.touchedToday > 0
            ? 'border-emerald-400/55 bg-gradient-to-r from-emerald-500/[0.12] via-cyan-500/[0.08] to-slate-950/70 shadow-[0_0_24px_-6px_rgba(16,185,129,0.45)]'
            : 'border-white/10 bg-slate-950/45'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <GhostTraderTouchLogo size="md" pulse={finalCounts.touchedToday > 0} />
            <div>
              <div className="flex flex-wrap items-center gap-2 font-extrabold text-white">
                <span>
                  Today&apos;s Touching Stocks · {activeTabMeta.label} ({finalCounts.touchedToday})
                </span>
                <span className="rounded-full border border-emerald-400/45 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-black text-emerald-100">
                  {currentIstDateKey} IST
                </span>
              </div>
              <p className="text-[11px] text-slate-300">
                {finalCounts.touchedToday > 0
                  ? 'Every stock that touched Rule 3 Support/Resistance today is tagged with the Ghost Trader logo and pinned first.'
                  : 'Waiting for today’s first Rule 3 S/R touches — arriving stocks will automatically display the Ghost Trader logo and jump to the top.'}
              </p>
            </div>
          </div>

          {finalCounts.touchedToday > 0 && (
            <button
              type="button"
              onClick={() => {
                setStageView('final');
                setTouchMode((m) => (m === 'today' ? 'since_flip' : 'today'));
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-3 py-1.5 text-[11px] font-extrabold text-emerald-100 hover:bg-emerald-500/30"
            >
              <GhostTraderTouchLogo size="xs" />
              {touchMode === 'today' ? 'Show All Flip Matches' : `Focus Only Today (${finalCounts.touchedToday})`}
            </button>
          )}
        </div>

        {finalCounts.todayMatches.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {finalCounts.todayMatches.map((m) => {
              const isBuy = m.signal === 'BUY';
              return (
                <button
                  key={`today-chip-${m.exchange || 'NSE'}-${m.symbol}`}
                  type="button"
                  onClick={() => jumpToTodayStock(m)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-extrabold transition hover:scale-[1.02] ${
                    isBuy
                      ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
                      : 'border-rose-400/55 bg-rose-500/20 text-rose-100 hover:bg-rose-500/30'
                  }`}
                >
                  <GhostTraderTouchLogo size="sm" pulse={Boolean(m.touchingNow)} />
                  <span>{m.symbol}</span>
                  {m.exchange === 'MCX' && (
                    <span className="rounded bg-amber-500/25 px-1 text-[9px] text-amber-200">MCX</span>
                  )}
                  <span className="text-[10px] opacity-90">{m.signal}</span>
                  <span className="text-[10px] text-cyan-200">
                    {(m.touchedTodayTimeIst || m.lastTouch?.timeIst || 'Today').replace(/^.*,\s*/, '').replace(' IST', '')}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Entering Notification Batch Panel */}
      <div className="glass-panel rounded-2xl border border-amber-400/25 p-3.5 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-200">
              <BellRing className="h-3.5 w-3.5 text-amber-300" />
              Live Entering Notification Batch ({notificationBatch.length})
            </span>
            {freshEntryIds.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/50 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-extrabold text-emerald-200">
                <span className="h-1.5 w-1.5 animate-ping rounded-full bg-emerald-300" />
                +{freshEntryIds.length} New Live
              </span>
            )}
            {latestBatchSummary && (
              <span className="text-[11px] text-slate-400">
                Latest Batch #{latestBatchSummary.batchNumber} · {latestBatchSummary.enteredAtIst} (
                <strong className="text-slate-200">{latestBatchSummary.count}</strong> entered)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSoundEnabled((v) => !v)}
              title="Toggle subtle alert sound when a new stock enters live"
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                soundEnabled
                  ? 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
                  : 'border-white/15 bg-white/5 text-slate-400'
              }`}
            >
              {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              {soundEnabled ? 'Sound ON' : 'Muted'}
            </button>

            {typeof onOpenNotifications === 'function' && (
              <button
                type="button"
                onClick={onOpenNotifications}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:border-cyan-400/40"
              >
                <Bell className="h-3.5 w-3.5 text-amber-300" />
                Notifications Hub
                <ArrowUpRight className="h-3 w-3" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowBatchFeed((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white"
            >
              {showBatchFeed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              {showBatchFeed ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        {showBatchFeed && (
          <div className="mt-2.5">
            {notificationBatch.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 bg-slate-950/50 px-3 py-2.5 text-xs text-slate-400">
                Waiting for live entries today — {universeShortLabel} stocks satisfying all 3 rules will batch here automatically as they enter.
              </div>
            ) : (
              <div className="grid max-h-56 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                {notificationBatch.slice(0, 24).map((entry) => {
                  const isBuy = entry.signal === 'BUY';
                  const isMcx = entry.exchange === 'MCX';
                  const isFresh = freshSet.has(entry.id);
                  const isTargetHit = entry.eventType === 'TARGET_HIT';
                  const isSlHit = entry.eventType === 'SL_HIT';
                  return (
                    <div
                      key={entry.id}
                      className={`rounded-xl border p-2.5 text-xs transition ${
                        isTargetHit
                          ? 'border-emerald-400/55 bg-emerald-500/15'
                          : isSlHit
                          ? 'border-rose-400/55 bg-rose-500/15'
                          : isFresh
                          ? 'border-cyan-400/60 bg-cyan-500/15 ring-1 ring-cyan-400/35'
                          : 'border-white/10 bg-slate-950/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[9px] font-bold text-slate-300">
                            B#{entry.batchNumber || 1}
                          </span>
                          {(entry.touchedToday || todayTouchedSymbolSet.has(`${entry.exchange || 'NSE'}:${entry.symbol}`)) && (
                            <GhostTraderTouchLogo size="sm" pulse />
                          )}
                          <span className="font-extrabold text-white">{entry.symbol}</span>
                          {isMcx && (
                            <span className="rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-extrabold text-amber-200">
                              MCX
                            </span>
                          )}
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[9px] font-extrabold ${
                              isBuy
                                ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                                : 'border-rose-400/40 bg-rose-500/20 text-rose-200'
                            }`}
                          >
                            {entry.signal}
                          </span>
                          {isTargetHit && (
                            <span className="rounded border border-emerald-300/60 bg-emerald-400/25 px-1.5 py-0.5 text-[9px] font-black text-emerald-100">
                              TARGET HIT (+{formatNumber(entry.pnlPct ?? 1, 2)}%)
                            </span>
                          )}
                          {isSlHit && (
                            <span className="rounded border border-rose-300/60 bg-rose-500/25 px-1.5 py-0.5 text-[9px] font-black text-rose-100">
                              SL HIT ({formatNumber(entry.pnlPct ?? -0.5, 2)}%)
                            </span>
                          )}
                          {isFresh && (
                            <span className="rounded bg-cyan-400 px-1 py-0.5 text-[8px] font-black text-slate-950 uppercase">
                              NEW
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400">{entry.enteredAtIst}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-300">
                        <span>
                          {isTargetHit || isSlHit
                            ? `Entry ${formatINR(entry.entryPrice)} → Exit ${formatINR(entry.exitPrice)}`
                            : `LTP ${formatINR(entry.ltp)} · SL ${formatINR(entry.stopLoss)} · Tgt ${formatINR(entry.target)}`}
                        </span>
                        <span className="font-semibold text-indigo-200">
                          {entry.popPct != null ? `POP ${entry.popPct}%` : `${entry.priorTouchCount ?? 0} before`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* SL (0.5%) & Target (1.0%) Live Hit Monitor Strip */}
      {monitoredTrades.length > 0 && (
        <div className="glass-panel rounded-2xl border border-emerald-400/20 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-200">
                <Target className="h-3.5 w-3.5 text-emerald-300" />
                Rule 3 SL (0.5%) &amp; Target (1.0%) Monitor
              </span>
              <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-slate-200">
                Active: {tradeSummary.activeCount ?? 0}
              </span>
              <span className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                Target Hits: {tradeSummary.targetHitCount ?? 0}
              </span>
              <span className="rounded-full border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                SL Hits: {tradeSummary.slHitCount ?? 0}
              </span>
              {tradeSummary.winRatePct != null && (
                <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                  Realized Win Rate: {tradeSummary.winRatePct}%
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowTradeMonitors((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white"
            >
              {showTradeMonitors ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              {showTradeMonitors ? 'Hide' : 'Show'}
            </button>
          </div>

          {showTradeMonitors && (
            <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {monitoredTrades.slice(0, 12).map((mon) => {
                const isTarget = mon.status === 'TARGET_HIT';
                const isSl = mon.status === 'SL_HIT';
                return (
                  <div
                    key={mon.tradeKey}
                    className={`rounded-xl border px-3 py-2 text-[11px] ${
                      isTarget
                        ? 'border-emerald-400/45 bg-emerald-500/10'
                        : isSl
                        ? 'border-rose-400/45 bg-rose-500/10'
                        : 'border-white/10 bg-slate-950/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-extrabold text-white">
                        {todayTouchedSymbolSet.has(`${mon.exchange || 'NSE'}:${mon.symbol}`) && (
                          <GhostTraderTouchLogo size="sm" />
                        )}
                        <span>
                          {mon.symbol}
                          {mon.exchange === 'MCX' ? ' (MCX)' : ''} · {mon.signal}
                        </span>
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-black ${
                          isTarget
                            ? 'bg-emerald-400/25 text-emerald-100'
                            : isSl
                            ? 'bg-rose-500/25 text-rose-100'
                            : 'bg-cyan-500/20 text-cyan-100'
                        }`}
                      >
                        {isTarget
                          ? `TARGET HIT (+${formatNumber(mon.pnlPct, 2)}%)`
                          : isSl
                          ? `SL HIT (${formatNumber(mon.pnlPct, 2)}%)`
                          : `ACTIVE (${mon.pnlPct >= 0 ? '+' : ''}${formatNumber(mon.pnlPct, 2)}%)`}
                      </span>
                    </div>
                    <div className="mt-1 text-[10px] text-slate-300">
                      Entry {formatINR(mon.entryPrice)} · SL {formatINR(mon.stopLoss)} · Target {formatINR(mon.target)}
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-400">
                      {isTarget || isSl
                        ? `Hit @ ${formatINR(mon.exitPrice)} · ${mon.exitTimeIst}`
                        : `LTP ${formatINR(mon.currentLtp)} · Entered ${mon.enteredAtIst}`}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !data && (
        <div className="grid gap-3 md:grid-cols-2">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="glass-panel h-44 animate-pulse rounded-2xl border border-white/10 p-4"
            >
              <div className="h-4 w-32 rounded bg-white/10" />
              <div className="mt-3 h-3 w-48 rounded bg-white/10" />
              <div className="mt-6 grid grid-cols-2 gap-3">
                <div className="h-14 rounded-xl bg-white/5" />
                <div className="h-14 rounded-xl bg-white/5" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Results Grid */}
      {!loading && filteredItems.length === 0 && (
        <div className="glass-panel rounded-2xl border border-white/10 p-8 text-center">
          <Target className="mx-auto h-9 w-9 text-cyan-300/70" />
          <h3 className="mt-2.5 text-sm font-extrabold text-white">
            {stageView === 'final'
              ? touchMode === 'today'
                ? `No ${universeShortLabel} stock has touched ${rule2TfLabel} Supertrend S/R today (${currentIstDateKey}) yet`
                : touchMode === 'touching_now'
                ? `No ${universeShortLabel} stock is actively touching ${rule2TfLabel} Supertrend Support/Resistance right now`
                : `No ${universeShortLabel} stock passed all 3 (${rule1TfLabel} → ${rule2TfLabel}) Supertrend touch rules yet`
              : `No stocks matched this ${stageView.toUpperCase()} filter`}
          </h3>
          <p className="mx-auto mt-1.5 max-w-xl text-xs text-slate-400">
            {stageView === 'final' && touchMode === 'today' && finalCounts.sinceFlip > 0
              ? `${finalCounts.sinceFlip} instruments touched in prior sessions since their flip. Arriving today-touch stocks will display the Ghost Trader logo automatically, or switch back to "Touched Since Flip".`
              : stageView === 'final' && touchMode === 'touching_now' && finalCounts.sinceFlip > 0
              ? `${finalCounts.sinceFlip} instruments already touched ${rule2TfLabel} Supertrend S/R earlier in this trend. Switch to "Touched Since Flip" above to review them.`
              : (summary.rule2Count ?? 0) > 0 && stageView === 'final'
              ? `${summary.rule2Count} instruments satisfy Rule 1 (${rule1TfLabel}) + Rule 2 (${rule2TfLabel} alignment) and are waiting for a ±${formattedTolPct}% pullback to ${rule2TfLabel} Supertrend. Click "Rule 2 · ${rule1TfLabel} + ${rule2TfLabel} Match" above to view them or adjust Tolerance %.`
              : `Live scanner automatically re-evaluates all ${activeTabMeta.universeLabel} on each cycle.`}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {stageView === 'final' && (touchMode === 'touching_now' || touchMode === 'today') && finalCounts.sinceFlip > 0 && (
              <button
                type="button"
                onClick={() => setTouchMode('since_flip')}
                className="rounded-xl border border-emerald-400/45 bg-emerald-500/20 px-3.5 py-1.5 text-xs font-bold text-emerald-100 hover:bg-emerald-500/30"
              >
                Show Touched Since Flip ({finalCounts.sinceFlip})
              </button>
            )}
            {stageView === 'final' && (summary.rule2Count ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => setStageView('rule2')}
                className="rounded-xl border border-indigo-400/45 bg-indigo-500/20 px-3.5 py-1.5 text-xs font-bold text-indigo-100 hover:bg-indigo-500/30"
              >
                Inspect Rule 2 Candidates ({summary.rule2Count})
              </button>
            )}
          </div>
        </div>
      )}

      {filteredItems.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {filteredItems.map((item) => {
            const isBuy = item.signal === 'BUY';
            const dayChangeNum = Number(item.dayChangePct);
            const changePositive = Number.isFinite(dayChangeNum) && dayChangeNum >= 0;
            const touchedToday = isItemTouchedToday(item, data?.dateKey, currentIstDateKey);
            const isHighlighted = highlightedSymbol && highlightedSymbol === item.symbol;

            return (
              <article
                key={`${stageView}-${item.symbol}`}
                id={`scanner-card-${activePreset}-${item.symbol}`}
                className={`glass-panel rounded-2xl border p-4 transition ${
                  isHighlighted
                    ? 'border-amber-300 bg-emerald-500/[0.14] ring-2 ring-amber-300/75 shadow-[0_0_32px_rgba(251,191,36,0.5)]'
                    : touchedToday
                    ? 'border-emerald-400/75 bg-gradient-to-br from-emerald-500/[0.10] via-slate-950/75 to-cyan-500/[0.08] ring-1 ring-cyan-400/40 shadow-[0_0_26px_-6px_rgba(16,185,129,0.45)] hover:border-emerald-300'
                    : isBuy
                    ? 'border-emerald-400/30 hover:border-emerald-400/60'
                    : 'border-rose-400/30 hover:border-rose-400/60'
                }`}
              >
                {/* Card Top Header */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      {touchedToday && (
                        <GhostTraderTouchLogo
                          size="md"
                          pulse={Boolean(item.touchingNow)}
                          title={`Touched Today (${item.touchedTodayTimeIst || currentIstDateKey})`}
                        />
                      )}
                      <h3 className="text-base font-black tracking-tight text-white">
                        {item.symbol}
                      </h3>
                      {touchedToday && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/65 bg-emerald-500/25 px-2 py-0.5 text-[10px] font-black text-emerald-100 shadow-[0_0_12px_rgba(16,185,129,0.35)]">
                          <GhostTraderTouchLogo size="xs" />
                          TODAY TOUCH
                          {(item.touchCountToday ?? 0) > 1 ? ` (${item.touchCountToday}x)` : ''}
                        </span>
                      )}
                      {item.exchange === 'MCX' && (
                        <span className="rounded-full border border-amber-400/45 bg-amber-500/20 px-2 py-0.5 text-[10px] font-extrabold text-amber-200">
                          MCX
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-extrabold ${
                          isBuy
                            ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                            : 'border-rose-400/45 bg-rose-500/20 text-rose-200'
                        }`}
                      >
                        {isBuy ? (
                          <TrendingUp className="h-3 w-3" />
                        ) : (
                          <TrendingDown className="h-3 w-3" />
                        )}
                        {item.signal} · {isBuy ? 'Support' : 'Resistance'}
                      </span>

                      {item.touchingNow && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/50 bg-cyan-500/20 px-2 py-0.5 text-[10px] font-extrabold text-cyan-100">
                          <span className="h-1.5 w-1.5 animate-ping rounded-full bg-cyan-300" />
                          Touching Now
                        </span>
                      )}

                      {item.rule3Passed && item.isFirstTouchAfterSignal && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-fuchsia-400/55 bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-black text-fuchsia-100">
                          <BellRing className="h-3 w-3 text-fuchsia-300" />
                          1st Touch · Radar
                        </span>
                      )}

                      {item.rule3Passed && (
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                            (item.priorTouchCount ?? 0) > 0
                              ? 'border-indigo-400/45 bg-indigo-500/20 text-indigo-100'
                              : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                          }`}
                        >
                          {(item.priorTouchCount ?? 0) > 0
                            ? `${item.priorTouchCount} Touched Before · ${item.touchCount || item.priorTouchCount}x Total`
                            : 'Fresh 1st Touch (0 before)'}
                        </span>
                      )}

                      {item.exactTouch && (
                        <span className="rounded-full border border-amber-400/45 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                          Exact Touch
                        </span>
                      )}

                      {item.rule3Passed && item.tradePlan && (
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-black ${
                            item.tradePlan.status === 'TARGET_HIT'
                              ? 'border-emerald-300/70 bg-emerald-500/25 text-emerald-100'
                              : item.tradePlan.status === 'SL_HIT'
                              ? 'border-rose-300/70 bg-rose-500/25 text-rose-100'
                              : 'border-blue-400/45 bg-blue-500/20 text-cyan-100'
                          }`}
                        >
                          {item.tradePlan.status === 'TARGET_HIT'
                            ? `TARGET HIT (+${formatNumber(item.tradePlan.pnlPct, 2)}%)`
                            : item.tradePlan.status === 'SL_HIT'
                            ? `SL HIT (${formatNumber(item.tradePlan.pnlPct, 2)}%)`
                            : `ACTIVE (${item.tradePlan.pnlPct >= 0 ? '+' : ''}${formatNumber(item.tradePlan.pnlPct, 2)}%)`}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span>{item.sector || 'NIFTY 50'}</span>
                      <span>·</span>
                      <span>LTP {formatINR(item.ltp)}</span>
                      {Number.isFinite(dayChangeNum) && (
                        <span
                          className={`font-bold ${
                            changePositive ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          ({formatPct(dayChangeNum)})
                        </span>
                      )}
                    </div>
                  </div>

                  {typeof onSelectSymbol === 'function' && item.exchange !== 'MCX' && (
                    <button
                      type="button"
                      onClick={() => onSelectSymbol(item.symbol)}
                      className="inline-flex items-center gap-1 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-bold text-cyan-100 transition hover:border-cyan-300 hover:bg-cyan-500/25"
                    >
                      <CandlestickChart className="h-3.5 w-3.5" />
                      <span>Chart</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {/* Rule 1 & Rule 2 Boxes */}
                {(() => {
                  const r1Tf = item.rule1Timeframe || rule1TfLabel;
                  const r2Tf = item.rule2Timeframe || rule2TfLabel;
                  const r1Signal = item.signalRule1 || (r1Tf === '1D' ? item.signal1d : r1Tf === '4H' ? item.signal4h : item.signal1h);
                  const r1Level = item.supertrendRule1 ?? (r1Tf === '1D' ? item.supertrend1d : r1Tf === '4H' ? item.supertrend4h : item.supertrend1h);
                  const r1FlipIst = item.flipTimeRule1Ist || (r1Tf === '1D' ? item.flipTime1dIst : r1Tf === '4H' ? item.flipTime4hIst : item.flipTime1hIst);
                  const r1Bars = item.barsInTrendRule1 ?? (r1Tf === '1D' ? item.barsInTrend1d : r1Tf === '4H' ? item.barsInTrend4h : item.barsInTrend1h);
                  const r2Signal = item.signalRule2 || (r2Tf === '4H' ? item.signal4h : r2Tf === '1H' ? item.signal1h : item.signal15m);
                  const r2Level = item.supertrendRule2 ?? (r2Tf === '4H' ? item.supertrend4h : r2Tf === '1H' ? item.supertrend1h : item.supertrend15m);
                  const r2FlipIst = item.flipTimeRule2Ist || (r2Tf === '4H' ? item.flipTime4hIst : r2Tf === '1H' ? item.flipTime1hIst : item.flipTime15mIst);
                  const r2Bars = item.barsInTrendRule2 ?? (r2Tf === '4H' ? item.barsInTrend4h : r2Tf === '1H' ? item.barsInTrend1h : item.barsInTrend15m);
                  return (
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded-xl border border-white/10 bg-slate-950/55 p-2.5">
                        <div className="flex items-center justify-between text-[10px] font-bold text-cyan-300 uppercase">
                          <span>Rule 1 · {r1Tf} Supertrend</span>
                          <span className={r1Signal === 'BUY' ? 'text-emerald-300' : 'text-rose-300'}>
                            {r1Signal}
                          </span>
                        </div>
                        <div className="mt-1 text-xs font-extrabold text-white">
                          Level: {formatStLevel(r1Level, item)}
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-400">
                          Flip: {r1FlipIst || '—'} · {r1Bars ?? '—'} bars ago
                        </div>
                      </div>

                      <div className="rounded-xl border border-white/10 bg-slate-950/55 p-2.5">
                        <div className="flex items-center justify-between text-[10px] font-bold text-indigo-300 uppercase">
                          <span>Rule 2 · {item.supportOrResistanceLabel || `${r2Tf} S/R`}</span>
                          <span
                            className={
                              r2Signal === 'BUY'
                                ? 'text-emerald-300'
                                : r2Signal === 'SELL'
                                ? 'text-rose-300'
                                : 'text-slate-400'
                            }
                          >
                            {r2Signal || '—'}
                          </span>
                        </div>
                        <div className="mt-1 text-xs font-extrabold text-white">
                          {item.supportOrResistanceType?.includes('RESISTANCE') || item.signal === 'SELL'
                            ? 'Resistance'
                            : 'Support'}
                          : {formatStLevel(r2Level, item)}
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-400">
                          Flip: {r2FlipIst || '—'} · {r2Bars ?? '—'} bars ago
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Rule 3 Trade Levels (0.5% SL, 1.0% Target, POP %) & 1H SMC — Rule 3 Filtered Stocks Only */}
                {item.rule3Passed && item.tradePlan && (
                  <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-xl border border-white/10 bg-slate-950/60 p-2">
                      <div className="text-[9px] font-bold text-slate-400 uppercase">Entry</div>
                      <div className="mt-0.5 text-xs font-extrabold text-white">
                        {formatINR(item.tradePlan.entryPrice)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-rose-400/25 bg-rose-500/[0.06] p-2">
                      <div className="text-[9px] font-bold text-rose-300 uppercase">SL (0.5%)</div>
                      <div className="mt-0.5 text-xs font-extrabold text-rose-200">
                        {formatINR(item.tradePlan.stopLoss)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.06] p-2">
                      <div className="text-[9px] font-bold text-emerald-300 uppercase">Target (1.0%)</div>
                      <div className="mt-0.5 text-xs font-extrabold text-emerald-200">
                        {formatINR(item.tradePlan.target)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/[0.06] p-2">
                      <div className="text-[9px] font-bold text-cyan-300 uppercase">POP %</div>
                      <div className="mt-0.5 text-xs font-extrabold text-white">
                        {item.pop?.popPct != null ? `${item.pop.popPct}%` : '—'}
                      </div>
                      <div className="text-[9px] text-slate-400">
                        {item.pop?.sampleSize > 0
                          ? `${item.pop.wins}W/${item.pop.losses}L · ${item.pop.timeframe}`
                          : 'No hist samples'}
                      </div>
                    </div>
                  </div>
                )}

                {item.rule3Passed && item.smc?.available && (
                  <div>
                    <div className="mt-2 text-[9px] font-extrabold tracking-wider text-cyan-300/90 uppercase">
                      {item.smc?.timeframe || '1H'} Candles Smart Money Concepts (Rule 3 Match)
                    </div>
                    <SmcIndicatorStrip smc={item.smc} />
                  </div>
                )}

                {/* Rule 3 Touch Telemetry Footer */}
                <div className="mt-2.5 space-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {item.lastTouch ? (
                      <div className="text-slate-300">
                        <span className="font-bold text-emerald-300">
                          {touchedToday ? 'Touched Today:' : 'Last Touch:'}
                        </span>{' '}
                        {touchedToday && item.touchedTodayTimeIst
                          ? item.touchedTodayTimeIst
                          : item.lastTouch.timeIst || '—'}{' '}
                        @ {formatStLevel(item.lastTouch.touchPrice, item)} vs ST{' '}
                        {formatStLevel(item.lastTouch.supertrendAtTouch, item)}{' '}
                        <span className="text-slate-400">
                          ({formatNumber(item.lastTouch.distancePct, 2)}% gap)
                        </span>
                      </div>
                    ) : (
                      <div className="text-slate-400">
                        Rule 3 pending pullback to {item.rule2Timeframe || rule2TfLabel} Supertrend {isBuy ? 'Support' : 'Resistance'}
                      </div>
                    )}

                    {Number.isFinite(Number(item.liveDistancePct)) && (
                      <div
                        className={`font-bold ${
                          item.touchingNow ? 'text-cyan-300' : 'text-slate-300'
                        }`}
                      >
                        Live Gap: {formatNumber(item.liveDistancePct, 2)}%
                      </div>
                    )}
                  </div>

                  {item.rule2Passed && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-1 text-[10px] text-slate-400">
                      <span>
                        {isBuy ? 'Support' : 'Resistance'} touched before:{' '}
                        <strong className="text-slate-200">{item.priorTouchCount ?? 0}x</strong>
                        <span className="text-slate-500"> · </span>
                        Total in trend:{' '}
                        <strong className="text-slate-200">{item.touchCount ?? 0}x</strong>
                      </span>
                      {Array.isArray(item.priorTouches) && item.priorTouches.length > 0 && (
                        <span className="truncate text-slate-400">
                          Earlier: {item.priorTouches.map((t) => `${t.timeIst.replace(' IST', '')} (${formatStLevel(t.touchPrice, item)})`).join(' · ')}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Optional Failed Symbols Diagnostic */}
      {Array.isArray(data?.failedSymbols) && data.failedSymbols.length > 0 && (
        <div className="glass-panel rounded-xl border border-white/10 px-4 py-2.5 text-[11px] text-slate-400">
          <button
            type="button"
            onClick={() => setShowFailed((v) => !v)}
            className="font-semibold text-amber-300 hover:text-amber-200"
          >
            {showFailed ? 'Hide' : 'Show'} skipped symbols ({data.failedSymbols.length})
          </button>
          {showFailed && (
            <div className="mt-2 flex flex-wrap gap-2">
              {data.failedSymbols.map((f) => (
                <span
                  key={f.symbol}
                  className="rounded-lg border border-white/10 bg-slate-950/60 px-2 py-0.5 text-[10px] text-slate-300"
                >
                  {f.symbol}: {f.reason}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

