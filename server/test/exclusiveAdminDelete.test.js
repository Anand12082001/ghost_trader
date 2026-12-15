import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../src/app.js';
import { createSessionStore } from '../src/services/sessionStore.js';
import {
  ADMIN_CREDENTIALS,
  createClientAuthService,
  signClientToken,
} from '../src/services/clientAuthService.js';
import {
  buildExclusiveNiftyAnalysis,
  deleteExclusiveNiftyLogs,
} from '../src/services/exclusiveNiftyService.js';
import {
  appendExclusiveAuditEvent,
  deleteExclusiveAuditLog,
  readExclusiveAuditStore,
  readOosDatabase,
} from '../src/services/exclusiveOosService.js';

function createSampleHourlyCandles() {
  const baseSec = Math.floor(new Date('2026-12-11T03:45:00Z').getTime() / 1000);
  // 2 candles where second candle's high touches 1H Gann Resistance closely (25030.25 from close 25000)
  return [
    [baseSec, 24950, 25010, 24920, 25000, 120000],
    [baseSec + 3600, 25000, 25030.25, 24970, 24985, 130000],
    [baseSec + 7200, 24985, 25005, 24910, 24940, 140000],
  ];
}

test('Admin-only Exclusive Nifty Delete Log APIs enforce RBAC (401/403 vs 200) and prevent deleted noted hits from resurrecting', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-excl-admin-del-'));
  try {
    const exclusiveFile = path.join(tmpDir, 'exclusive-nifty.json');
    const auditFile = path.join(tmpDir, 'exclusive-nifty-audit.json');
    const oosFile = path.join(tmpDir, 'exclusive-nifty-oos.json');
    const usersFile = path.join(tmpDir, 'client-users.json');
    const authSecret = 'test-secret-admin-del';

    await fs.writeFile(
      oosFile,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        observations: [{ slot: '2026-12-14 10:00' }],
      }),
      'utf8'
    );

    // 1) Seed 2 audit events and test single + bulk audit deletion
    const ev1 = await appendExclusiveAuditEvent({
      eventType: 'SIGNAL_EMITTED',
      actor: 'system',
      payload: { dedupeKey: 'DEL_TEST:1', symbol: 'NIFTY 25000 PE' },
      auditFile,
    });
    const ev2 = await appendExclusiveAuditEvent({
      eventType: 'OPTION_EXITED',
      actor: 'system',
      payload: { dedupeKey: 'DEL_TEST:2', symbol: 'NIFTY 24900 CE' },
      auditFile,
    });
    let auditStore = await readExclusiveAuditStore(auditFile);
    assert.equal(auditStore.events.length, 2);

    const singleAuditDel = await deleteExclusiveAuditLog({ seqId: ev1.seqId, auditFile });
    assert.equal(singleAuditDel.deletedCount, 1);
    assert.equal(singleAuditDel.remainingCount, 1);
    auditStore = await readExclusiveAuditStore(auditFile);
    assert.deepEqual(
      auditStore.events.map((e) => e.seqId),
      [ev2.seqId]
    );

    // 2) Seed exclusive-nifty.json with notedHits & lastPayload
    const sampleNoted = [
      { id: 'hit_spot_1', instrument: 'NIFTY', matchType: 'HIGH_AT_RESISTANCE', nextCandleTs: 1797100000 },
      { id: 'hit_fut_2', instrument: 'NIFTY FUT', matchType: 'LOW_AT_SUPPORT', nextCandleTs: 1797103600 },
    ];
    await fs.writeFile(
      exclusiveFile,
      JSON.stringify({
        updatedAt: new Date().toISOString(),
        notedHits: sampleNoted,
        deletedHitIds: [],
        lastPayload: {
          generatedAt: new Date().toISOString(),
          todayDateKey: '2026-12-14',
          notedHits: sampleNoted,
          allNotedCount: 2,
          tips: [{ id: 'tip_1', underlyingTrigger: { id: 'hit_spot_1' } }],
          exitedTips: [],
        },
      }),
      'utf8'
    );

    // Build non-admin client user + admin token for HTTP RBAC tests
    const regularUser = {
      id: 'usr_regular_trader',
      name: 'Regular Client',
      email: 'trader@example.com',
      role: 'client',
      isLoggedIn: true,
      lastLoginAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    };
    await fs.writeFile(usersFile, JSON.stringify({ users: [regularUser] }), 'utf8');
    const regularToken = signClientToken(regularUser, authSecret);

    const clientAuth = createClientAuthService({
      dataFile: usersFile,
      authSecret,
    });
    const { token: adminToken } = await clientAuth.login({
      identifier: ADMIN_CREDENTIALS.email,
      password: ADMIN_CREDENTIALS.password,
    });

    const app = createApp({
      store: createSessionStore(),
      clientAuthService: clientAuth,
      enforceClientAuth: true,
      sheetOptions: { exclusiveNiftyFile: exclusiveFile },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api`;

    try {
      // Unauthenticated DELETE -> 401
      const unauthRes = await fetch(`${baseUrl}/exclusive-nifty/logs`, { method: 'DELETE' });
      assert.equal(unauthRes.status, 401);

      // Authenticated non-admin client DELETE -> 403 across all log delete routes
      for (const p of [
        '/exclusive-nifty/logs',
        '/exclusive-nifty/logs/noted/hit_spot_1',
        '/exclusive-nifty/audit-log',
        `/exclusive-nifty/audit-log/${encodeURIComponent(ev2.seqId)}`,
      ]) {
        const res = await fetch(`${baseUrl}${p}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${regularToken}` },
        });
        assert.equal(res.status, 403, `Expected 403 for non-admin on DELETE ${p}`);
      }

      // Admin deletes a single noted hit -> 200 & hit_spot_1 removed while hit_fut_2 remains
      const delOneNoted = await fetch(`${baseUrl}/exclusive-nifty/logs/noted/hit_spot_1`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(delOneNoted.status, 200);
      const delOneJson = await delOneNoted.json();
      assert.equal(delOneJson.deletedNotedCount, 1);
      assert.equal(delOneJson.remainingNotedCount, 1);
      assert.deepEqual(
        delOneJson.snapshot.notedHits.map((h) => h.id),
        ['hit_fut_2']
      );

      // Admin deletes all logs -> 200 & clears notedHits, auditEvents, OOS DB, and sets deletedBeforeSec for all users
      const delAllRes = await fetch(`${baseUrl}/exclusive-nifty/logs?scope=all`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(delAllRes.status, 200);
      const delAllJson = await delAllRes.json();
      assert.equal(delAllJson.ok, true);
      assert.equal(delAllJson.remainingNotedCount, 0);
      assert.equal(delAllJson.remainingAuditCount, 0);
      assert.equal(delAllJson.remainingOosCount, 0);
      assert.ok(Number(delAllJson.deletedBeforeSec) > 0);
      assert.equal(delAllJson.snapshot.notedHits.length, 0);

      const oosAfter = await readOosDatabase(oosFile);
      assert.equal(oosAfter.observations.length, 0);

      const savedAfterAll = JSON.parse(await fs.readFile(exclusiveFile, 'utf8'));
      const globalRebuildAfterDelete = buildExclusiveNiftyAnalysis({
        spotCandles1h: createSampleHourlyCandles(),
        tolerancePct: 0.05,
        bandMode: 'PCT',
        storedLedger: savedAfterAll.notedHits,
        deletedHitIds: savedAfterAll.deletedHitIds,
        deletedBeforeSec: savedAfterAll.deletedBeforeSec,
        nowIso: '2026-12-15T09:00:00Z',
      });
      assert.equal(globalRebuildAfterDelete.notedHits.length, 0);
      assert.equal(globalRebuildAfterDelete.underlying.spot.scan.transitions.length, 0);

      const auditAfter = await fetch(`${baseUrl}/exclusive-nifty/audit-log`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }).then((r) => r.json());
      assert.equal(auditAfter.totalEvents, 0);
      assert.deepEqual(auditAfter.events, []);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // 3) Verify deletedHitIds suppresses re-surfacing identical candle hit on fresh rebuild
    const candles1h = createSampleHourlyCandles();
    const initialBuild = buildExclusiveNiftyAnalysis({
      spotCandles1h: candles1h,
      tolerancePct: 0.05,
      bandMode: 'PCT',
      nowIso: '2026-12-11T07:00:00Z',
    });
    const producedIds = initialBuild.notedHits.map((h) => h.id);
    if (producedIds.length > 0) {
      await fs.writeFile(
        exclusiveFile,
        JSON.stringify({ updatedAt: new Date().toISOString(), notedHits: initialBuild.notedHits }),
        'utf8'
      );
      await deleteExclusiveNiftyLogs({ scope: 'noted', hitId: producedIds[0], dataFile: exclusiveFile, auditFile });
      const saved = JSON.parse(await fs.readFile(exclusiveFile, 'utf8'));
      const rebuilt = buildExclusiveNiftyAnalysis({
        spotCandles1h: candles1h,
        tolerancePct: 0.05,
        bandMode: 'PCT',
        storedLedger: saved.notedHits,
        deletedHitIds: saved.deletedHitIds,
        nowIso: '2026-12-11T07:00:00Z',
      });
      assert.equal(rebuilt.notedHits.some((h) => h.id === producedIds[0]), false);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

