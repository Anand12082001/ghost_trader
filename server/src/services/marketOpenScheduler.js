import { getIstClock, isNseMarketOpen } from './historyService.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const NSE_OPEN_HOUR = 9;
const NSE_OPEN_MINUTE = 15;
const NSE_OPEN_SECOND = 2; // 2s buffer into 09:15 AM so exchange feeds reflect open ticks

/**
 * Returns the UTC epoch ms corresponding to the next Monday–Friday 09:15:02 IST
 * strictly after `nowDate`, plus milliseconds remaining. Safe across any host timezone.
 */
export function getNextNseOpen915Ist(nowDate = new Date()) {
  const nowMs = nowDate.getTime();
  // Shift epoch by +05:30 so UTC getters mirror Asia/Kolkata wall-clock directly (India has no DST)
  const istShifted = new Date(nowMs + IST_OFFSET_MS);

  for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
    const candidate = new Date(
      Date.UTC(
        istShifted.getUTCFullYear(),
        istShifted.getUTCMonth(),
        istShifted.getUTCDate() + dayOffset,
        NSE_OPEN_HOUR,
        NSE_OPEN_MINUTE,
        NSE_OPEN_SECOND,
        0
      )
    );
    const utcEpochMs = candidate.getTime() - IST_OFFSET_MS;
    if (utcEpochMs <= nowMs) continue;

    const clock = getIstClock(new Date(utcEpochMs));
    if (clock.isWeekday) {
      return {
        targetEpochMs: utcEpochMs,
        delayMs: utcEpochMs - nowMs,
        dateKey: clock.dateKey,
        istIso: `${clock.dateKey}T09:15:02+05:30`,
      };
    }
  }

  return {
    targetEpochMs: nowMs + 86_400_000,
    delayMs: 86_400_000,
    dateKey: getIstClock(nowDate).dateKey,
    istIso: '',
  };
}

/**
 * Returns true during regular NSE continuous session hours (Mon–Fri, 09:15–15:35 IST).
 */
export function isNseRegularSessionOpen(date = new Date()) {
  const clock = getIstClock(date);
  const mins = clock.hour * 60 + clock.minute;
  return Boolean(clock.isWeekday && mins >= NSE_OPEN_HOUR * 60 + NSE_OPEN_MINUTE && mins <= 15 * 60 + 35);
}

/**
 * Coordinates EVERY Ghost Trader research & scanner service to launch immediately at
 * 09:15:02 IST on every trading day (and immediately on boot if already in session).
 */
export function startMarketOpenOrchestrator({
  tasks = [],
  bootOpenDelayMs = 2_000,
  isRegularSessionFn = isNseRegularSessionOpen,
  isMarketOpenFn = isNseMarketOpen,
  shouldRunFn = () => true,
  getClockFn = getIstClock,
  getNextOpenFn = getNextNseOpen915Ist,
  nowFn = () => new Date(),
} = {}) {
  const state = {
    enabled: true,
    triggerIst: '09:15:02 IST (Mon–Fri, excl. NSE Holidays)',
    lastTriggeredAt: null,
    lastTriggeredDateKey: null,
    lastTriggerReason: null,
    lastResults: {},
    nextScheduledOpenIst: null,
  };

  let openTimer = null;
  let bootTimer = null;
  let running = false;

  async function runAllMarketOpenServices(reason = '09:15_MARKET_OPEN', { ignoreGuard = false } = {}) {
    if (running) return null;
    if (!ignoreGuard && !shouldRunFn()) {
      state.lastTriggerReason = `${reason}_SKIPPED_BY_KILL_SWITCH`;
      return { skipped: true, reason: 'MASTER_KILL_SWITCH_OR_HOLIDAY' };
    }
    running = true;
    const now = nowFn();
    const clock = getClockFn(now);
    state.lastTriggeredAt = now.toISOString();
    state.lastTriggeredDateKey = clock.dateKey;
    state.lastTriggerReason = reason;

    try {
      const settled = await Promise.allSettled(
        tasks.map(async (t) => {
          const out = await t.run();
          return { name: t.name, ok: true, out };
        })
      );
      const summary = {};
      for (let i = 0; i < tasks.length; i += 1) {
        const t = tasks[i];
        const res = settled[i];
        summary[t.name] =
          res.status === 'fulfilled'
            ? { status: 'ok' }
            : { status: 'error', error: res.reason?.message || 'failed' };
      }
      state.lastResults = summary;
      console.log(
        `[Ghost Trader 09:15 Open Engine] Executed ${tasks.length} market services (${reason}, ${clock.dateKey})`
      );
      return summary;
    } finally {
      running = false;
    }
  }

  function armNextOpenTimer() {
    if (!state.enabled) return;
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    const nextOpen = getNextOpenFn(nowFn());
    state.nextScheduledOpenIst = nextOpen.istIso;
    // Clamp setTimeout delay below 2^31-1 ms (Node limit ~24.8 days; next Mon–Fri is always <= 3 days)
    const safeDelay = Math.max(500, Math.min(2_000_000_000, Number(nextOpen.delayMs) || 60_000));
    openTimer = setTimeout(async () => {
      try {
        await runAllMarketOpenServices('EXACT_0915_IST_OPEN');
      } finally {
        armNextOpenTimer();
      }
    }, safeDelay);
    openTimer.unref?.();
  }

  armNextOpenTimer();

  // If booted during active session (>= 09:15 IST), trigger immediately after short warm-up
  if (bootOpenDelayMs >= 0 && shouldRunFn() && (isRegularSessionFn(nowFn()) || isMarketOpenFn(nowFn()))) {
    bootTimer = setTimeout(() => {
      if (!shouldRunFn()) return;
      const mode = isRegularSessionFn(nowFn()) ? 'BOOT_IN_REGULAR_SESSION' : 'BOOT_PREOPEN';
      void runAllMarketOpenServices(mode);
    }, bootOpenDelayMs);
    bootTimer.unref?.();
  }

  return {
    triggerNow: (reason = 'MANUAL_TRIGGER', opts = {}) => runAllMarketOpenServices(reason, opts),
    getStatus: () => ({
      ...state,
      regularSessionOpen: Boolean(isRegularSessionFn(nowFn())),
      marketOpen: Boolean(isMarketOpenFn(nowFn())),
    }),
    stop() {
      state.enabled = false;
      if (openTimer) {
        clearTimeout(openTimer);
        openTimer = null;
      }
      if (bootTimer) {
        clearTimeout(bootTimer);
        bootTimer = null;
      }
    },
  };
}

