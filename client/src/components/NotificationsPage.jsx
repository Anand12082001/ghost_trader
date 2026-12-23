import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpDown,
  ArrowUpRight,
  Bell,
  BellRing,
  CheckCheck,
  Clock,
  Compass,
  Grid3x3,
  LineChart,
  Radio,
  RefreshCw,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import { formatINR, formatNumber, formatTimeOnly } from '../utils/formatters.js';

function toEpochMs(raw) {
  if (raw == null || raw === '') return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function formatReceivedIst(tsMs, fallback = '—') {
  if (!(tsMs > 0)) return fallback;
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(new Date(tsMs))} IST`;
}

export function buildAllNotifications({
  gannNifty500Data = null,
  gannIndexData = null,
  momentumSnapshot = null,
  scannerData = null,
  scanner4hData = null,
  scanner1dData = null,
  adminNotifications = [],
}) {
  const scannerItems = [];
  const gannItems = [];
  const otherItems = [];

  const combinedBatches = [
    ...(Array.isArray(scannerData?.notificationBatch)
      ? scannerData.notificationBatch.map((e) => ({
          ...e,
          _scannedAt: scannerData?.scannedAt,
          _tfPair: `${e.rule1Timeframe || '1H'}→${e.rule2Timeframe || '15m'}`,
        }))
      : []),
    ...(Array.isArray(scanner4hData?.notificationBatch)
      ? scanner4hData.notificationBatch.map((e) => ({
          ...e,
          _scannedAt: scanner4hData?.scannedAt,
          _tfPair: `${e.rule1Timeframe || '4H'}→${e.rule2Timeframe || '1H'}`,
        }))
      : []),
    ...(Array.isArray(scanner1dData?.notificationBatch)
      ? scanner1dData.notificationBatch.map((e) => ({
          ...e,
          _scannedAt: scanner1dData?.scannedAt,
          _tfPair: `${e.rule1Timeframe || '1D'}→${e.rule2Timeframe || '4H'}`,
        }))
      : []),
  ];

  for (const entry of combinedBatches) {
    const isBuy = entry.signal === 'BUY';
    const isMcx = entry.exchange === 'MCX';
    const isTargetHit = entry.eventType === 'TARGET_HIT';
    const isSlHit = entry.eventType === 'SL_HIT';
    const r1Tf =
      entry.rule1Timeframe ||
      (entry.preset === '1d_4h' ? '1D' : entry.preset === '4h_1h' ? '4H' : '1H');
    const r2Tf =
      entry.rule2Timeframe ||
      (entry.preset === '1d_4h' ? '4H' : entry.preset === '4h_1h' ? '1H' : '15m');
    const tfPair = entry._tfPair || `${r1Tf}→${r2Tf}`;
    const tsMs = toEpochMs(entry.enteredAt || entry._scannedAt);
    const badge = isTargetHit
      ? `TARGET HIT (+${Number(entry.pnlPct ?? 1).toFixed(2)}%)`
      : isSlHit
      ? `SL HIT (${Number(entry.pnlPct ?? -0.5).toFixed(2)}%)`
      : entry.touchingNow
      ? `${entry.signal} · LIVE TOUCH`
      : `${entry.signal} · ENTERED`;
    const tone = isTargetHit ? 'emerald' : isSlHit ? 'rose' : isBuy ? 'emerald' : 'rose';
    const title = isTargetHit
      ? `${entry.symbol}${isMcx ? ' (MCX)' : ''} — Target Hit (+${Number(entry.pnlPct ?? 1).toFixed(2)}%)`
      : isSlHit
      ? `${entry.symbol}${isMcx ? ' (MCX)' : ''} — Stop Loss Hit (${Number(entry.pnlPct ?? -0.5).toFixed(2)}%)`
      : `${entry.symbol}${isMcx ? ' (MCX)' : ''} — Entered Live (${entry.signal} · ${entry.priorTouchCount ?? 0} before)`;
    const message =
      isTargetHit || isSlHit
        ? `[${tfPair}] Entry ${formatINR(entry.entryPrice)} → Exit ${formatINR(entry.exitPrice)} (SL 0.5% ${formatINR(entry.stopLoss)} · Target 1% ${formatINR(entry.target)}).`
        : `${r1Tf} ${entry.signal} + ${r2Tf} ${entry.signal} aligned · ${entry.supportOrResistanceLabel || `${r2Tf} Supertrend`} (${entry.priorTouchCount ?? 0} already before / ${entry.touchCount ?? 1}x total).`;
    const meta =
      isTargetHit || isSlHit
        ? `${tfPair} · POP ${entry.popPct != null ? `${entry.popPct}%` : '—'}${entry.smcSignal ? ` · 1H ${entry.smcSignal}` : ''}`
        : `LTP ${formatINR(entry.ltp)} · SL ${formatINR(entry.stopLoss)} · Tgt ${formatINR(entry.target)}${
            entry.popPct != null ? ` · POP ${entry.popPct}%` : ''
          }${entry.smcSignal ? ` · 1H ${entry.smcSignal}` : ''}`;

    scannerItems.push({
      id: entry.id || `SCAN-${tfPair}-${entry.symbol}-${entry.signal}-${entry.batchNumber || 1}`,
      category: 'scanner',
      subType: isMcx
        ? `${tfPair} · MCX${entry.batchNumber ? ` #B${entry.batchNumber}` : ''}`
        : `${tfPair} · ${entry.preset === '1d_4h' || entry.preset === '4h_1h' ? 'NSE F&O' : 'NIFTY 50'}${entry.batchNumber ? ` #B${entry.batchNumber}` : ''}`,
      symbol: entry.symbol,
      badge,
      tone,
      title,
      message,
      receivedAtMs: tsMs,
      receivedAtLabel: formatReceivedIst(tsMs, entry.enteredAtIst || '—'),
      meta,
      targetTab: 'scanner',
      canOpenChart: !isMcx,
      chartSymbol: entry.symbol,
      batchNumber: entry.batchNumber || 1,
      exchange: entry.exchange || 'NSE',
    });
  }

  for (const item of Array.isArray(adminNotifications) ? adminNotifications : []) {
    const tsMs = toEpochMs(item.createdAt);
    otherItems.push({
      id: item.id,
      category: 'admin',
      subType: item.targetType === 'USER' ? 'Admin · Direct' : 'Admin · Broadcast',
      symbol: item.symbol || '',
      badge: 'ADMIN',
      tone: item.tone || 'amber',
      title: item.title,
      message: item.message,
      receivedAtMs: tsMs,
      receivedAtLabel: formatReceivedIst(tsMs),
      meta: `From ${item.sentBy || 'Admin'}${item.symbol ? ` · ${item.symbol}` : ''}`,
      targetTab: item.targetTab || '',
      canOpenChart: Boolean(item.symbol),
      chartSymbol: item.symbol || '',
    });
  }

  const intimations = Array.isArray(gannIndexData?.intimations)
    ? gannIndexData.intimations
    : [];
  for (const item of intimations) {
    const isRemoved = item.eventType === 'REMOVED';
    const isBuy = item.side === 'BUY';
    const tsMs = toEpochMs(
      item.eventTime || item.removedTime || item.entryTime || gannIndexData?.fetchedAt
    );
    gannItems.push({
      id: `GANN-IDX-${item.id}`,
      category: 'gann',
      subType: 'Index Options',
      symbol: item.symbol,
      badge: isRemoved ? 'REMOVED' : item.side || 'INTIMATION',
      tone: isRemoved ? 'amber' : isBuy ? 'emerald' : 'rose',
      title: `${item.symbol} — ${
        item.eventType === 'TARGET_HIT'
          ? 'Target Hit'
          : isRemoved
            ? 'Gann Broken'
            : 'Kept Accurate'
      }`,
      message: item.message || 'Gann Square of 9 index/future intimation.',
      receivedAtMs: tsMs,
      receivedAtLabel: formatReceivedIst(tsMs),
      meta: `LTP ${formatINR(item.currentLtp)}${
        item.entryTime ? ` · Entry ${formatTimeOnly(item.entryTime)}` : ''
      }`,
      targetTab: 'gann',
      targetHash: '#gann-index-options',
      canOpenChart: !String(item.symbol || '').includes('FUT'),
      chartSymbol: item.symbol,
    });
  }

  const nifty500Suggested = Array.isArray(gannNifty500Data?.suggestedStocks)
    ? gannNifty500Data.suggestedStocks
    : [];
  for (const row of nifty500Suggested) {
    const isBuy = row.signalSide === 'BUY';
    const tsMs = toEpochMs(row.gannEntryTime || row.entryTime || gannNifty500Data?.fetchedAt);
    gannItems.push({
      id: `GANN-500-${row.symbol}-${row.signalSide || 'SIG'}-${row.entryTime || ''}`,
      category: 'gann',
      subType: 'NIFTY 500',
      symbol: row.symbol,
      badge: row.signalSide || 'ENTRY',
      tone: isBuy ? 'emerald' : 'rose',
      title: `${row.symbol} — Gann ${isBuy ? 'BUY (Support Low)' : 'SELL (Resistance High)'}`,
      message: row.accurateReason || 'Matched strict Gann Square of 9 entry criteria.',
      receivedAtMs: tsMs,
      receivedAtLabel: formatReceivedIst(tsMs),
      meta: `LTP ${formatINR(row.lastPrice)}${
        row.activeStopLoss ? ` · SL ${formatINR(row.activeStopLoss)}` : ''
      }${row.activeTargets?.length ? ` · T1 ${formatINR(row.activeTargets[0])}` : ''}`,
      targetTab: 'gann',
      targetHash: '#gann-nifty500',
      canOpenChart: true,
      chartSymbol: row.symbol,
    });
  }

  const nifty500Removed = Array.isArray(gannNifty500Data?.removedStocks)
    ? gannNifty500Data.removedStocks.slice(0, 15)
    : [];
  for (const row of nifty500Removed) {
    const tsMs = toEpochMs(
      row.removedTime || row.gannEntryTime || row.entryTime || gannNifty500Data?.fetchedAt
    );
    gannItems.push({
      id: `GANN-500-REM-${row.symbol}-${row.removedTime || ''}`,
      category: 'gann',
      subType: 'NIFTY 500 Removed',
      symbol: row.symbol,
      badge: 'REMOVED',
      tone: 'amber',
      title: `${row.symbol} — Removed on Break`,
      message: row.removedReason || 'Crossed Gann boundary; removed from active watch.',
      receivedAtMs: tsMs,
      receivedAtLabel: formatReceivedIst(tsMs),
      meta: `LTP ${formatINR(row.lastPrice)}`,
      targetTab: 'gann',
      targetHash: '#gann-nifty500',
      canOpenChart: true,
      chartSymbol: row.symbol,
    });
  }

  const radarAlerts = Array.isArray(momentumSnapshot?.alerts) ? momentumSnapshot.alerts : [];
  for (const a of radarAlerts) {
    const isBear = a.direction === 'BEARISH';
    const tsMs = toEpochMs(a.triggeredAtMs || momentumSnapshot?.monitorStats?.lastSweepAtMs);
    otherItems.push({
      id: `RADAR-${a.id}`,
      category: 'other',
      subType: a.kind === 'INDEX_SPIKE' ? 'Index Spike Radar' : 'Fast Mover Radar',
      symbol: a.symbol,
      badge: a.direction || a.severity || 'ALERT',
      tone: isBear ? 'rose' : 'emerald',
      title: `${a.symbol} — ${
        a.kind === 'INDEX_SPIKE' ? 'Sudden Index Spike' : 'Fast Moving Breakout'
      }`,
      message: a.catalyst || 'Detected sharp intraday move above radar threshold.',
      receivedAtMs: tsMs,
      receivedAtLabel: formatReceivedIst(tsMs, a.triggeredAtIst || '—'),
      meta: `LTP ${formatINR(a.ltp)}${
        a.shortMovePct != null
          ? ` · ${Number(a.shortMovePct) > 0 ? '+' : ''}${Number(a.shortMovePct).toFixed(2)}%`
          : ''
      }${a.stopLoss ? ` · SL ${formatINR(a.stopLoss)}` : ''}${
        a.target1 ? ` · T1 ${formatINR(a.target1)}` : ''
      }`,
      targetTab: 'market',
      canOpenChart: true,
      chartSymbol: a.symbol,
    });
  }

  scannerItems.sort((a, b) => (b.receivedAtMs || 0) - (a.receivedAtMs || 0));
  gannItems.sort((a, b) => (b.receivedAtMs || 0) - (a.receivedAtMs || 0));
  otherItems.sort((a, b) => (b.receivedAtMs || 0) - (a.receivedAtMs || 0));

  const actionableItems = [...scannerItems, ...gannItems, ...otherItems].sort(
    (a, b) => (b.receivedAtMs || 0) - (a.receivedAtMs || 0)
  );

  return {
    scannerItems,
    gannItems,
    otherItems,
    actionableItems,
  };
}

function toneClasses(tone) {
  if (tone === 'emerald') {
    return {
      card: 'border-emerald-400/25 bg-emerald-500/[0.06]',
      badge: 'border-emerald-400/35 bg-emerald-500/20 text-emerald-200',
    };
  }
  if (tone === 'rose') {
    return {
      card: 'border-rose-400/25 bg-rose-500/[0.06]',
      badge: 'border-rose-400/35 bg-rose-500/20 text-rose-200',
    };
  }
  if (tone === 'amber') {
    return {
      card: 'border-amber-400/25 bg-amber-500/[0.06]',
      badge: 'border-amber-400/35 bg-amber-500/20 text-amber-200',
    };
  }
  return {
    card: 'border-blue-400/20 bg-blue-500/[0.06]',
    badge: 'border-blue-400/30 bg-blue-500/20 text-cyan-200',
  };
}

export default function NotificationsPage({
  scannerItems = [],
  scannerBatches = [],
  gannItems = [],
  otherItems = [],
  readIds = [],
  refreshing = false,
  lastSyncedAt = null,
  niftyBias = null,
  authStatus = null,
  marketOpen = false,
  mcxMarketOpen = false,
  isAdmin = false,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onSelectSymbol,
  onOpenTab,
}) {
  const [filterMode, setFilterMode] = useState('ALL');
  const [sortOrder, setSortOrder] = useState('NEWEST');
  const feedContainerRef = useRef(null);
  const readSet = useMemo(() => new Set(readIds), [readIds]);

  const allActionable = useMemo(
    () => [...scannerItems, ...gannItems, ...otherItems],
    [scannerItems, gannItems, otherItems]
  );
  const unreadCount = useMemo(
    () => allActionable.filter((n) => !readSet.has(n.id)).length,
    [allActionable, readSet]
  );

  const visibleScannerItems = useMemo(() => {
    const base =
      filterMode === 'UNREAD' ? scannerItems.filter((n) => !readSet.has(n.id)) : scannerItems;
    return [...base].sort((a, b) =>
      sortOrder === 'OLDEST'
        ? (a.receivedAtMs || 0) - (b.receivedAtMs || 0)
        : (b.receivedAtMs || 0) - (a.receivedAtMs || 0)
    );
  }, [scannerItems, readSet, filterMode, sortOrder]);

  const visibleGannItems = useMemo(() => {
    const base = filterMode === 'UNREAD' ? gannItems.filter((n) => !readSet.has(n.id)) : gannItems;
    return [...base].sort((a, b) =>
      sortOrder === 'OLDEST'
        ? (a.receivedAtMs || 0) - (b.receivedAtMs || 0)
        : (b.receivedAtMs || 0) - (a.receivedAtMs || 0)
    );
  }, [gannItems, readSet, filterMode, sortOrder]);

  const visibleOtherItems = useMemo(() => {
    const base =
      filterMode === 'UNREAD' ? otherItems.filter((n) => !readSet.has(n.id)) : otherItems;
    return [...base].sort((a, b) =>
      sortOrder === 'OLDEST'
        ? (a.receivedAtMs || 0) - (b.receivedAtMs || 0)
        : (b.receivedAtMs || 0) - (a.receivedAtMs || 0)
    );
  }, [otherItems, readSet, filterMode, sortOrder]);

  const showScannerCol =
    filterMode === 'ALL' ||
    filterMode === 'SCANNER' ||
    (filterMode === 'UNREAD' && visibleScannerItems.length > 0);
  const showGannCol =
    filterMode === 'ALL' ||
    filterMode === 'GANN' ||
    (filterMode === 'UNREAD' && visibleGannItems.length > 0);
  const showOtherCol =
    filterMode === 'ALL' ||
    filterMode === 'OTHER' ||
    (filterMode === 'UNREAD' && visibleOtherItems.length > 0);
  const visibleColCount = [showScannerCol, showGannCol, showOtherCol].filter(Boolean).length;

  const handleOpenUnreadFilter = () => {
    setFilterMode((prev) => (prev === 'UNREAD' ? 'ALL' : 'UNREAD'));
    window.setTimeout(() => {
      feedContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 40);
  };

  const renderItemCard = (item, idx) => {
    const unread = !readSet.has(item.id);
    const styles = toneClasses(item.tone);

    return (
      <div
        key={item.id}
        onClick={() => onMarkRead?.(item.id)}
        className={`rounded-xl border p-3.5 transition ${styles.card} ${
          unread ? 'ring-1 ring-amber-400/35' : 'opacity-90'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[9px] font-bold text-slate-300 tabular-nums">
                #{idx + 1}
              </span>
              {unread && (
                <span
                  title="Unread notification"
                  className="h-2 w-2 shrink-0 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]"
                />
              )}
              <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-300">
                {item.subType}
              </span>
              <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${styles.badge}`}>
                {item.badge}
              </span>
              {item.receivedAtLabel && item.receivedAtLabel !== '—' && (
                <span className="inline-flex items-center gap-1 rounded bg-white/5 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-cyan-200 tabular-nums">
                  <Clock className="h-2.5 w-2.5 text-cyan-300" />
                  {item.receivedAtLabel}
                </span>
              )}
            </div>

            <h4 className="mt-1.5 text-xs font-extrabold text-white">{item.title}</h4>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-300">{item.message}</p>
            {item.meta && (
              <div className="mt-1.5 font-mono text-[10px] text-cyan-200 tabular-nums">
                {item.meta}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {item.canOpenChart && onSelectSymbol && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMarkRead?.(item.id);
                  onSelectSymbol(item.chartSymbol || item.symbol);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-400/25 bg-blue-500/10 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-blue-500/20"
              >
                <LineChart className="h-3 w-3" />
                Chart
              </button>
            )}
            {item.targetTab && onOpenTab && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMarkRead?.(item.id);
                  if (item.targetHash && typeof window !== 'undefined') {
                    window.location.hash = item.targetHash;
                  }
                  onOpenTab(item.targetTab);
                }}
                className="inline-flex items-center gap-0.5 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:border-cyan-400/40 hover:text-white"
              >
                Open
                <ArrowUpRight className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Top Notifications Hub Banner */}
      <div className="glass-panel-glow rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 via-orange-500 to-rose-500 text-white shadow-lg shadow-amber-500/25">
              <BellRing className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold text-white sm:text-xl">Notifications</h2>
                <button
                  type="button"
                  onClick={handleOpenUnreadFilter}
                  title={
                    filterMode === 'UNREAD'
                      ? 'Showing unread messages (click to show all)'
                      : 'Click to view only unread messages'
                  }
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold tabular-nums transition ${
                    filterMode === 'UNREAD'
                      ? 'border-amber-300 bg-amber-400 text-slate-950 shadow-[0_0_12px_rgba(251,191,36,0.45)]'
                      : unreadCount > 0
                        ? 'border-amber-400/45 bg-amber-500/20 text-amber-200 underline decoration-amber-300/70 underline-offset-2 hover:bg-amber-500/30'
                        : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  <span>{unreadCount} Unread</span>
                  {unreadCount > 0 && <ArrowUpRight className="h-3 w-3" />}
                </button>
                <span className="rounded-full border border-blue-400/25 bg-blue-500/15 px-2.5 py-0.5 text-[11px] font-bold text-cyan-200 tabular-nums">
                  {scannerItems.length} Scanner · {gannItems.length} Gann · {otherItems.length} Admin &amp; Radar Alerts
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Live Scanner entering batches (Scanner 1, 2 &amp; 3 · NIFTY 50 &amp; NSE F&amp;O), Gann Sq 9 triggers, Admin announcements, and momentum radar alerts
                {lastSyncedAt
                  ? ` · Synced ${new Date(lastSyncedAt).toLocaleTimeString('en-IN', {
                      hour12: false,
                      timeZone: 'Asia/Kolkata',
                    })} IST`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-xl border border-blue-400/20 bg-[#050a1c] p-1 text-xs">
              {[
                { id: 'ALL', label: `All (${allActionable.length})` },
                { id: 'UNREAD', label: `Unread (${unreadCount})` },
                { id: 'SCANNER', label: `Scanner (${scannerItems.length})` },
                { id: 'GANN', label: `Gann (${gannItems.length})` },
                { id: 'OTHER', label: `Admin & Radar (${otherItems.length})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                    filterMode === tab.id
                      ? 'btn-electric text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() =>
                setSortOrder((prev) => (prev === 'NEWEST' ? 'OLDEST' : 'NEWEST'))
              }
              title="Toggle chronological order"
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/20 bg-[#050a1c] px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:border-cyan-400/45"
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
              {sortOrder === 'NEWEST' ? 'Newest First' : 'Oldest First'}
            </button>

            <button
              type="button"
              onClick={onMarkAllRead}
              disabled={unreadCount === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-40"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Mark All Read
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={() => onOpenTab?.('admin')}
                className="inline-flex items-center gap-1 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25"
              >
                + Send Notification
              </button>
            )}

            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Syncing...' : 'Refresh'}
            </button>
          </div>
        </div>
      </div>

      {/* Notification Feed Columns */}
      <div
        ref={feedContainerRef}
        className={`grid gap-5 scroll-mt-24 ${
          visibleColCount >= 3
            ? 'xl:grid-cols-3 lg:grid-cols-2'
            : visibleColCount === 2
              ? 'lg:grid-cols-2'
              : 'grid-cols-1'
        }`}
      >
        {filterMode === 'UNREAD' && unreadCount === 0 ? (
          <div className="glass-panel flex flex-col items-center justify-center gap-3 rounded-2xl p-8 text-center">
            <div className="text-sm font-bold text-emerald-300">
              All caught up — 0 unread notifications
            </div>
            <button
              type="button"
              onClick={() => setFilterMode('ALL')}
              className="btn-electric rounded-xl px-4 py-1.5 text-xs font-bold text-white"
            >
              Show All Notifications ({allActionable.length})
            </button>
          </div>
        ) : null}

        {showScannerCol && (
          <section className="glass-panel rounded-2xl p-5">
            <div className="mb-4 flex items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <Radio className="h-4 w-4 text-cyan-300" />
                <h3 className="text-sm font-extrabold text-white">Scanner Live Entries Batch</h3>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-slate-200 tabular-nums">
                  {visibleScannerItems.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenTab?.('scanner')}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-300 hover:text-cyan-200"
              >
                Open Scanner
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>

            {Array.isArray(scannerBatches) && scannerBatches.length > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-cyan-400/20 bg-cyan-500/[0.06] px-3 py-2 text-[10px] text-cyan-100">
                <span className="font-extrabold">Latest Batch #{scannerBatches[0].batchNumber}:</span>
                <span>{scannerBatches[0].enteredAtIst}</span>
                <span>·</span>
                <span>
                  {scannerBatches[0].count} entered (NIFTY {scannerBatches[0].niftyCount ?? 0} / MCX{' '}
                  {scannerBatches[0].mcxCount ?? 0})
                </span>
              </div>
            )}

            {visibleScannerItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-blue-400/20 bg-[#050a1c]/60 p-6 text-center text-xs text-slate-400">
                No stocks or MCX commodities entered the Scanner today yet. Open <strong>Scanner</strong> or click{' '}
                <strong>Refresh</strong> to sync live 1H + 15m Supertrend entries.
              </div>
            ) : (
              <div className="max-h-[580px] space-y-2.5 overflow-y-auto pr-1">
                {visibleScannerItems.map(renderItemCard)}
              </div>
            )}
          </section>
        )}

        {showGannCol && (
          <section className="glass-panel rounded-2xl p-5">
            <div className="mb-4 flex items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <Grid3x3 className="h-4 w-4 text-amber-300" />
                <h3 className="text-sm font-extrabold text-white">Gann Sq 9 Notifications</h3>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-slate-200 tabular-nums">
                  {visibleGannItems.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenTab?.('gann')}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-300 hover:text-cyan-200"
              >
                Open Gann Sq 9
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>

            {visibleGannItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-blue-400/20 bg-[#050a1c]/60 p-6 text-center text-xs text-slate-400">
                No active Gann Sq 9 signals right now. Open <strong>Gann Sq 9</strong> or click{' '}
                <strong>Refresh</strong> to sync NIFTY 500 &amp; Index Options scans.
              </div>
            ) : (
              <div className="max-h-[580px] space-y-2.5 overflow-y-auto pr-1">
                {visibleGannItems.map(renderItemCard)}
              </div>
            )}
          </section>
        )}

        {showOtherCol && (
          <section className="glass-panel rounded-2xl p-5">
            <div className="mb-4 flex items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-cyan-300" />
                <h3 className="text-sm font-extrabold text-white">
                  Other Notifications (Admin, Radar &amp; Market)
                </h3>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-slate-200 tabular-nums">
                  {visibleOtherItems.length}
                </span>
              </div>
            </div>

            <div className="max-h-[580px] space-y-3 overflow-y-auto pr-1">
              {visibleOtherItems.length > 0 ? (
                visibleOtherItems.map(renderItemCard)
              ) : (
                <div className="rounded-xl border border-dashed border-blue-400/20 bg-[#050a1c]/60 p-5 text-center text-xs text-slate-400">
                  No new Momentum or Index Spike alerts detected yet.
                </div>
              )}

              {/* Market, NIFTY Bias & Session System Notifications */}
              <div className="space-y-2 border-t border-white/10 pt-3">
                <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                  Market &amp; Session Status
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#050a1c]/80 p-3 text-xs">
                  <div className="flex items-center gap-2.5">
                    <Activity
                      className={`h-4 w-4 shrink-0 ${
                        marketOpen ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    />
                    <div>
                      <div className="font-bold text-white">
                        {marketOpen
                          ? 'NSE / BSE Live Market Open'
                          : mcxMarketOpen
                            ? 'NSE Closed · MCX Live Session Open'
                            : 'NSE / BSE & MCX Markets Closed'}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {marketOpen || mcxMarketOpen
                          ? 'Real-time polling active across Scanner, Gann, Radar, and Watchlist.'
                          : 'Serving latest saved EOD snapshots cleanly without unnecessary traffic.'}
                      </div>
                    </div>
                  </div>
                </div>

                {niftyBias?.verdict && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#050a1c]/80 p-3 text-xs">
                    <div className="flex items-center gap-2.5">
                      <Scale className="h-4 w-4 shrink-0 text-cyan-300" />
                      <div>
                        <div className="font-bold text-white">
                          NIFTY Bias: {niftyBias.verdict}
                          {niftyBias.dominantSide ? ` (${niftyBias.dominantSide})` : ''}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Composite Score:{' '}
                          <strong className="text-slate-200 tabular-nums">
                            {niftyBias.score ?? '—'}
                          </strong>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenTab?.('bias')}
                      className="inline-flex items-center gap-0.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 hover:border-cyan-400/40"
                    >
                      NIFTY Bias
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#050a1c]/80 p-3 text-xs">
                  <div className="flex items-center gap-2.5">
                    <ShieldCheck
                      className={`h-4 w-4 shrink-0 ${
                        authStatus?.connected ? 'text-emerald-400' : 'text-sky-300'
                      }`}
                    />
                    <div>
                      <div className="font-bold text-white">
                        {authStatus?.connected
                          ? 'MONEY API Connected'
                          : 'Public NSE/BSE Market Feed Active'}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {authStatus?.connected
                          ? 'Live broker session & portfolio endpoints authenticated.'
                          : 'Quotes, Watchlist, OI & Gann scanners powered via public NSE/BSE feed.'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenTab?.('scanner')}
                    className="inline-flex items-center gap-0.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-semibold text-slate-200 hover:border-cyan-400/40"
                  >
                    <Radio className="h-3 w-3 text-cyan-300" />
                    Scanner
                  </button>
                </div>

                <div className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-[#050a1c]/80 p-3 text-xs">
                  <Radio className="h-4 w-4 shrink-0 text-amber-300" />
                  <div className="text-[11px] text-slate-300">
                    <strong>Corner Alert Drawer:</strong> Bottom-left corner widget monitors rapid 100-stock moves &amp; plays chime alerts while market is open.
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

