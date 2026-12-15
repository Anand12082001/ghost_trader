import { useEffect, useState } from 'react';

/**
 * Evaluates live NSE market session hours in Asia/Kolkata (Mon–Fri, 09:00–15:35 IST).
 */
export function getNseMarketState(date = new Date()) {
  const dateKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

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
    dateKey,
    isOpen,
    isWeekday,
    weekday,
    hour,
    minute,
    mins,
    label: isOpen ? 'LIVE MARKET' : 'MARKET CLOSED',
  };
}

/**
 * Returns true when it is a weekday after 15:35 IST and the cached snapshot
 * was captured on an earlier day or before 15:35 IST today.
 */
export function isSnapshotMissingTodayEod(fetchedAtIso, nowDate = new Date()) {
  const nowState = getNseMarketState(nowDate);
  if (!nowState.isWeekday || nowState.mins < 15 * 60 + 35) {
    return false;
  }
  if (!fetchedAtIso) return true;
  const parsedMs = Date.parse(fetchedAtIso);
  if (!Number.isFinite(parsedMs)) return true;
  const snapState = getNseMarketState(new Date(parsedMs));
  if (snapState.dateKey !== nowState.dateKey) return true;
  return snapState.mins < 15 * 60 + 35;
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

/**
 * Evaluates regular NSE Cash/F&O trading hours in Asia/Kolkata (Mon–Fri, 09:15–15:35 IST).
 * Distinct from getNseMarketState() which opens at 09:00 IST for pre-open preparation.
 */
export function getNseRegularMarketState(date = new Date()) {
  const nse = getNseMarketState(date);
  const isOpen = Boolean(nse.isWeekday && nse.mins >= 9 * 60 + 15 && nse.mins <= 15 * 60 + 35);
  return {
    ...nse,
    isOpen,
    label: isOpen ? 'NSE 09:15 LIVE' : 'NSE REGULAR CLOSED',
  };
}

/**
 * Tracks exact 09:15 IST regular market open transition on Mon–Fri.
 */
export function useNseRegularOpen(checkEveryMs = 15_000) {
  const [isOpen, setIsOpen] = useState(() => getNseRegularMarketState().isOpen);

  useEffect(() => {
    const syncState = () => {
      const next = getNseRegularMarketState().isOpen;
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

/**
 * Evaluates live MCX Commodity Exchange hours in Asia/Kolkata (Mon–Fri, 09:00–23:55 IST).
 */
export function getMcxMarketState(date = new Date()) {
  const nse = getNseMarketState(date);
  const isOpen = Boolean(nse.isWeekday && nse.mins >= 9 * 60 && nse.mins <= 23 * 60 + 55);
  return {
    ...nse,
    isOpen,
    label: isOpen ? 'MCX LIVE' : 'MCX CLOSED',
  };
}

export function useMcxMarketOpen(checkEveryMs = 30_000) {
  const [isOpen, setIsOpen] = useState(() => getMcxMarketState().isOpen);

  useEffect(() => {
    const syncState = () => {
      const next = getMcxMarketState().isOpen;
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


