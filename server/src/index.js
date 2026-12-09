import { createApp } from './app.js';
import { config } from './config/env.js';
import { createClientAuthService } from './services/clientAuthService.js';
import { startExclusiveNiftyScheduler } from './services/exclusiveNiftyService.js';
import { exchangeAccessToken } from './services/growwClient.js';
import { startGannAutoScheduler } from './services/gannSq9Service.js';
import { startDailyHistoryScheduler } from './services/historyService.js';
import { createLiveMomentumMonitor } from './services/liveMomentumMonitorService.js';
import { mongoStore } from './services/mongoStore.js';
import { sessionStore } from './services/sessionStore.js';
import { getBuySellBias } from './services/sheetBiasService.js';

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

const historyScheduler = startDailyHistoryScheduler({
  captureFn: () =>
    getBuySellBias({
      refresh: true,
      force: true,
      accessToken: sessionStore.getAccessToken(),
    }),
  startupDelayMs: 6_000,
  intervalMs: 180_000,
});

const momentumMonitor = createLiveMomentumMonitor({
  store: sessionStore,
  startupDelayMs: 120_000,
  checkIntervalMs: 180_000,
  fetchConcurrency: 4,
});
momentumMonitor.start();

const gannScheduler = startGannAutoScheduler({
  getAccessToken: () => sessionStore.getAccessToken(),
  startupDelayMs: 35_000,
  intervalMs: 180_000,
});

startExclusiveNiftyScheduler({
  getAccessToken: () => sessionStore.getAccessToken(),
  startupDelayMs: 85_000,
  intervalMs: 180_000,
});

const clientAuthService = createClientAuthService();

const app = createApp({
  historyScheduler,
  momentumMonitor,
  gannScheduler,
  clientAuthService,
  enforceClientAuth: true,
});

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`[Ghost Trader API] listening on http://0.0.0.0:${config.port}`);
});
// Match Render's reverse proxy idle connection timeout (>60s) to prevent HTTP 502 Bad Gateway races
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;
server.requestTimeout = 60_000;
