import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createMongoStore } from '../src/services/mongoStore.js';

test('mongoStore trips cooldown on connected-socket timeout and recovers cleanly after cooldown without 8s loops', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-mongo-cb-'));
  try {
    const filePath = path.join(tmpDir, 'sample-state.json');
    await fs.writeFile(filePath, JSON.stringify({ ok: true, source: 'disk' }), 'utf8');

    let connectCount = 0;
    let closeCount = 0;
    let shouldFailOp = false;

    const store = createMongoStore({
      uri: 'mongodb+srv://user:pass@cluster0.example.mongodb.net/?retryWrites=true&w=majority',
      dbName: 'ghost_trader_test',
      dataDir: tmpDir,
      retryCooldownMs: 80,
      clientFactory: () => ({
        async connect() {
          connectCount += 1;
        },
        async close() {
          closeCount += 1;
        },
        db() {
          return {
            async command() {
              return { ok: 1 };
            },
            collection() {
              return {
                async createIndex() {},
                async findOne() {
                  if (shouldFailOp) {
                    const err = new Error("Socket 'secureConnect' timed out after 8000ms (connectTimeoutMS: 8000)");
                    err.name = 'MongoNetworkTimeoutError';
                    throw err;
                  }
                  return { data: { ok: true, source: 'mongo' } };
                },
                async updateOne() {},
              };
            },
          };
        },
      }),
    });

    // 1) Initial read succeeds from mocked Mongo
    const initial = await store.readJsonWithFallback(filePath, 'sample-state');
    assert.equal(initial.source, 'mongo');
    assert.equal(connectCount, 1);

    // 2) Socket timeout occurs while connected -> falls back to disk & trips cooldown + closes stale client
    shouldFailOp = true;
    const afterTimeout = await store.readJsonWithFallback(filePath, 'sample-state');
    assert.equal(afterTimeout.source, 'disk');
    assert.equal(closeCount, 1);
    assert.equal(store.getCachedStatus().connected, false);

    // 3) Next read during cooldown fails fast to disk without touching broken socket or calling connect again
    const duringCooldown = await store.readJsonWithFallback(filePath, 'sample-state');
    assert.equal(duringCooldown.source, 'disk');
    assert.equal(connectCount, 1);

    // 4) After cooldown expires and Mongo recovers, store reconnects cleanly
    await new Promise((r) => setTimeout(r, 110));
    shouldFailOp = false;
    const recovered = await store.readJsonWithFallback(filePath, 'sample-state');
    assert.equal(recovered.source, 'mongo');
    assert.equal(connectCount, 2);
    assert.equal(store.getCachedStatus().connected, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

