import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import {
  DEFAULT_NSE_HOLIDAYS,
  buildHolidayMap,
  createMasterKillSwitchService,
  evaluateMarketSchedule,
} from '../src/services/killSwitchService.js';
import { startMarketOpenOrchestrator } from '../src/services/marketOpenScheduler.js';
import { createSessionStore } from '../src/services/sessionStore.js';

function createMockClientAuth() {
  return {
    authenticateToken: async (tok) => {
      if (tok === 'admin-tok') {
        return { id: 'adm-1', name: 'Admin', email: 'admin@test.local', role: 'admin' };
      }
      if (tok === 'user-tok') {
        return { id: 'usr-1', name: 'Trader', email: 'trader@test.local', role: 'user' };
      }
      return null;
    },
    getMailStatus: async () => ({ configured: false, provider: 'none' }),
  };
}

test('evaluateMarketSchedule auto-enables kill switch before 09:15, after 16:00, weekends, and NSE holidays', () => {
  const holidays = buildHolidayMap({ '2026-12-30': 'Custom Closure' });
  assert.equal(DEFAULT_NSE_HOLIDAYS['2026-12-25'], 'Christmas');
  assert.equal(DEFAULT_NSE_HOLIDAYS['2027-01-26'], 'Republic Day');

  // Wed Dec 23 2026 before open
  const preOpen = evaluateMarketSchedule(new Date('2026-12-23T09:14:00+05:30'), holidays);
  assert.equal(preOpen.isTradingDay, true);
  assert.equal(preOpen.isMarketWindowOpen, false);
  assert.equal(preOpen.autoReason, 'AUTO_PRE_OPEN');

  // Wed Dec 23 2026 at exact open (09:15 IST)
  const atOpen = evaluateMarketSchedule(new Date('2026-12-23T09:15:00+05:30'), holidays);
  assert.equal(atOpen.isTradingDay, true);
  assert.equal(atOpen.isMarketWindowOpen, true);
  assert.equal(atOpen.autoReason, 'AUTO_MARKET_OPEN');

  // Wed Dec 23 2026 at 15:59 IST (still active before 4 PM)
  const before4pm = evaluateMarketSchedule(new Date('2026-12-23T15:59:00+05:30'), holidays);
  assert.equal(before4pm.isMarketWindowOpen, true);
  assert.equal(before4pm.isAfter4pm, false);

  // Wed Dec 23 2026 at 16:00 IST (4 PM auto-shutdown)
  const at4pm = evaluateMarketSchedule(new Date('2026-12-23T16:00:00+05:30'), holidays);
  assert.equal(at4pm.isMarketWindowOpen, false);
  assert.equal(at4pm.isAfter4pm, true);
  assert.equal(at4pm.autoReason, 'AUTO_AFTER_4PM');

  // Fri Dec 25 2026 (Christmas NSE Holiday)
  const christmas = evaluateMarketSchedule(new Date('2026-12-25T11:30:00+05:30'), holidays);
  assert.equal(christmas.isHoliday, true);
  assert.equal(christmas.holidayName, 'Christmas');
  assert.equal(christmas.isTradingDay, false);
  assert.equal(christmas.isMarketWindowOpen, false);
  assert.equal(christmas.autoReason, 'AUTO_HOLIDAY');

  // Sat Dec 26 2026 (Weekend)
  const weekend = evaluateMarketSchedule(new Date('2026-12-26T11:30:00+05:30'), holidays);
  assert.equal(weekend.isTradingDay, false);
  assert.equal(weekend.isMarketWindowOpen, false);
  assert.equal(weekend.autoReason, 'AUTO_WEEKEND');

  // Custom holiday
  const custom = evaluateMarketSchedule(new Date('2026-12-30T10:30:00+05:30'), holidays);
  assert.equal(custom.isHoliday, true);
  assert.equal(custom.holidayName, 'Custom Closure');
  assert.equal(custom.autoReason, 'AUTO_HOLIDAY');
});

test('Master Kill Switch supports Admin Pause/Restart/Auto and auto-resets off-hours restart at next 4 PM IST', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-killswitch-svc-'));
  try {
    let fakeNow = new Date('2026-12-23T10:00:00+05:30'); // Inside trading hours
    let pauseCalls = 0;
    let resumeCalls = 0;
    const ks = createMasterKillSwitchService({
      dataFile: path.join(tmpDir, 'kill-switch.json'),
      nowFn: () => fakeNow,
      onPause: () => {
        pauseCalls += 1;
      },
      onResume: () => {
        resumeCalls += 1;
      },
    });
    await ks.loadPersistedState();

    // 10:00 IST -> AUTO running
    assert.equal(ks.getStatus().killed, false);
    assert.equal(ks.getStatus().mode, 'AUTO');

    // Admin manually pauses during market hours
    const pausedSt = await ks.applyAction({ action: 'pause', actor: 'admin@test.local' });
    assert.equal(pausedSt.killed, true);
    assert.equal(pausedSt.mode, 'MANUAL_PAUSE');
    assert.equal(pauseCalls, 1);

    // Admin restarts during market hours -> returns to AUTO running (still auto-shuts off at 4 PM)
    const restartedOpen = await ks.applyAction({ action: 'restart', actor: 'admin@test.local' });
    assert.equal(restartedOpen.killed, false);
    assert.equal(restartedOpen.mode, 'AUTO');
    assert.equal(resumeCalls, 1);

    // Clock hits 16:00 IST -> automatic shutdown transition fires onPause
    fakeNow = new Date('2026-12-23T16:00:00+05:30');
    const after4St = await ks.evaluateAndSyncTransition('CLOCK_4PM');
    assert.equal(after4St.killed, true);
    assert.equal(after4St.reason, 'AUTO_AFTER_4PM');
    assert.equal(pauseCalls, 2);

    // Admin restarts after 4 PM -> enters MANUAL_RUN override until next 4 PM IST
    fakeNow = new Date('2026-12-23T17:15:00+05:30');
    const manualRunSt = await ks.applyAction({ action: 'restart', actor: 'admin@test.local' });
    assert.equal(manualRunSt.killed, false);
    assert.equal(manualRunSt.mode, 'MANUAL_RUN');
    assert.equal(resumeCalls, 2);

    // Next day at 16:00:05 IST -> MANUAL_RUN automatically expires back to AUTO killed!
    fakeNow = new Date('2026-12-24T16:00:05+05:30');
    const expiredSt = await ks.evaluateAndSyncTransition('NEXT_4PM');
    assert.equal(expiredSt.mode, 'AUTO');
    assert.equal(expiredSt.killed, true);
    assert.equal(expiredSt.reason, 'AUTO_AFTER_4PM');
    assert.equal(pauseCalls, 3);

    // Verify MarketOpenOrchestrator respects holiday guard via killSwitch
    let openTaskRan = 0;
    const holidayKs = createMasterKillSwitchService({
      dataFile: path.join(tmpDir, 'holiday-ks.json'),
      nowFn: () => new Date('2026-12-25T09:15:05+05:30'), // Christmas holiday
    });
    const orch = startMarketOpenOrchestrator({
      bootOpenDelayMs: -1,
      shouldRunFn: () => holidayKs.isRunning(),
      nowFn: () => new Date('2026-12-25T09:15:05+05:30'),
      tasks: [{ name: 'scan', run: async () => { openTaskRan += 1; } }],
    });
    const orchRes = await orch.triggerNow('EXACT_0915_IST_OPEN');
    assert.equal(orchRes.skipped, true);
    assert.equal(openTaskRan, 0);
    orch.stop();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Master Kill Switch enforces Admin-only RBAC and pauses Scanners, Bias, Watchlist, Notifications & Live Radar', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-killswitch-http-'));
  const prevSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'ks_cron_test_secret';

  try {
    const fakeNow = new Date('2026-12-23T11:00:00+05:30'); // Market day open
    const ks = createMasterKillSwitchService({
      dataFile: path.join(tmpDir, 'kill-switch-http.json'),
      nowFn: () => fakeNow,
    });
    await ks.loadPersistedState();

    let outboundFetchCount = 0;
    const scannerFile = path.join(tmpDir, 'scanner-nifty50.json');
    const scanner4hFile = path.join(tmpDir, 'scanner-nifty50-4h-1h.json');
    const scanner1dFile = path.join(tmpDir, 'scanner-fno-1d-4h.json');
    const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
    const watchlistSnapshotFile = path.join(tmpDir, 'watchlist-snapshot.json');

    await Promise.all([
      fs.writeFile(
        scannerFile,
        JSON.stringify({
          preset: '1h_15m',
          dateKey: '2026-12-22',
          finalMatches: [
            { symbol: 'RELIANCE', exchange: 'NSE', signal: 'BUY', ltp: 1410 },
            { symbol: 'GOLD', exchange: 'MCX', signal: 'BUY', ltp: 75000 },
          ],
          rule1Matches: [{ symbol: 'RELIANCE', exchange: 'NSE', signalRule1: 'BUY' }],
          rule2Matches: [{ symbol: 'RELIANCE', exchange: 'NSE', signalRule2: 'BUY' }],
          notificationBatch: [{ id: 'n1', symbol: 'RELIANCE', exchange: 'NSE', signal: 'BUY' }],
        })
      ),
      fs.writeFile(
        scanner4hFile,
        JSON.stringify({
          preset: '4h_1h',
          dateKey: '2026-12-22',
          finalMatches: [{ symbol: 'TCS', exchange: 'NSE', signal: 'SELL', ltp: 4050 }],
          rule1Matches: [],
          rule2Matches: [],
        })
      ),
      fs.writeFile(
        scanner1dFile,
        JSON.stringify({
          preset: '1d_4h',
          dateKey: '2026-12-22',
          finalMatches: [{ symbol: 'ANGELONE', exchange: 'NSE', signal: 'BUY', ltp: 378.3 }],
          rule1Matches: [],
          rule2Matches: [],
        })
      ),
      fs.writeFile(
        liveFile,
        JSON.stringify({
          hasSavedData: true,
          niftyBias: { sellPct: 52.5, buyPct: 22.5, dominant: 'SELL', leadPct: 30 },
          weights: { excel: { rawSellPct: 100, rawBuyPct: 0, sellPct: 50, buyPct: 0 } },
          stocks: [{ symbol: 'INFY', isSellEntry: true }],
        })
      ),
      fs.writeFile(
        watchlistSnapshotFile,
        JSON.stringify({
          updatedAt: '2026-12-22T10:00:00.000Z',
          bySymbol: { RELIANCE: { symbol: 'RELIANCE', last_price: 1410 } },
          items: [{ symbol: 'RELIANCE', last_price: 1410 }],
        })
      ),
    ]);

    const app = createApp({
      store: createSessionStore(),
      clientAuthService: createMockClientAuth(),
      enforceClientAuth: true,
      killSwitchService: ks,
      fetchImpl: async () => {
        outboundFetchCount += 1;
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { regularMarketPrice: 1200, previousClose: 1190 },
                  timestamp: [1764000000],
                  indicators: { quote: [{ open: [1195], high: [1205], low: [1192], close: [1200], volume: [100] }] },
                },
              ],
            },
          }),
          { status: 200 }
        );
      },
      sheetOptions: {
        dataFile: path.join(tmpDir, 'sheet.json'),
        liveFile,
        scannerFile,
        scanner4h1hFile: scanner4hFile,
        scanner1d4hFile: scanner1dFile,
        watchlistSnapshotFile,
        notificationsFile: path.join(tmpDir, 'notifications.json'),
      },
    });

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const userHdr = { Authorization: 'Bearer user-tok' };
    const adminHdr = { Authorization: 'Bearer admin-tok', 'Content-Type': 'application/json' };

    try {
      // Public read-only status & health expose killSwitch
      const pubStatus = await fetch(`${base}/api/system/kill-switch`).then((r) => r.json());
      assert.equal(pubStatus.killed, false);
      const health = await fetch(`${base}/api/health`).then((r) => r.json());
      assert.equal(health.killSwitch.killed, false);

      // RBAC: unauth -> 401, normal user -> 403 ADMIN_REQUIRED
      const unauthRes = await fetch(`${base}/api/admin/kill-switch`, { method: 'POST' });
      assert.equal(unauthRes.status, 401);

      const userGet = await fetch(`${base}/api/admin/kill-switch`, { headers: userHdr });
      assert.equal(userGet.status, 403);

      const userPost = await fetch(`${base}/api/admin/kill-switch`, {
        method: 'POST',
        headers: { ...userHdr, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause' }),
      });
      assert.equal(userPost.status, 403);

      // Admin engages Master Kill Switch
      const pauseRes = await fetch(`${base}/api/admin/kill-switch`, {
        method: 'POST',
        headers: adminHdr,
        body: JSON.stringify({ action: 'pause' }),
      });
      assert.equal(pauseRes.status, 200);
      const pauseJson = await pauseRes.json();
      assert.equal(pauseJson.status.killed, true);

      const beforeKilledFetches = outboundFetchCount;

      // Read-only views ALWAYS return last scanned snapshots (200) with ZERO outbound market calls
      const s1Snap = await fetch(`${base}/api/scanner?preset=1h_15m&force=true`, { headers: userHdr }).then((r) =>
        r.json()
      );
      assert.equal(s1Snap.pausedByKillSwitch, true);
      assert.equal(s1Snap.cachedSnapshot, true);
      assert.equal(s1Snap.finalMatches.length, 1);
      assert.equal(s1Snap.finalMatches[0].symbol, 'RELIANCE');

      const s2Snap = await fetch(`${base}/api/scanner/4h-1h?force=true`, { headers: userHdr }).then((r) => r.json());
      assert.equal(s2Snap.pausedByKillSwitch, true);
      assert.equal(s2Snap.finalMatches[0].symbol, 'TCS');

      const s3Snap = await fetch(`${base}/api/scanner/1d-4h?force=true`, { headers: userHdr }).then((r) => r.json());
      assert.equal(s3Snap.pausedByKillSwitch, true);
      assert.equal(s3Snap.finalMatches[0].symbol, 'ANGELONE');

      const biasSnap = await fetch(`${base}/api/bias?refresh=true&force=true`, { headers: userHdr }).then((r) =>
        r.json()
      );
      assert.equal(biasSnap.pausedByKillSwitch, true);
      assert.equal(biasSnap.cachedSnapshot, true);
      assert.equal(biasSnap.niftyBias.sellPct, 52.5);

      const wlSnap = await fetch(`${base}/api/groww/watchlist?symbols=RELIANCE&force=true`, {
        headers: userHdr,
      }).then((r) => r.json());
      assert.equal(wlSnap.pausedByKillSwitch, true);
      assert.equal(wlSnap.items[0].symbol, 'RELIANCE');
      assert.equal(wlSnap.items[0].last_price, 1410);

      const notifSnap = await fetch(`${base}/api/notifications`, { headers: userHdr }).then((r) => r.json());
      assert.equal(notifSnap.pausedByKillSwitch, true);

      const radarSnap = await fetch(`${base}/api/monitor/live?refresh=true`, { headers: userHdr }).then((r) =>
        r.json()
      );
      assert.equal(radarSnap.pausedByKillSwitch, true);
      assert.equal(radarSnap.monitorStats.isMonitoring, false);

      // Strictly zero outbound market API calls occurred while killed
      assert.equal(outboundFetchCount, beforeKilledFetches);

      // Active live-compute & mutation endpoints remain gated with 503 MASTER_KILL_SWITCH_ACTIVE
      const gatedEndpoints = [
        { ep: '/api/bias/sync', method: 'POST' },
        { ep: '/api/bias/hedge', method: 'GET' },
        { ep: '/api/history/capture', method: 'POST' },
        { ep: '/api/groww/tick?tradingSymbol=RELIANCE', method: 'GET' },
        { ep: '/api/groww/market?tradingSymbol=RELIANCE', method: 'GET' },
        { ep: '/api/monitor/toggle', method: 'POST' },
      ];
      for (const { ep, method } of gatedEndpoints) {
        const res = await fetch(`${base}${ep}`, { method, headers: userHdr });
        assert.equal(res.status, 503, `Expected 503 on ${method} ${ep} while killed`);
        const body = await res.json();
        assert.equal(body.code, 'MASTER_KILL_SWITCH_ACTIVE', `Expected code on ${ep}`);
      }

      // Cron tick skips cleanly when killed
      const cronRes = await fetch(`${base}/api/cron/tick?force=true`, {
        headers: { Authorization: 'Bearer ks_cron_test_secret' },
      }).then((r) => r.json());
      assert.equal(cronRes.skipped, true);
      assert.equal(cronRes.code, 'MASTER_KILL_SWITCH_ACTIVE');
      assert.equal(cronRes.tasks.scanner3_1d_4h_fno_excel, 'paused_by_kill_switch');

      // Admin restarts website -> routes resume immediately
      const restartRes = await fetch(`${base}/api/admin/kill-switch`, {
        method: 'POST',
        headers: adminHdr,
        body: JSON.stringify({ action: 'restart' }),
      });
      assert.equal(restartRes.status, 200);
      const restartJson = await restartRes.json();
      assert.equal(restartJson.status.killed, false);

      const notifRes = await fetch(`${base}/api/notifications`, { headers: userHdr });
      assert.equal(notifRes.status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

