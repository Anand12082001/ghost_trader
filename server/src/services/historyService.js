import path from 'node:path';
import { config } from '../config/env.js';
import { mongoStore } from './mongoStore.js';

export const DEFAULT_HISTORY_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'bias-history.json'
);

const IST_DATE_KEY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const IST_WEEKDAY_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
});

const IST_TIME_HM_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function getIstClock(date = new Date()) {
  const dateKey = IST_DATE_KEY_FMT.format(date);
  const weekday = IST_WEEKDAY_FMT.format(date);
  const timeParts = IST_TIME_HM_FMT.format(date).split(':');

  return {
    dateKey,
    weekday,
    hour: Number(timeParts[0] || 0),
    minute: Number(timeParts[1] || 0),
    isWeekday: !['Sat', 'Sun'].includes(weekday),
  };
}

/**
 * NSE live market hours check (IST): Monday–Friday, 09:00 to 15:35 IST.
 */
export function isNseMarketOpen(date = new Date()) {
  const clock = getIstClock(date);
  const mins = clock.hour * 60 + clock.minute;
  return Boolean(clock.isWeekday && mins >= 9 * 60 && mins <= 15 * 60 + 35);
}

export function buildDailyHistoryRecord(
  biasResult,
  { dateKey = getIstClock().dateKey, captureMode = 'auto_live' } = {}
) {
  const stocks = Array.isArray(biasResult?.stocks) ? biasResult.stocks : [];
  const b = biasResult?.breakdown || {};
  const w = biasResult?.weights || {};

  const sellList = stocks.filter((s) => s.isSellEntry).map((s) => s.symbol);
  const buyList = stocks.filter((s) => s.isBuyEntry).map((s) => s.symbol);
  const gapUpList = stocks.filter((s) => s.isGapUp).map((s) => s.symbol);
  const gapDownList = stocks.filter((s) => s.isGapDown).map((s) => s.symbol);

  const total = Number(b.totalStocks ?? stocks.length);
  const sell = Number(b.sellCount ?? sellList.length);
  const buy = Number(b.buyCount ?? buyList.length);
  const gapUp = Number(b.gapUpCount ?? gapUpList.length);
  const gapDown = Number(b.gapDownCount ?? gapDownList.length);
  const neutral = Math.max(0, total - (sell + buy + gapUp + gapDown));

  return {
    date: dateKey,
    savedAt: new Date().toISOString(),
    captureMode,
    source: biasResult?.source || 'public_nse_live',
    niftyCmp: Number(w.indicators?.livePrice ?? 0),
    niftyBias: biasResult?.niftyBias || { sellPct: 0, buyPct: 0, dominant: 'BALANCED', leadPct: 0 },
    weights: {
      excel: {
        rawSellPct: Number(w.excel?.rawSellPct ?? 0),
        rawBuyPct: Number(w.excel?.rawBuyPct ?? 0),
        sellPct: Number(w.excel?.sellPct ?? 0),
        buyPct: Number(w.excel?.buyPct ?? 0),
        maxWeight: 50,
      },
      indicators: {
        timeframe: w.indicators?.timeframe || '15m',
        sellPct: Number(w.indicators?.sellPct ?? 0),
        buyPct: Number(w.indicators?.buyPct ?? 0),
        sellCount: Number(w.indicators?.sellCount ?? 0),
        buyCount: Number(w.indicators?.buyCount ?? 0),
        neutralCount: Number(w.indicators?.neutralCount ?? 0),
        items: Array.isArray(w.indicators?.items) ? w.indicators.items : [],
      },
    },
    stockCounts: {
      all: total,
      sell,
      sellTarget: Number(b.sellTarget ?? 0),
      sellStoploss: Number(b.sellStoploss ?? 0),
      buy,
      buyTarget: Number(b.buyTarget ?? 0),
      buyStoploss: Number(b.buyStoploss ?? 0),
      gapUp,
      gapDown,
      neutral,
    },
    filterSymbols: {
      sell: sellList,
      buy: buyList,
      gapUp: gapUpList,
      gapDown: gapDownList,
    },
  };
}

export async function readBiasHistory(historyFile = DEFAULT_HISTORY_FILE) {
  try {
    const parsed = await mongoStore.readJsonWithFallback(historyFile, 'bias-history');
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.records) ? parsed.records : [];
    return [...list].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  } catch {
    return [];
  }
}

async function writeBiasHistory(records, historyFile = DEFAULT_HISTORY_FILE) {
  const sorted = [...records].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  await mongoStore.writeJsonAndSync(historyFile, sorted, 'bias-history');
  return sorted;
}

export async function upsertDailyHistory(
  biasResult,
  { historyFile = DEFAULT_HISTORY_FILE, dateKey = getIstClock().dateKey, captureMode = 'auto_live' } = {}
) {
  const existing = await readBiasHistory(historyFile);
  const idx = existing.findIndex((r) => r.date === dateKey);
  const prev = idx >= 0 ? existing[idx] : null;

  // Preserve EOD marker once EOD has been captured for the day unless manually overwritten
  const effectiveMode =
    prev?.captureMode === 'auto_eod' && captureMode === 'auto_live' ? 'auto_eod' : captureMode;

  const record = buildDailyHistoryRecord(biasResult, { dateKey, captureMode: effectiveMode });
  if (idx >= 0) {
    existing[idx] = record;
  } else {
    existing.unshift(record);
  }

  const records = await writeBiasHistory(existing, historyFile);
  return { record, records };
}

export async function deleteBiasHistoryRecord(dateKey, historyFile = DEFAULT_HISTORY_FILE) {
  const existing = await readBiasHistory(historyFile);
  const filtered = existing.filter((r) => r.date !== dateKey);
  return writeBiasHistory(filtered, historyFile);
}

export async function deleteAllBiasHistory(historyFile = DEFAULT_HISTORY_FILE) {
  return writeBiasHistory([], historyFile);
}

/**
 * Wraps a periodic scheduler tick so normal overlapping ticks skip safely while
 * critical 09:15 AM open triggers (`{ forceOpen: true }` / `{ forceOpenCapture: true }`)
 * queue once if a pre-open run is still in flight.
 */
export function createNonDropTick(runFn, { isEnabledFn = () => true } = {}) {
  let activePromise = null;
  let queuedPromise = null;

  return function runTick(options = {}) {
    const forceOpen = Boolean(options?.forceOpen || options?.forceOpenCapture);
    if (!isEnabledFn()) return Promise.resolve(null);

    if (activePromise) {
      if (!forceOpen) return Promise.resolve(null);
      if (!queuedPromise) {
        queuedPromise = activePromise
          .catch(() => null)
          .then(() => {
            queuedPromise = null;
            return isEnabledFn() ? runTick(options) : null;
          });
      }
      return queuedPromise;
    }

    activePromise = Promise.resolve()
      .then(() => runFn(options))
      .finally(() => {
        activePromise = null;
      });
    return activePromise;
  };
}

export function startDailyHistoryScheduler({
  captureFn,
  historyFile = DEFAULT_HISTORY_FILE,
  intervalMs = 60_000,
  startupDelayMs = 2_000,
  shouldRunFn = () => true,
  nowFn = () => new Date(),
} = {}) {
  const state = {
    enabled: true,
    scheduleIst: '15:35 IST (Mon–Fri) + Auto-Save on Live Calc',
    lastAutoCaptureAt: null,
    lastError: null,
  };

  let lastLiveRefreshMs = 0;

  async function executeTick({ forceOpenCapture = false } = {}) {
    if (typeof captureFn !== 'function' || !shouldRunFn()) return null;
    try {
      const now = nowFn();
      const nowMs = now.getTime();
      const clock = getIstClock(now);
      const records = await readBiasHistory(historyFile);
      const todayRec = records.find((r) => r.date === clock.dateKey);
      const mins = clock.hour * 60 + clock.minute;
      const inRegularSession = clock.isWeekday && mins >= 9 * 60 + 15 && mins <= 15 * 60 + 35;
      const pastEodTime = clock.hour > 15 || (clock.hour === 15 && clock.minute >= 35);

      const savedBeforeRegularOpen = (() => {
        if (!todayRec?.savedAt) return false;
        const savedClock = getIstClock(new Date(todayRec.savedAt));
        const savedMins = savedClock.hour * 60 + savedClock.minute;
        return savedClock.dateKey === clock.dateKey && savedMins < 9 * 60 + 15;
      })();

      const needsRegularOpenCatchup = Boolean(inRegularSession && savedBeforeRegularOpen);
      const periodicLiveDue = Boolean(
        inRegularSession && nowMs - lastLiveRefreshMs >= Math.max(60_000, intervalMs)
      );

      if (
        clock.isWeekday &&
        (forceOpenCapture ||
          !todayRec ||
          needsRegularOpenCatchup ||
          periodicLiveDue ||
          (pastEodTime && todayRec.captureMode !== 'auto_eod'))
      ) {
        const mode = pastEodTime ? 'auto_eod' : 'auto_live';
        const bias = await captureFn();
        await upsertDailyHistory(bias, {
          historyFile,
          dateKey: clock.dateKey,
          captureMode: mode,
        });
        lastLiveRefreshMs = nowMs;
        state.lastAutoCaptureAt = now.toISOString();
        state.lastError = null;
        return bias;
      }
      return null;
    } catch (err) {
      state.lastError = err.message;
      return null;
    }
  }

  const tick = createNonDropTick(executeTick, { isEnabledFn: () => state.enabled });

  const startupTimer = startupDelayMs > 0 ? setTimeout(() => void tick(), startupDelayMs) : null;
  startupTimer?.unref?.();
  const intervalTimer = intervalMs > 0 ? setInterval(() => void tick(), intervalMs) : null;
  intervalTimer?.unref?.();

  return {
    tick,
    stop() {
      if (startupTimer) clearTimeout(startupTimer);
      if (intervalTimer) clearInterval(intervalTimer);
      state.enabled = false;
    },
    async getStatus() {
      const clock = getIstClock();
      const records = await readBiasHistory(historyFile);
      const todayRec = records.find((r) => r.date === clock.dateKey);
      return {
        ...state,
        todayDate: clock.dateKey,
        todaySaved: Boolean(todayRec),
        todayEodCaptured: todayRec?.captureMode === 'auto_eod',
      };
    },
  };
}

