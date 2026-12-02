export function formatINR(value, fallback = '—') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return fallback;
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(Number(value));
}

export function formatNumber(value, decimals = 0, fallback = '—') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return fallback;
  }
  return new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: decimals,
    minimumFractionDigits: decimals,
  }).format(Number(value));
}

export function formatPct(value, fallback = '—') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return fallback;
  }
  const num = Number(value);
  const sign = num > 0 ? '+' : '';
  return `${sign}${num.toFixed(2)}%`;
}

export function formatDateTime(input) {
  if (!input) return '—';
  const date = typeof input === 'number' ? new Date(input < 1e12 ? input * 1000 : input) : new Date(input);
  if (Number.isNaN(date.getTime())) return String(input);
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatTimeOnly(input) {
  if (!input) return '—';
  const date = typeof input === 'number' ? new Date(input < 1e12 ? input * 1000 : input) : new Date(input);
  if (Number.isNaN(date.getTime())) return String(input);
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(date);
}

export function formatDuration(durationMs, fallback = '—') {
  if (durationMs === null || durationMs === undefined || durationMs === '') return fallback;
  const num = Number(durationMs);
  if (!Number.isFinite(num) || num < 0) return fallback;
  const totalMinutes = Math.floor(num / 60000);
  if (totalMinutes < 1) return '< 1m';
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export function formatRelativeTime(input, nowMs = Date.now()) {
  if (!input) return '—';
  const ms = typeof input === 'number' ? input : Date.parse(String(input));
  if (!Number.isFinite(ms)) return '—';
  const diffMs = Math.max(0, nowMs - ms);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60 > 0 ? `${mins % 60}m ` : ''}ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function pnlColor(value) {
  const num = Number(value ?? 0);
  if (num > 0) return 'text-emerald-400';
  if (num < 0) return 'text-rose-400';
  return 'text-slate-300';
}

export function orderStatusBadge(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'EXECUTED' || s === 'COMPLETE' || s === 'CLOSED' || s === 'SUCCESS') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (s === 'OPEN' || s === 'PENDING' || s === 'TRIGGER_PENDING' || s === 'NEW') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
  if (s === 'CANCELLED' || s === 'REJECTED' || s === 'FAILED') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  }
  return 'bg-slate-700/40 text-slate-300 border-slate-600/40';
}

