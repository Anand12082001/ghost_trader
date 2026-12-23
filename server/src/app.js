import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { config, isOriginAllowed } from './config/env.js';
import { createGrowwRouter } from './routes/growwRoutes.js';
import { GrowwApiError } from './services/growwClient.js';
import { sessionStore } from './services/sessionStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp({
  store = sessionStore,
  fetchImpl = fetch,
  sheetOptions = {},
  historyScheduler = null,
  momentumMonitor = null,
  gannScheduler = null,
  marketOpenScheduler = null,
  killSwitchService = null,
  clientAuthService = null,
  accountCallbackService = null,
  adminNotificationService = null,
  enforceClientAuth = false,
  gannNifty500Paused = false,
  exclusiveNiftyPaused = false,
  scannerIncludeMcx = config.features?.scannerIncludeMcx ?? false,
} = {}) {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = config.clientOrigins?.length
    ? config.clientOrigins
    : [String(config.clientOrigin || 'http://localhost:5173').replace(/\/+$/, '')];

  app.use(
    cors({
      origin(origin, callback) {
        if (isOriginAllowed(origin, allowedOrigins)) {
          return callback(null, true);
        }
        const corsErr = new Error(`Origin ${origin} not allowed by CORS`);
        corsErr.statusCode = 403;
        corsErr.code = 'CORS_NOT_ALLOWED';
        return callback(corsErr);
      },
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));

  app.use(
    '/api',
    createGrowwRouter({
      store,
      fetchImpl,
      sheetOptions,
      historyScheduler,
      momentumMonitor,
      gannScheduler,
      marketOpenScheduler,
      killSwitchService,
      clientAuthService,
      accountCallbackService,
      adminNotificationService,
      enforceClientAuth,
      gannNifty500Paused,
      exclusiveNiftyPaused,
      scannerIncludeMcx,
    })
  );

  if (!config.vercel?.isVercel) {
    const clientDist = path.resolve(__dirname, '../../client/dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get(/^(?!\/api).*/, (_req, res) => {
        res.sendFile(path.join(clientDist, 'index.html'));
      });
    }
  }

  app.use((err, _req, res, _next) => {
    const statusCode = err instanceof GrowwApiError ? err.statusCode : err.statusCode || 500;
    res.status(statusCode).json({
      status: 'ERROR',
      code: err.code || 'INTERNAL_ERROR',
      message: err.message || 'Unexpected server error',
      raw: err.raw || null,
      authStatus: store.getPublicStatus(),
    });
  });

  return app;
}

