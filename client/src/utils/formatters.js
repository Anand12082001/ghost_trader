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

