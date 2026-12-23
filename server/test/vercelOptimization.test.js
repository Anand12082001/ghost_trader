import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createBoundedCache } from '../src/services/boundedCache.js';
import { createMasterKillSwitchService } from '../src/services/killSwitchService.js';
import { formatScannerHttpPayload } from '../src/services/scannerService.js';
import { createSessionStore } from '../src/services/sessionStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

test('createBoundedCache enforces LRU maxEntries bound and TTL expiry', async () => {
  const cache = createBoundedCache({ maxEntries: 2, ttlMs: 40 });
  cache.set('a', 1);
  cache.set('b', 2);
  // Touch 'a' so 'b' becomes LRU
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('c', { ignoreTtl: true }), 3);
});

test('formatScannerHttpPayload strips duplicated server arrays and shrinks compact polls', () => {
  const raw = {
    preset: '4h_1h',
    finalMatches: [{ symbol: 'RELIANCE', signal: 'BUY' }],
    rule1Matches: Array.from({ length: 50 }, (_, i) => ({ symbol: `R1_${i}` })),
    rule2Matches: Array.from({ length: 30 }, (_, i) => ({ symbol: `R2_${i}` })),
    entryLedger: { huge: 'internal-only' },
    newEntries: [{ id: 'n1' }],
    latestEntryBatch: { batchNumber: 1 },
    notificationBatch: Array.from({ length: 60 }, (_, i) => ({ id: `n_${i}` })),
    liveEntryBatches: Array.from({ length: 12 }, (_, i) => ({ batchNumber: i + 1 })),
  };

  const fullHttp = formatScannerHttpPayload(raw, { compact: false });
  assert.equal(fullHttp.entryLedger, undefined);
  assert.equal(fullHttp.newEntries, undefined);
  assert.equal(fullHttp.latestEntryBatch, undefined);
  assert.equal(fullHttp.rule1Matches.length, 50);
  assert.equal(fullHttp.rule2Matches.length, 30);

  const compactHttp = formatScannerHttpPayload(raw, { compact: true });
  assert.equal(compactHttp.compact, true);
  assert.equal(compactHttp.entryLedger, undefined);
  assert.equal(compactHttp.rule1Matches, undefined);
  assert.equal(compactHttp.rule2Matches, undefined);
  assert.equal(compactHttp.finalMatches.length, 1);
  assert.equal(compactHttp.notificationBatch.length, 40);
  assert.equal(compactHttp.liveEntryBatches.length, 8);
});

test('HTTP routes emit edge/browser Cache-Control headers, strip compact scanner payload, and trim cron schedule', async () => {
  const rawCfg = await fs.readFile(path.join(repoRoot, 'vercel.json'), 'utf8');
  const cfg = JSON.parse(rawCfg);
  assert.equal(cfg.schedules['nse-market-tick'].schedule, '*/30 10-15 * * 1-5');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-vercel-opt-'));
  try {
    const scannerFile = path.join(tmpDir, 'scanner-nifty50-4h-1h.json');
    await fs.writeFile(
      scannerFile,
      JSON.stringify({
        preset: '4h_1h',
        dateKey: '2026-12-22',
        finalMatches: [{ symbol: 'TCS', exchange: 'NSE', signal: 'BUY', ltp: 4050 }],
        rule1Matches: [{ symbol: 'TCS', exchange: 'NSE' }],
        rule2Matches: [{ symbol: 'TCS', exchange: 'NSE' }],
        entryLedger: { internalOnly: true },
        newEntries: [{ id: 'x1' }],
        latestEntryBatch: { batchNumber: 1 },
        notificationBatch: [{ id: 'x1', exchange: 'NSE', symbol: 'TCS' }],
        liveEntryBatches: [{ batchNumber: 1 }],
      })
    );

    const ks = createMasterKillSwitchService({
      dataFile: path.join(tmpDir, 'ks.json'),
      nowFn: () => new Date('2026-12-23T08:00:00+05:30'), // pre-open killed snapshot mode
    });
    await ks.loadPersistedState();

    const app = createApp({
      store: createSessionStore(),
      enforceClientAuth: false,
      killSwitchService: ks,
      sheetOptions: {
        dataFile: path.join(tmpDir, 'sheet.json'),
        scanner4h1hFile: scannerFile,
      },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      const ksRes = await fetch(`${base}/api/system/kill-switch`);
      assert.match(ksRes.headers.get('cache-control') || '', /public.*s-maxage=/);

      const symRes = await fetch(`${base}/api/groww/symbols?q=REL`);
      assert.match(symRes.headers.get('cache-control') || '', /public.*s-maxage=3600/);

      const biasRes = await fetch(`${base}/api/bias`);
      assert.match(biasRes.headers.get('cache-control') || '', /public.*s-maxage=/);

      const scanRes = await fetch(`${base}/api/scanner/4h-1h?compact=1`);
      assert.match(scanRes.headers.get('cache-control') || '', /private.*max-age=/);
      const scanJson = await scanRes.json();
      assert.equal(scanJson.compact, true);
      assert.equal(scanJson.entryLedger, undefined);
      assert.equal(scanJson.newEntries, undefined);
      assert.equal(scanJson.latestEntryBatch, undefined);
      assert.equal(scanJson.rule1Matches, undefined);
      assert.equal(scanJson.rule2Matches, undefined);
      assert.equal(scanJson.finalMatches[0].symbol, 'TCS');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

