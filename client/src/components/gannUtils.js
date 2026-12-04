import { formatDuration, formatTimeOnly } from '../utils/formatters.js';

export function gannSignalBadge(signal, direction) {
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

export function cellBgClass(cell) {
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

export function playGannAlertTone(kind = 'KEPT_ACCURATE') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs =
      kind === 'REMOVED'
        ? [520, 392]
        : kind === 'TARGET_HIT'
          ? [659.25, 880, 1174.66]
          : [587.33, 880, 1046.5];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'REMOVED' ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);
      gain.gain.setValueAtTime(0.05, now + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.18);
    });
    window.setTimeout(() => {
      ctx.close?.().catch(() => {});
    }, 650);
  } catch {
    // Ignore WebAudio autoplay block safely
  }
}

export function exportGannTrackCsv(rows = [], filenamePrefix = 'ghost-trader-gann-track', dateKey = '') {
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
  const csvRows = rows.map((t) => [
    t.contractSymbol ? `${t.symbol} (${t.contractSymbol})` : t.symbol,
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
  const csv = [header, ...csvRows]
    .map((cols) => cols.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenamePrefix}-${dateKey || new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

