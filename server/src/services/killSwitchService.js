import path from 'node:path';
import { config } from '../config/env.js';
import { getIstClock } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';

export const DEFAULT_KILL_SWITCH_FILE = path.join(config.dataDir, 'kill-switch-state.json');

export const MARKET_WINDOW_START_MINUTES = 9 * 60 + 15; // 09:15 AM IST
export const MARKET_WINDOW_END_MINUTES = 16 * 60; // 04:00 PM IST (auto off at/after 16:00)

/**
 * Official NSE Equity & F&O Trading Holidays (2026–2027)
 * Sourced from NSE circulars / holiday calendars. Extra dates can be supplied
 * via `NSE_HOLIDAYS` comma-separated env var (`YYYY-MM-DD,YYYY-MM-DD`).
 */
export const DEFAULT_NSE_HOLIDAYS = {
  // 2026
  '2026-01-15': 'Municipal Corporation Election - Maharashtra',
  '2026-01-26': 'Republic Day',
  '2026-03-03': 'Holi',
  '2026-03-26': 'Shri Ram Navami',
  '2026-03-31': 'Shri Mahavir Jayanti',
  '2026-04-03': 'Good Friday',
  '2026-04-14': 'Dr. Baba Saheb Ambedkar Jayanti',
  '2026-05-01': 'Maharashtra Day',
  '2026-05-28': 'Bakri Id',
  '2026-06-26': 'Muharram',
  '2026-09-14': 'Ganesh Chaturthi',
  '2026-10-02': 'Mahatma Gandhi Jayanti',
  '2026-10-20': 'Dussehra',
  '2026-11-10': 'Diwali-Balipratipada',
  '2026-11-24': 'Prakash Gurpurb Sri Guru Nanak Dev',
  '2026-12-25': 'Christmas',
  // 2027 (weekday closures)
  '2027-01-26': 'Republic Day',
  '2027-03-10': 'Id-Ul-Fitr (Ramadan Eid)',
  '2027-03-22': 'Holi',
  '2027-03-26': 'Good Friday',
  '2027-04-14': 'Dr. Baba Saheb Ambedkar Jayanti',
  '2027-04-15': 'Shri Ram Navami',
  '2027-04-19': 'Shri Mahavir Jayanti',
  '2027-05-17': 'Bakri Id',
  '2027-06-16': 'Muharram',
  '2027-10-29': 'Diwali Laxmi Pujan (Muhurat Trading)',
};

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const IST_LABEL_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

function parseExtraHolidays(csv = '') {
  const map = {};
  for (const raw of String(csv || '').split(',')) {
    const clean = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      map[clean] = 'Custom Market Holiday';
    }
  }
  return map;
}

export function buildHolidayMap(extraHolidays = null) {
  const envMap = parseExtraHolidays(process.env.NSE_HOLIDAYS || '');
  const extraMap = {};
  if (Array.isArray(extraHolidays)) {
    for (const d of extraHolidays) {
      const clean = String(d || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
        extraMap[clean] = 'Custom Market Holiday';
      }
    }
  } else if (extraHolidays && typeof extraHolidays === 'object') {
    for (const [k, v] of Object.entries(extraHolidays)) {
      const clean = String(k || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
        extraMap[clean] = String(v || 'Market Holiday');
      }
    }
  }
  return {
    ...DEFAULT_NSE_HOLIDAYS,
    ...envMap,
    ...extraMap,
  };
}

export function getNseHolidayName(dateOrKey = new Date(), holidayMap = DEFAULT_NSE_HOLIDAYS) {
  const key =
    typeof dateOrKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrKey.trim())
      ? dateOrKey.trim()
      : getIstClock(dateOrKey instanceof Date ? dateOrKey : new Date(dateOrKey)).dateKey;
  return holidayMap[key] || null;
}

export function isNseTradingDay(date = new Date(), holidayMap = DEFAULT_NSE_HOLIDAYS) {
  const clock = getIstClock(date);
  return Boolean(clock.isWeekday && !holidayMap[clock.dateKey]);
}

function getNextScheduledWindowTransition(nowDate, holidayMap) {
  const nowMs = nowDate.getTime();
  const clock = getIstClock(nowDate);
  const mins = clock.hour * 60 + clock.minute;
  const tradingToday = isNseTradingDay(nowDate, holidayMap);

  if (tradingToday && mins >= MARKET_WINDOW_START_MINUTES && mins < MARKET_WINDOW_END_MINUTES) {
    return `Auto-turns OFF today (${clock.dateKey}) at 04:00 PM IST`;
  }

  const shifted = new Date(nowMs + IST_OFFSET_MS);
  for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
    const candidate = new Date(
      Date.UTC(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth(),
        shifted.getUTCDate() + dayOffset,
        9,
        15,
        0,
        0
      )
    );
    const utcMs = candidate.getTime() - IST_OFFSET_MS;
    if (utcMs <= nowMs) continue;
    const candDate = new Date(utcMs);
    if (isNseTradingDay(candDate, holidayMap)) {
      const candClock = getIstClock(candDate);
      return dayOffset === 0
        ? `Auto-starts today (${candClock.dateKey}) at 09:15 AM IST`
        : `Auto-starts ${candClock.weekday}, ${candClock.dateKey} at 09:15 AM IST`;
    }
  }
  return 'Auto-starts next NSE trading day at 09:15 AM IST';
}

function getNextUpcomingHoliday(nowDate, holidayMap) {
  const todayKey = getIstClock(nowDate).dateKey;
  const entries = Object.entries(holidayMap)
    .filter(([dateKey]) => dateKey >= todayKey)
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (entries.length === 0) return null;
  return { dateKey: entries[0][0], name: entries[0][1] };
}

export function evaluateMarketSchedule(nowDate = new Date(), holidayMap = DEFAULT_NSE_HOLIDAYS) {
  const clock = getIstClock(nowDate);
  const mins = clock.hour * 60 + clock.minute;
  const holidayName = holidayMap[clock.dateKey] || null;
  const isHoliday = Boolean(holidayName);
  const isTradingDay = Boolean(clock.isWeekday && !isHoliday);
  const isMarketWindowOpen = Boolean(
    isTradingDay && mins >= MARKET_WINDOW_START_MINUTES && mins < MARKET_WINDOW_END_MINUTES
  );
  const isAfter4pm = Boolean(mins >= MARKET_WINDOW_END_MINUTES);

  let autoReason = 'AUTO_MARKET_OPEN';
  let autoReasonLabel = 'Market Day Active (09:15 AM – 04:00 PM IST)';
  if (!clock.isWeekday) {
    autoReason = 'AUTO_WEEKEND';
    autoReasonLabel = `Market Closed (${clock.weekday} Weekend) — Auto Kill Switch ON`;
  } else if (isHoliday) {
    autoReason = 'AUTO_HOLIDAY';
    autoReasonLabel = `NSE Holiday: ${holidayName} (${clock.dateKey}) — Auto Kill Switch ON`;
  } else if (isAfter4pm) {
    autoReason = 'AUTO_AFTER_4PM';
    autoReasonLabel = 'Auto-Off After 04:00 PM IST — Kill Switch ON';
  } else if (mins < MARKET_WINDOW_START_MINUTES) {
    autoReason = 'AUTO_PRE_OPEN';
    autoReasonLabel = 'Before 09:15 AM IST Market Open — Auto Kill Switch ON';
  }

  return {
    dateKey: clock.dateKey,
    weekday: clock.weekday,
    hour: clock.hour,
    minute: clock.minute,
    mins,
    isWeekday: clock.isWeekday,
    isHoliday,
    holidayName,
    isTradingDay,
    isMarketWindowOpen,
    isAfter4pm,
    autoReason,
    autoReasonLabel,
    istTimeLabel: `${IST_LABEL_FMT.format(nowDate)} IST`,
    nextTransitionLabel: getNextScheduledWindowTransition(nowDate, holidayMap),
    nextHoliday: getNextUpcomingHoliday(nowDate, holidayMap),
  };
}

/**
 * Returns the UTC epoch ms of the next 16:00:00 IST strictly after `refDate`.
 */
export function getNext4pmIstEpochMs(refDate = new Date()) {
  const refMs = refDate.getTime();
  const shifted = new Date(refMs + IST_OFFSET_MS);
  for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
    const candidate = new Date(
      Date.UTC(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth(),
        shifted.getUTCDate() + dayOffset,
        16,
        0,
        0,
        0
      )
    );
    const utcMs = candidate.getTime() - IST_OFFSET_MS;
    if (utcMs > refMs) return utcMs;
  }
  return refMs + 86_400_000;
}

export function createMasterKillSwitchService({
  dataFile = DEFAULT_KILL_SWITCH_FILE,
  extraHolidays = null,
  nowFn = () => new Date(),
  storeImpl = mongoStore,
  checkIntervalMs = 15_000,
  onPause = null,
  onResume = null,
} = {}) {
  const state = {
    mode: 'AUTO', // 'AUTO' | 'MANUAL_PAUSE' | 'MANUAL_RUN'
    updatedAt: null,
    updatedBy: null,
    note: '',
    overrideAutoOffAtMs: null, // For MANUAL_RUN: automatically returns to AUTO at next 4:00 PM IST cutoff
    history: [],
  };

  let holidayMap = buildHolidayMap(extraHolidays);
  let lastEvaluatedKilled = null;
  let watchTimer = null;
  let loaded = false;

  function maybeAutoExpireManualRun(nowDate) {
    if (
      state.mode === 'MANUAL_RUN' &&
      Number.isFinite(Number(state.overrideAutoOffAtMs)) &&
      nowDate.getTime() >= Number(state.overrideAutoOffAtMs)
    ) {
      state.mode = 'AUTO';
      state.updatedAt = nowDate.toISOString();
      state.updatedBy = 'auto-scheduler-4pm';
      state.note = 'Auto-turned OFF at 04:00 PM IST market shutdown';
      state.overrideAutoOffAtMs = null;
      pushHistory('AUTO_4PM_RESET', 'auto-scheduler-4pm', state.note, nowDate);
      void persistState();
    }
  }

  function pushHistory(action, actor, note, nowDate = nowFn()) {
    state.history = [
      {
        action,
        mode: state.mode,
        actor: actor || 'system',
        note: note || '',
        at: nowDate.toISOString(),
        atIst: `${IST_LABEL_FMT.format(nowDate)} IST`,
      },
      ...state.history,
    ].slice(0, 25);
  }

  async function persistState() {
    if (!dataFile) return;
    try {
      await storeImpl.writeJsonAndSync(dataFile, state, docKeyFromFile(dataFile));
    } catch {
      // Non-fatal persistence warning
    }
  }

  async function loadPersistedState() {
    if (loaded || !dataFile) {
      loaded = true;
      return;
    }
    loaded = true;
    try {
      const saved = await storeImpl.readJsonWithFallback(dataFile, docKeyFromFile(dataFile));
      if (saved && ['AUTO', 'MANUAL_PAUSE', 'MANUAL_RUN'].includes(saved.mode)) {
        state.mode = saved.mode;
        state.updatedAt = saved.updatedAt || null;
        state.updatedBy = saved.updatedBy || null;
        state.note = String(saved.note || '');
        state.overrideAutoOffAtMs = saved.overrideAutoOffAtMs ?? null;
        state.history = Array.isArray(saved.history) ? saved.history.slice(0, 25) : [];
      }
    } catch {
      // Default cleanly to AUTO mode
    }
    maybeAutoExpireManualRun(nowFn());
    lastEvaluatedKilled = computeStatus(nowFn()).killed;
  }

  function computeStatus(nowDate = nowFn()) {
    maybeAutoExpireManualRun(nowDate);
    const sched = evaluateMarketSchedule(nowDate, holidayMap);

    let killed = !sched.isMarketWindowOpen;
    let reason = sched.autoReason;
    let reasonLabel = sched.autoReasonLabel;

    if (state.mode === 'MANUAL_PAUSE') {
      killed = true;
      reason = 'ADMIN_PAUSED';
      reasonLabel = state.note || 'Paused manually by Administrator';
    } else if (state.mode === 'MANUAL_RUN') {
      killed = false;
      reason = 'ADMIN_RESTARTED';
      reasonLabel = state.note || 'Manually Restarted by Administrator (Force Running)';
    }

    const running = !killed;
    return {
      enabled: true,
      mode: state.mode,
      killed,
      running,
      reason,
      reasonLabel,
      isTradingDay: sched.isTradingDay,
      isHoliday: sched.isHoliday,
      holidayName: sched.holidayName,
      isMarketWindowOpen: sched.isMarketWindowOpen,
      isAfter4pm: sched.isAfter4pm,
      dateKey: sched.dateKey,
      weekday: sched.weekday,
      istTimeLabel: sched.istTimeLabel,
      scheduleWindow: '09:15 AM – 04:00 PM IST (Mon–Fri, excl. NSE Holidays)',
      nextTransitionLabel:
        state.mode === 'MANUAL_PAUSE'
          ? 'Stays paused until Admin restarts or restores Auto Schedule'
          : state.mode === 'MANUAL_RUN'
            ? 'Running on Admin override — auto-turns OFF at next 04:00 PM IST'
            : sched.nextTransitionLabel,
      nextHoliday: sched.nextHoliday,
      updatedAt: state.updatedAt,
      updatedBy: state.updatedBy,
      note: state.note,
      scopes: {
        scanners: running,
        niftyBias: running,
        watchlist: running,
        notifications: running,
        liveRadar: running,
      },
      scopeLabels: [
        'All Scanners (1, 2 & 3)',
        'NIFTY Bias',
        'Watchlist',
        'Notifications',
        'Live Radar',
      ],
    };
  }

  async function notifyTransition(status, prevKilled, triggerReason = '') {
    if (prevKilled === null || prevKilled === status.killed) return;
    if (status.killed) {
      console.log(
        `[Ghost Trader Master Kill Switch] ENGAGED (${triggerReason || status.reason}) — Scanners, NIFTY Bias, Watchlist, Notifications & Live Radar paused`
      );
      if (typeof onPause === 'function') {
        await Promise.resolve(onPause(status)).catch(() => {});
      }
    } else {
      console.log(
        `[Ghost Trader Master Kill Switch] DISENGAGED (${triggerReason || status.reason}) — Restarting Scanners, NIFTY Bias, Watchlist, Notifications & Live Radar`
      );
      if (typeof onResume === 'function') {
        await Promise.resolve(onResume(status)).catch(() => {});
      }
    }
  }

  async function evaluateAndSyncTransition(triggerReason = 'SCHEDULE_CHECK') {
    const prevKilled = lastEvaluatedKilled;
    const status = computeStatus(nowFn());
    lastEvaluatedKilled = status.killed;
    if (prevKilled !== null && prevKilled !== status.killed) {
      await notifyTransition(status, prevKilled, triggerReason);
    }
    return status;
  }

  async function applyAction({ action = '', mode = '', actor = 'admin', note = '' } = {}) {
    const now = nowFn();
    const prevStatus = computeStatus(now);
    const prevKilled = prevStatus.killed;
    const raw = String(action || mode || '').trim().toUpperCase();

    if (raw === 'PAUSE' || raw === 'KILL' || raw === 'STOP' || raw === 'OFF' || raw === 'MANUAL_PAUSE') {
      state.mode = 'MANUAL_PAUSE';
      state.overrideAutoOffAtMs = null;
      state.updatedAt = now.toISOString();
      state.updatedBy = actor;
      state.note = String(note || 'Paused manually by Administrator');
      pushHistory('ADMIN_PAUSE', actor, state.note, now);
    } else if (
      raw === 'RESTART' ||
      raw === 'RESUME' ||
      raw === 'START' ||
      raw === 'RUN' ||
      raw === 'ON' ||
      raw === 'MANUAL_RUN'
    ) {
      const sched = evaluateMarketSchedule(now, holidayMap);
      if (raw !== 'MANUAL_RUN' && sched.isMarketWindowOpen) {
        // Inside active market window (09:15–16:00): AUTO runs live AND still auto-shuts off at 4 PM!
        state.mode = 'AUTO';
        state.overrideAutoOffAtMs = null;
        state.note = String(note || 'Restarted by Administrator (Auto-off at 04:00 PM IST)');
      } else {
        // Outside market hours / weekend / holiday: force-run until next 4:00 PM IST cutoff (or Admin Pause/Auto)
        state.mode = 'MANUAL_RUN';
        state.overrideAutoOffAtMs = getNext4pmIstEpochMs(now);
        state.note = String(
          note || 'Restarted manually by Administrator (runs until next 04:00 PM IST or Admin pause)'
        );
      }
      state.updatedAt = now.toISOString();
      state.updatedBy = actor;
      pushHistory('ADMIN_RESTART', actor, state.note, now);
    } else if (raw === 'AUTO' || raw === 'SCHEDULE' || raw === 'RESET') {
      state.mode = 'AUTO';
      state.overrideAutoOffAtMs = null;
      state.updatedAt = now.toISOString();
      state.updatedBy = actor;
      state.note = String(note || 'Auto market schedule enabled (09:15 AM – 04:00 PM IST)');
      pushHistory('ADMIN_AUTO_SCHEDULE', actor, state.note, now);
    } else {
      const err = new Error('Invalid kill switch action. Use "pause", "restart", or "auto".');
      err.statusCode = 400;
      err.code = 'INVALID_KILL_SWITCH_ACTION';
      throw err;
    }

    await persistState();
    const nextStatus = computeStatus(now);
    lastEvaluatedKilled = nextStatus.killed;

    // On explicit RESTART, always fire resume callback even if it was already running
    if (
      (raw === 'RESTART' || raw === 'RESUME' || raw === 'START' || raw === 'RUN' || raw === 'ON' || raw === 'MANUAL_RUN') &&
      !nextStatus.killed &&
      typeof onResume === 'function'
    ) {
      Promise.resolve(onResume(nextStatus)).catch(() => {});
    } else if (prevKilled !== nextStatus.killed) {
      await notifyTransition(nextStatus, prevKilled, raw);
    }

    return nextStatus;
  }

  function startScheduler() {
    if (watchTimer) return;
    lastEvaluatedKilled = computeStatus(nowFn()).killed;
    watchTimer = setInterval(() => {
      void evaluateAndSyncTransition('SCHEDULE_TICK');
    }, Math.max(5_000, Number(checkIntervalMs) || 15_000));
    watchTimer.unref?.();
  }

  function stopScheduler() {
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  }

  return {
    loadPersistedState,
    startScheduler,
    stopScheduler,
    evaluateAndSyncTransition,
    applyAction,
    getStatus: (nowDate = nowFn()) => computeStatus(nowDate),
    getAdminStatus: (nowDate = nowFn()) => ({
      ...computeStatus(nowDate),
      history: state.history,
      upcomingHolidays: Object.entries(holidayMap)
        .filter(([dk]) => dk >= getIstClock(nowDate).dateKey)
        .sort((a, b) => a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([dateKey, name]) => ({ dateKey, name })),
    }),
    isKilled: (nowDate = nowFn()) => computeStatus(nowDate).killed,
    isRunning: (nowDate = nowFn()) => !computeStatus(nowDate).killed,
    isHoliday: (nowDate = nowFn()) => evaluateMarketSchedule(nowDate, holidayMap).isHoliday,
    isTradingDay: (nowDate = nowFn()) => evaluateMarketSchedule(nowDate, holidayMap).isTradingDay,
    isMarketWindowOpen: (nowDate = nowFn()) =>
      evaluateMarketSchedule(nowDate, holidayMap).isMarketWindowOpen,
  };
}

