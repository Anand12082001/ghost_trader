import { createApp } from './app.js';
import { config } from './config/env.js';
import { createClientAuthService } from './services/clientAuthService.js';
import { startDailyHistoryScheduler } from './services/historyService.js';
import { createLiveMomentumMonitor } from './services/liveMomentumMonitorService.js';
import { sessionStore } from './services/sessionStore.js';
import { getBuySellBias } from './services/sheetBiasService.js';

const historyScheduler = startDailyHistoryScheduler({
  captureFn: () =>
    getBuySellBias({
      refresh: true,
      force: true,
      accessToken: sessionStore.getAccessToken(),
    }),
});

const momentumMonitor = createLiveMomentumMonitor({ store: sessionStore });
momentumMonitor.start();

const clientAuthService = createClientAuthService();

const app = createApp({
  historyScheduler,
  momentumMonitor,
  clientAuthService,
  enforceClientAuth: true,
});

app.listen(config.port, () => {
  console.log(`[Ghost Trader API] listening on http://localhost:${config.port}`);
});
