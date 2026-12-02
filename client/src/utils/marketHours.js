import { useEffect, useState } from 'react';

/**
 * Evaluates live NSE market session hours in Asia/Kolkata (Mon–Fri, 09:00–15:35 IST).
 */
export function getNseMarketState(date = new Date()) {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
  }).format(date);

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(date)
    .split(':');

  const hour = Number(parts[0] || 0);
  const minute = Number(parts[1] || 0);
  const mins = hour * 60 + minute;
  const isWeekday = !['Sat', 'Sun'].includes(weekday);
  const isOpen = Boolean(isWeekday && mins >= 9 * 60 && mins <= 15 * 60 + 35);

  return {
    isOpen,
    isWeekday,
    weekday,
    hour,
    minute,
    label: isOpen ? 'LIVE MARKET' : 'MARKET CLOSED',
  };
}

/**
 * Syncs component auto-scanners with NSE open/close hours without making network requests.
 */
export function useNseMarketOpen(checkEveryMs = 30_000) {
  const [isOpen, setIsOpen] = useState(() => getNseMarketState().isOpen);

  useEffect(() => {
    const syncState = () => {
      const next = getNseMarketState().isOpen;
      setIsOpen((prev) => (prev === next ? prev : next));
    };
    const timer = window.setInterval(syncState, checkEveryMs);
    document.addEventListener('visibilitychange', syncState);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', syncState);
    };
  }, [checkEveryMs]);

  return isOpen;
}

