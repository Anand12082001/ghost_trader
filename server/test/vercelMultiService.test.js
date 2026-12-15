import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createApp } from '../src/app.js';
import { isOriginAllowed, normalizeOriginUrl } from '../src/config/env.js';
import { createSessionStore } from '../src/services/sessionStore.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');
const serverDir = path.resolve(__dirname, '..');

test('Vercel Multi-Service config routes /api/* -> ghost-trader-official and /* -> client', async () => {
  const raw = await fs.readFile(path.join(repoRoot, 'vercel.json'), 'utf8');
  const cfg = JSON.parse(raw);

  assert.equal(cfg.$schema, 'https://openapi.vercel.sh/vercel.json');
  assert.equal(cfg.services.client.root, 'client');
  assert.equal(cfg.services.client.framework, 'vite');
  assert.equal(cfg.services['ghost-trader-official'].root, 'server');
  assert.equal(cfg.services['ghost-trader-official'].framework, 'express');
  assert.equal(cfg.services['ghost-trader-official'].entrypoint, 'src/index.js');

  // Top-level rewrites must match /api/* before the SPA catch-all /*
  assert.equal(cfg.rewrites[0].source, '/api/(.*)');
  assert.deepEqual(cfg.rewrites[0].destination, { service: 'ghost-trader-official' });
  assert.equal(cfg.rewrites[1].source, '/(.*)');
  assert.deepEqual(cfg.rewrites[1].destination, { service: 'client' });

  // No top-level build/runtime keys in services mode
  for (const forbiddenTopKey of ['functions', 'installCommand', 'buildCommand', 'outputDirectory', 'framework']) {
    assert.equal(cfg[forbiddenTopKey], undefined, `Top-level "${forbiddenTopKey}" is invalid in services mode`);
  }

  assert.equal(cfg.schedules?.['nse-open-915']?.schedule, '15 9 * * 1-5');
  assert.equal(cfg.schedules?.['nse-open-915']?.timezone, 'Asia/Kolkata');
  assert.equal(cfg.schedules?.['nse-open-915']?.path, '/api/cron/tick');
  assert.equal(cfg.schedules?.['nse-open-915']?.requestMethod, 'GET');

  assert.equal(cfg.schedules?.['nse-market-tick']?.path, '/api/cron/tick');
  assert.equal(cfg.schedules?.['nse-market-tick']?.timezone, 'Asia/Kolkata');
  assert.equal(cfg.schedules?.['nse-market-tick']?.requestMethod, 'GET');
  assert.equal(cfg.crons, undefined);
});

test('CORS and sessionStore support Vercel preview origins & stateless cold-start hydration', () => {
  assert.equal(normalizeOriginUrl('ghost-trader.vercel.app'), 'https://ghost-trader.vercel.app');

  const allowed = ['https://ghost-trader.vercel.app', 'https://ghost-trader-console.netlify.app'];
  assert.equal(isOriginAllowed('https://ghost-trader.vercel.app', allowed), true);
  assert.equal(isOriginAllowed('https://ghost-trader-git-main-anand.vercel.app', allowed), true);
  assert.equal(isOriginAllowed('https://unrelated-app.vercel.app', allowed), false);
  assert.equal(isOriginAllowed('https://deploy-preview-42--ghost-trader-console.netlify.app', allowed), true);

  const sourceStore = createSessionStore({ mode: 'totp', apiKey: 'key1', apiSecret: 'sec1' });
  sourceStore.setActiveSession({
    mode: 'totp',
    apiKey: 'key1',
    apiSecret: 'sec1',
    accessToken: 'tok_live_123456',
    sessionMeta: { sessionName: 'Vercel Session' },
  });
  const saved = sourceStore.exportSession();

  const coldStore = createSessionStore({});
  assert.equal(coldStore.getAccessToken(), '');
  assert.equal(coldStore.hydrateSession(saved), true);
  assert.equal(coldStore.getAccessToken(), 'tok_live_123456');
  assert.equal(coldStore.getPublicStatus().session?.sessionName, 'Vercel Session');
});

test('/api/cron/tick enforces CRON_SECRET bearer authentication', async () => {
  const prevSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test_vercel_cron_secret_99';

  const app = createApp({ enforceClientAuth: true });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const unauth = await fetch(`http://127.0.0.1:${port}/api/cron/tick`);
    assert.equal(unauth.status, 401);

    const wrong = await fetch(`http://127.0.0.1:${port}/api/cron/tick`, {
      headers: { Authorization: 'Bearer wrong_secret' },
    });
    assert.equal(wrong.status, 401);
  } finally {
    server.close();
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
  }
});

test('Serverless VERCEL=1 import exports Express handler cleanly without listening on a port', async () => {
  const script = `
    import app from './src/index.js';
    import http from 'node:http';
    if (typeof app !== 'function') throw new Error('Expected Express app default export');
    const srv = http.createServer(app);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();
    const res = await fetch('http://127.0.0.1:' + port + '/api/health');
    const body = await res.json();
    srv.close();
    console.log(JSON.stringify({ status: res.status, platform: body.platform, release: body.release, ok: body.ok }));
  `;

  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: serverDir,
    env: {
      ...process.env,
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      MONGO_URI: '',
      MONGODB_URI: '',
      GROWW_API_KEY: '',
      GROWW_API_SECRET: '',
      GROWW_ACCESS_TOKEN: '',
    },
    timeout: 15000,
  });

  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.status, 200);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.platform, 'vercel');
  assert.equal(parsed.release, 'myview-v2');
});

