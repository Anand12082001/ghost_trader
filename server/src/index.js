import express from 'express';
import { createApp } from './app.js';
import { config } from './config/env.js';
import { createClientAuthService } from './services/clientAuthService.js';
import { startExclusiveNiftyScheduler } from './services/exclusiveNiftyService.js';
import { startMarketOpenOrchestrator } from './services/marketOpenScheduler.js';
import { getIndicesOiPredictions } from './services/optionChainService.js';
import {
  startScannerAutoScheduler,
  startScanner2AutoScheduler,
} from './services/scannerService.js';
import { getDailyTipsReport } from './services/tipsTrackerService.js';
import { exchangeAccessToken } from './services/growwClient.js';
import { startGannAutoScheduler } from './services/gannSq9Service.js';
import { startDailyHistoryScheduler } from './services/historyService.js';
import { createLiveMomentumMonitor } from './services/liveMomentumMonitorService.js';
import { mongoStore } from './services/mongoStore.js';
import { sessionStore } from './services/sessionStore.js';
import { getBuySellBias } from './services/sheetBiasService.js';

const isServerlessRuntime = Boolean(
  process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.NOW_REGION ||
    process.env.AWS_LAMBDA_FUNCTION_NAME
);

let mongoHydratePromise = null;
let externalAuthPromise = null;

async function ensureServerlessInitialized({ skipExternalAuth = false } = {}) {
  if (!mongoHydratePromise) {
    mongoHydratePromise = (async () => {
      if (!mongoStore.isConfigured()) return;
      const status = await mongoStore.verifyConnection().catch(() => null);
      if (status?.connected && !sessionStore.getAccessToken()) {
        const savedSession = await mongoStore.readStateDoc('groww_active_session').catch(() => null);
        if (savedSession && typeof sessionStore.hydrateSession === 'function') {
          sessionStore.hydrateSession(savedSession);
        }
      }
    })().catch(() => {});
  }
  await mongoHydratePromise;

  if (
    !skipExternalAuth &&
    !externalAuthPromise &&
    !sessionStore.getAccessToken() &&
    config.initialAuth.apiKey &&
    config.initialAuth.apiSecret &&
    config.initialAuth.mode === 'approval'
  ) {
    externalAuthPromise = (async () => {
      try {
        const exchanged = await exchangeAccessToken({
          mode: config.initialAuth.mode,
          apiKey: config.initialAuth.apiKey,
          apiSecret: config.initialAuth.apiSecret,
        });
        const token = exchanged.token || exchanged.accessToken;
        if (token) {
          sessionStore.setActiveSession({
            mode: config.initialAuth.mode,
            apiKey: config.initialAuth.apiKey,
            apiSecret: config.initialAuth.apiSecret,
            accessToken: token,
            sessionMeta: exchanged,
          });
          if (mongoStore.isConfigured() && typeof sessionStore.exportSession === 'function') {
            await mongoStore.writeStateDoc('groww_active_session', sessionStore.exportSession()).catch(() => {});
          }
        }
      } catch (err) {
        sessionStore.setLastError(err?.message || 'Initial MONEY API auto-connect failed');
      }
    })();
  }

  if (!skipExternalAuth && externalAuthPromise) {
    await externalAuthPromise;
  }
}

const historyScheduler = isServerlessRuntime
  ? null
  : startDailyHistoryScheduler({
      captureFn: () =>
        getBuySellBias({
          refresh: true,
          force: true,
          accessToken: sessionStore.getAccessToken(),
        }),
      startupDelayMs: 6_000,
      intervalMs: 180_000,
    });

const momentumMonitor = isServerlessRuntime
  ? null
  : createLiveMomentumMonitor({
      store: sessionStore,
      startupDelayMs: 120_000,
      checkIntervalMs: 180_000,
      fetchConcurrency: 4,
    });
momentumMonitor?.start();

const gannScheduler = isServerlessRuntime
  ? null
  : startGannAutoScheduler({
      getAccessToken: () => sessionStore.getAccessToken(),
      stocksScanPaused: config.features.gannNifty500Paused,
      startupDelayMs: 12_000,
      intervalMs: 180_000,
    });

const exclusiveScheduler = isServerlessRuntime
  ? null
  : startExclusiveNiftyScheduler({
      getAccessToken: () => sessionStore.getAccessToken(),
      paused: config.features.exclusiveNiftyPaused,
      startupDelayMs: 45_000,
      intervalMs: 180_000,
    });

const scanner1Scheduler = isServerlessRuntime
  ? null
  : startScannerAutoScheduler({
      preset: '1h_15m',
      getAccessToken: () => sessionStore.getAccessToken(),
      includeMcx: config.features.scannerIncludeMcx,
      startupDelayMs: 20_000,
      intervalMs: 180_000,
    });

const scanner2Scheduler = isServerlessRuntime
  ? null
  : startScanner2AutoScheduler({
      getAccessToken: () => sessionStore.getAccessToken(),
      includeMcx: config.features.scannerIncludeMcx,
      startupDelayMs: 30_000,
      intervalMs: 180_000,
    });

// Exact 09:15:02 AM IST weekday Market-Open Orchestrator: launches ALL active engines together at market open
const marketOpenScheduler = isServerlessRuntime
  ? null
  : startMarketOpenOrchestrator({
      bootOpenDelayMs: 3_000,
      tasks: [
        {
          name: 'excelNifty50Bias',
          run: () => historyScheduler?.tick({ forceOpenCapture: true }),
        },
        {
          // Respects stocksScanPaused (runs Index Options while Gann NIFTY 500 stocks scan is paused)
          name: 'gannSq9',
          run: () => gannScheduler?.tick({ forceOpen: true }),
        },
        ...(!config.features.exclusiveNiftyPaused
          ? [
              {
                name: 'exclusiveNifty',
                run: () => exclusiveScheduler?.tick({ forceOpen: true }),
              },
            ]
          : []),
        {
          name: 'scanner1_1h_15m',
          run: () => scanner1Scheduler?.tick({ forceOpen: true }),
        },
        {
          name: 'scanner2_4h_1h_excel',
          run: () => scanner2Scheduler?.tick({ forceOpen: true }),
        },
        {
          name: 'momentumRadar',
          run: () => momentumMonitor?.triggerNow({ isWarmup: false }),
        },
        {
          name: 'tipsReport',
          run: () =>
            getDailyTipsReport({
              refresh: true,
              accessToken: sessionStore.getAccessToken(),
            }),
        },
        {
          name: 'oiPredictions',
          run: () =>
            getIndicesOiPredictions({
              force: true,
              accessToken: sessionStore.getAccessToken(),
            }),
        },
      ],
    });

const clientAuthService = createClientAuthService();

const coreApp = createApp({
  historyScheduler,
  momentumMonitor,
  gannScheduler,
  marketOpenScheduler,
  clientAuthService,
  enforceClientAuth: true,
  gannNifty500Paused: config.features.gannNifty500Paused,
  exclusiveNiftyPaused: config.features.exclusiveNiftyPaused,
  scannerIncludeMcx: config.features.scannerIncludeMcx,
});

function buildServerlessApp() {
  const entry = express();
  entry.set('trust proxy', 1);
  entry.use('/api', (req, _res, next) => {
    if (req.method === 'OPTIONS') return next();
    const isHealth = req.path === '/health';
    return ensureServerlessInitialized({ skipExternalAuth: isHealth })
      .then(() => next())
      .catch(() => next());
  });
  entry.use(coreApp);
  return entry;
}

const app = isServerlessRuntime ? buildServerlessApp() : coreApp;

if (!isServerlessRuntime) {
  if (mongoStore.isConfigured()) {
    mongoStore.verifyConnection().then((status) => {
      if (status.connected) {
        console.log(`[Ghost Trader MongoDB] Connected to "${status.dbName}" (${status.host})`);
      } else {
        console.warn(`[Ghost Trader MongoDB] Connection warning (${status.host}): ${status.error}`);
      }
    });
  }

  if (!sessionStore.getAccessToken() && config.initialAuth.apiKey && config.initialAuth.apiSecret) {
    exchangeAccessToken({
      mode: config.initialAuth.mode || 'approval',
      apiKey: config.initialAuth.apiKey,
      apiSecret: config.initialAuth.apiSecret,
    })
      .then((exchanged) => {
        const token = exchanged.token || exchanged.accessToken;
        if (token) {
          sessionStore.setActiveSession({
            mode: config.initialAuth.mode || 'approval',
            apiKey: config.initialAuth.apiKey,
            apiSecret: config.initialAuth.apiSecret,
            accessToken: token,
            sessionMeta: exchanged,
          });
          console.log(
            `[Ghost Trader MONEY API] Auto-connected (${config.initialAuth.mode}, session: ${exchanged.sessionName || 'active'})`
          );
        }
      })
      .catch((err) => {
        sessionStore.setLastError(err?.message || 'Initial MONEY API auto-connect failed');
        console.warn(`[Ghost Trader MONEY API] Auto-connect warning: ${err.message}`);
      });
  }

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`[Ghost Trader API] listening on http://0.0.0.0:${config.port}`);
  });
  // Keep idle socket timeout safely above reverse-proxy keepalive thresholds
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  server.requestTimeout = 60_000;
}

export { app };
export default app;
