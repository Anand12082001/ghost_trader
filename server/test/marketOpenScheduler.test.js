import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  getNextNseOpen915Ist,
  isNseRegularSessionOpen,
  startMarketOpenOrchestrator,
} from '../src/services/marketOpenScheduler.js';
import {
  createNonDropTick,
  readBiasHistory,
  startDailyHistoryScheduler,
} from '../src/services/historyService.js';

test('getNextNseOpen915Ist computes exact 09:15:02 IST across weekdays and weekends', () => {
  // Tuesday 09:10:00 IST -> same day 09:15:02 IST (302 seconds later)
  const preOpenTue = new Date('2026-12-15T09:10:00+05:30');
  const nextSameDay = getNextNseOpen915Ist(preOpenTue);
  assert.equal(nextSameDay.dateKey, '2026-12-15');
  assert.equal(nextSameDay.istIso, '2026-12-15T09:15:02+05:30');
  assert.equal(nextSameDay.delayMs, 302_000);

  // Tuesday 09:16:00 IST -> next trading day Wednesday 09:15:02 IST
  const postOpenTue = new Date('2026-12-15T09:16:00+05:30');
  const nextWed = getNextNseOpen915Ist(postOpenTue);
  assert.equal(nextWed.dateKey, '2026-12-16');
  assert.equal(nextWed.istIso, '2026-12-16T09:15:02+05:30');

  // Friday 10:00:00 IST -> skips weekend to Monday 2026-12-21T09:15:02+05:30
  const postOpenFri = new Date('2026-12-18T10:00:00+05:30');
  const nextMonFromFri = getNextNseOpen915Ist(postOpenFri);
  assert.equal(nextMonFromFri.dateKey, '2026-12-21');
  assert.equal(nextMonFromFri.istIso, '2026-12-21T09:15:02+05:30');

  // Saturday 11:00:00 IST -> Monday 2026-12-21T09:15:02+05:30
  const sat = new Date('2026-12-19T11:00:00+05:30');
  const nextMonFromSat = getNextNseOpen915Ist(sat);
  assert.equal(nextMonFromSat.dateKey, '2026-12-21');
  assert.equal(nextMonFromSat.istIso, '2026-12-21T09:15:02+05:30');
});

test('isNseRegularSessionOpen switches strictly at 09:15 IST Mon–Fri', () => {
  assert.equal(isNseRegularSessionOpen(new Date('2026-12-15T09:14:59+05:30')), false);
  assert.equal(isNseRegularSessionOpen(new Date('2026-12-15T09:15:00+05:30')), true);
  assert.equal(isNseRegularSessionOpen(new Date('2026-12-15T15:35:00+05:30')), true);
  assert.equal(isNseRegularSessionOpen(new Date('2026-12-15T15:36:00+05:30')), false);
  assert.equal(isNseRegularSessionOpen(new Date('2026-12-19T10:00:00+05:30')), false);
});

test('startMarketOpenOrchestrator launches all market engines immediately at open and tolerates single-task failures', async () => {
  const ran = [];
  const fixedNow = new Date('2026-12-15T09:10:00+05:30');
  let sessionOpen = true;

  const scheduler = startMarketOpenOrchestrator({
    bootOpenDelayMs: 10,
    nowFn: () => fixedNow,
    isRegularSessionFn: () => sessionOpen,
    isMarketOpenFn: () => sessionOpen,
    tasks: [
      { name: 'excelNifty50Bias', run: async () => ran.push('excelNifty50Bias') },
      { name: 'gannSq9', run: async () => ran.push('gannSq9') },
      { name: 'exclusiveNifty', run: async () => ran.push('exclusiveNifty') },
      { name: 'scanner1_1h_15m', run: async () => ran.push('scanner1_1h_15m') },
      { name: 'scanner2_4h_1h_excel', run: async () => ran.push('scanner2_4h_1h_excel') },
      { name: 'momentumRadar', run: async () => ran.push('momentumRadar') },
      { name: 'tipsReport', run: async () => ran.push('tipsReport') },
      {
        name: 'oiPredictions',
        run: async () => {
          throw new Error('simulated feed blip');
        },
      },
    ],
  });

  try {
    // Wait briefly for the 10ms bootOpenDelayMs launch
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(ran.includes('excelNifty50Bias'), true);
    assert.equal(ran.includes('gannSq9'), true);
    assert.equal(ran.includes('scanner2_4h_1h_excel'), true);

    const status = scheduler.getStatus();
    assert.equal(status.lastTriggerReason, 'BOOT_IN_REGULAR_SESSION');
    assert.equal(status.nextScheduledOpenIst, '2026-12-15T09:15:02+05:30');
    assert.equal(status.lastResults.gannSq9?.status, 'ok');
    assert.equal(status.lastResults.excelNifty50Bias?.status, 'ok');
    assert.equal(status.lastResults.oiPredictions?.status, 'error');
    assert.equal(status.lastResults.oiPredictions?.error, 'simulated feed blip');

    // Manual/09:15 trigger re-runs every registered engine cleanly
    ran.length = 0;
    const summary = await scheduler.triggerNow('EXACT_0915_IST_OPEN');
    assert.equal(ran.length, 7);
    assert.equal(summary.scanner1_1h_15m.status, 'ok');
    assert.equal(scheduler.getStatus().lastTriggerReason, 'EXACT_0915_IST_OPEN');
  } finally {
    scheduler.stop();
  }
});

test('startDailyHistoryScheduler re-captures Excel NIFTY 50 Bias at 09:15 AM if only pre-open data was saved', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-history-open-'));
  const historyFile = path.join(tmpDir, 'biasHistory.json');

  // Seed a pre-open 09:05 IST record for 2026-12-15
  await fs.writeFile(
    historyFile,
    JSON.stringify([
      {
        date: '2026-12-15',
        niftyCmp: 24500,
        niftyBias: { sellPct: 50, buyPct: 50, dominant: 'BALANCED', leadPct: 0 },
        savedAt: '2026-12-15T09:05:00+05:30',
        captureMode: 'auto_live',
      },
    ]),
    'utf8'
  );

  let fakeNow = new Date('2026-12-15T09:15:02+05:30');
  let captures = 0;

  const scheduler = startDailyHistoryScheduler({
    historyFile,
    intervalMs: 0,
    startupDelayMs: 0,
    nowFn: () => fakeNow,
    captureFn: async () => {
      captures += 1;
      return {
        niftyBias: {
          sellPct: 20,
          buyPct: 80,
          dominant: 'BUY',
          leadPct: 60,
        },
        weights: {
          excel: { rawSellPct: 20, rawBuyPct: 80, sellPct: 10, buyPct: 40 },
          indicators: { livePrice: 24610, timeframe: '5m', sellPct: 10, buyPct: 40, items: [] },
        },
        breakdown: { totalStocks: 50, sellCount: 10, buyCount: 40 },
        stocks: [],
      };
    },
  });

  try {
    const updated = await scheduler.tick();
    assert.equal(captures, 1);
    assert.equal(updated?.niftyBias?.dominant, 'BUY');

    const records = await readBiasHistory(historyFile);
    assert.equal(records.length, 1);
    assert.equal(records[0].date, '2026-12-15');
    assert.equal(records[0].niftyBias?.dominant, 'BUY');
    assert.equal(records[0].niftyCmp, 24610);
  } finally {
    scheduler.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('createNonDropTick skips overlapping normal ticks but queues 09:15 AM forceOpen triggers', async () => {
  let releaseFirst;
  let calls = 0;
  let enabled = true;

  const tick = createNonDropTick(
    async (opts) => {
      calls += 1;
      if (calls === 1) {
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
      }
      return { calls, forceOpen: Boolean(opts?.forceOpen) };
    },
    { isEnabledFn: () => enabled }
  );

  const firstPromise = tick();
  // Normal overlapping interval tick skips while first run is active
  const skipped = await tick();
  assert.equal(skipped, null);

  // Critical 09:15 AM open trigger arriving mid-flight queues instead of dropping
  const queuedPromise1 = tick({ forceOpen: true });
  const queuedPromise2 = tick({ forceOpen: true });
  assert.equal(queuedPromise1, queuedPromise2);

  releaseFirst();
  const [firstOut, queuedOut] = await Promise.all([firstPromise, queuedPromise1]);
  assert.equal(firstOut.calls, 1);
  assert.equal(queuedOut.calls, 2);
  assert.equal(queuedOut.forceOpen, true);

  enabled = false;
  assert.equal(await tick({ forceOpen: true }), null);
  assert.equal(calls, 2);
});
