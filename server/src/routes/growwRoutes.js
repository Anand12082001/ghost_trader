import path from 'node:path';
import express from 'express';
import { config } from '../config/env.js';
import { NIFTY_500_SYMBOLS } from '../config/nifty500Universe.js';
import { createBoundedCache } from '../services/boundedCache.js';
import {
  GrowwApiError,
  exchangeAccessToken,
  fetchDashboardSnapshot,
  fetchHistoricalCandles,
  fetchLtp,
  fetchOhlc,
  fetchOrderDetail,
  fetchOrderTrades,
  fetchQuote,
} from '../services/growwClient.js';
import {
  dedupeAndSortCandles,
  fetchPublicMarketChart,
  fetchPublicTick,
  fetchPublicWatchlist,
  parseWatchlistSpec,
} from '../services/publicMarketFeed.js';
import {
  DEFAULT_HISTORY_FILE,
  deleteAllBiasHistory,
  deleteBiasHistoryRecord,
  getIstClock,
  readBiasHistory,
  upsertDailyHistory,
} from '../services/historyService.js';
import {
  DEFAULT_OI_FILE,
  getIndicesOiPredictions,
} from '../services/optionChainService.js';
import { analyzeChatQuery } from '../services/marketChatbotService.js';
import {
  DEFAULT_SCANNER_1D_4H_FILE,
  DEFAULT_SCANNER_4H_1H_FILE,
  DEFAULT_SCANNER_FILE,
  formatScannerHttpPayload,
  readSavedScannerSnapshot,
  resolveScannerPreset,
  run1d4hSupertrendScanner,
  run4h1hSupertrendScanner,
  runNifty50SupertrendScanner,
} from '../services/scannerService.js';
import {
  getScanner2DailyExcelExport,
  getScanner2MasterExcelExport,
  listScanner2DailyExports,
} from '../services/scanner2ExcelService.js';
import {
  DEFAULT_TIPS_REPORT_FILE,
  deleteAllTipsReports,
  deleteTipsReportByDate,
  getDailyTipsReport,
  getMyViewAuditAndCalibration,
  readTrackerStore,
} from '../services/tipsTrackerService.js';
import {
  EDUCATIONAL_COMPLIANCE_DISCLAIMER,
  calculateClientPositionSize,
  dispatchTelegramText,
} from '../services/telegramAlertService.js';
import { getNiftyHedgingSuggestion } from '../services/niftyHedgeService.js';
import {
  analyzeCustomOptionStrategy,
  getStrategyBuilderChain,
} from '../services/strategyBuilderService.js';
import { createLiveMomentumMonitor } from '../services/liveMomentumMonitorService.js';
import {
  DEFAULT_GANN_FILE,
  DEFAULT_GANN_INDEX_FILE,
  DEFAULT_GANN_INDEX_STATE_FILE,
  DEFAULT_GANN_STATE_FILE,
  buildPausedGannNifty500Payload,
  calculateGannSquareOf9,
  resetGannSessionState,
  scanIndexOptionsGannEntries,
  scanNifty500GannEntries,
} from '../services/gannSq9Service.js';
import { isNseMarketOpen } from '../services/historyService.js';
import { getSampleCandles, getSampleDashboard, getSampleQuote } from '../services/sampleData.js';
import { sessionStore } from '../services/sessionStore.js';
import {
  DEFAULT_LIVE_BIAS_FILE,
  composeWeightedNiftyBias,
  extractBuySellBias,
  getBuySellBias,
  loadSavedSheetData,
  saveManualBias,
  saveSheetData,
  syncSheetData,
} from '../services/sheetBiasService.js';
import { inspectGrowwToken } from '../utils/jwtInspect.js';
import {
  clearClientSessionCookie,
  createClientAuthService,
  extractClientTokenFromReq,
  setClientSessionCookie,
} from '../services/clientAuthService.js';
import {
  DEFAULT_ACCOUNT_CALLBACKS_FILE,
  createAccountCallbackService,
} from '../services/accountCallbackService.js';
import {
  DEFAULT_NOTIFICATIONS_FILE,
  createAdminNotificationService,
} from '../services/adminNotificationService.js';
import {
  DEFAULT_EXCLUSIVE_NIFTY_FILE,
  buildPausedExclusiveNiftyPayload,
  deleteExclusiveNiftyLogs,
  getExclusiveNiftySnapshot,
  resetExclusiveNiftyLedger,
} from '../services/exclusiveNiftyService.js';
import {
  DEFAULT_EXCLUSIVE_AUDIT_FILE,
  DEFAULT_EXCLUSIVE_OOS_FILE,
  evaluateOosCalibration,
  readExclusiveAuditStore,
  readOosDatabase,
} from '../services/exclusiveOosService.js';
import { docKeyFromFile, mongoStore } from '../services/mongoStore.js';

export function createGrowwRouter({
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
  const router = express.Router();
  const liveMonitor = momentumMonitor || createLiveMomentumMonitor({ store, fetchImpl });
  const clientAuth = clientAuthService || createClientAuthService();
  const derivedCallbackFile =
    sheetOptions.accountCallbacksFile ||
    (sheetOptions.dataFile
      ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'account-callbacks.json')
      : DEFAULT_ACCOUNT_CALLBACKS_FILE);
  const accountCallbacks =
    accountCallbackService ||
    createAccountCallbackService({
      dataFile: derivedCallbackFile,
      clientAuthService: clientAuth,
    });
  const derivedNotificationsFile =
    sheetOptions.notificationsFile ||
    (sheetOptions.dataFile
      ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'notifications.json')
      : DEFAULT_NOTIFICATIONS_FILE);
  const adminNotifications =
    adminNotificationService ||
    createAdminNotificationService({
      dataFile: derivedNotificationsFile,
    });

  router.use(async (req, _res, next) => {
    try {
      const tok = extractClientTokenFromReq(req);
      req.clientUser = tok ? await clientAuth.authenticateToken(tok) : null;
      next();
    } catch (err) {
      next(err);
    }
  });

  function isCronAuthorized(req) {
    const cronSecret = String(process.env.CRON_SECRET || config.vercel?.cronSecret || '').trim();
    const authHeader = String(req?.headers?.authorization || '');
    if (cronSecret) {
      return authHeader === `Bearer ${cronSecret}`;
    }
    if (req.clientUser?.role === 'admin') return true;
    const ua = String(req?.headers?.['user-agent'] || '');
    return ua.startsWith('vercel-cron/') || !enforceClientAuth;
  }

  if (enforceClientAuth) {
    router.use((req, res, next) => {
      const p = req.path;
      const isPublic =
        p === '/health' ||
        p === '/system/kill-switch' ||
        p === '/auth/status' ||
        p.startsWith('/client-auth/') ||
        p.startsWith('/account-opening/') ||
        (req.method === 'GET' && p === '/cron/tick' && isCronAuthorized(req)) ||
        (req.method === 'GET' && (p === '/groww/watchlist' || p === '/bias'));

      if (isPublic || req.clientUser) {
        return next();
      }
      return res.status(401).json({
        status: 'ERROR',
        code: 'CLIENT_AUTH_REQUIRED',
        message: 'Please log in or sign up to access Ghost Trader services.',
      });
    });
  }

  router.get('/client-auth/me', async (req, res, next) => {
    try {
      const mailStatus = await clientAuth.getMailStatus();
      res.json({
        authenticated: Boolean(req.clientUser),
        user: req.clientUser || null,
        smtpConfigured: mailStatus.configured,
        mailProvider: mailStatus.provider,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/client-auth/status', async (req, res, next) => {
    try {
      const mailStatus = await clientAuth.getMailStatus();
      res.json({
        authenticated: Boolean(req.clientUser),
        user: req.clientUser || null,
        smtpConfigured: mailStatus.configured,
        mailProvider: mailStatus.provider,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/client-auth/signup/send-otp', async (req, res, next) => {
    try {
      const result = await clientAuth.sendSignupOtp(req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/client-auth/signup/verify', async (req, res, next) => {
    try {
      const result = await clientAuth.verifySignupOtp(req.body || {});
      setClientSessionCookie(res, result.token, undefined, req);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/client-auth/login', async (req, res, next) => {
    try {
      const result = await clientAuth.login(req.body || {});
      setClientSessionCookie(res, result.token, undefined, req);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/client-auth/forgot/send-otp', async (req, res, next) => {
    try {
      const result = await clientAuth.sendForgotPasswordOtp(req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/client-auth/forgot/reset', async (req, res, next) => {
    try {
      const result = await clientAuth.resetPasswordWithOtp(req.body || {});
      if (result.token) setClientSessionCookie(res, result.token, undefined, req);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/client-auth/logout', async (req, res, next) => {
    try {
      if (req.clientUser && req.clientUser.role !== 'admin' && typeof clientAuth.recordLogout === 'function') {
        await clientAuth.recordLogout(req.clientUser.id);
      }
      clearClientSessionCookie(res, req);
      res.json({ ok: true, message: 'Signed out successfully.' });
    } catch (err) {
      next(err);
    }
  });

  function requireAdmin(req, res, next) {
    if (!req.clientUser || req.clientUser.role !== 'admin') {
      return res.status(403).json({
        status: 'ERROR',
        code: 'ADMIN_REQUIRED',
        message: 'Administrator login required to access Admin Panel.',
      });
    }
    return next();
  }

  function requireWebsiteActive(_req, res, next) {
    if (!killSwitchService || !killSwitchService.isKilled()) {
      return next();
    }
    const status = killSwitchService.getStatus();
    return res.status(503).json({
      ok: false,
      status: 'PAUSED',
      killed: true,
      pausedByKillSwitch: true,
      code: 'MASTER_KILL_SWITCH_ACTIVE',
      message: status.reasonLabel || 'Website live feeds are currently paused by Master Kill Switch.',
      killSwitch: status,
    });
  }

  function setSmartCache(res, { isPublic = false, maxAge = 0, sMaxAge = 0, swr = 0, bypass = false } = {}) {
    if (bypass || (maxAge <= 0 && sMaxAge <= 0)) {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      return;
    }
    if (isPublic) {
      const parts = ['public', `max-age=${Math.max(0, maxAge)}`];
      if (sMaxAge > 0) parts.push(`s-maxage=${sMaxAge}`);
      if (swr > 0) parts.push(`stale-while-revalidate=${swr}`);
      res.set('Cache-Control', parts.join(', '));
      return;
    }
    const parts = ['private', `max-age=${Math.max(0, maxAge)}`];
    if (swr > 0) parts.push(`stale-while-revalidate=${swr}`);
    res.set('Cache-Control', parts.join(', '));
  }

  router.get('/system/kill-switch', (_req, res) => {
    setSmartCache(res, { isPublic: true, maxAge: 20, sMaxAge: 30, swr: 60 });
    if (!killSwitchService) {
      return res.json({
        enabled: false,
        mode: 'AUTO',
        killed: false,
        running: true,
        reason: 'DISABLED',
        reasonLabel: 'Master Kill Switch not attached',
        scopes: {
          scanners: true,
          niftyBias: true,
          watchlist: true,
          notifications: true,
          liveRadar: true,
        },
      });
    }
    return res.json(killSwitchService.getStatus());
  });

  router.get('/admin/kill-switch', requireAdmin, (_req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!killSwitchService) {
      return res.status(503).json({
        status: 'ERROR',
        code: 'KILL_SWITCH_UNAVAILABLE',
        message: 'Master Kill Switch service is not enabled on this server instance.',
      });
    }
    return res.json(killSwitchService.getAdminStatus());
  });

  router.post('/admin/kill-switch', requireAdmin, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (!killSwitchService) {
        return res.status(503).json({
          status: 'ERROR',
          code: 'KILL_SWITCH_UNAVAILABLE',
          message: 'Master Kill Switch service is not enabled on this server instance.',
        });
      }
      const actor = req.clientUser?.email || req.clientUser?.name || 'admin';
      const status = await killSwitchService.applyAction({
        action: req.body?.action,
        mode: req.body?.mode,
        note: req.body?.note,
        actor,
      });
      return res.json({
        ok: true,
        killSwitch: killSwitchService.getAdminStatus(),
        status,
      });
    } catch (err) {
      return next(err);
    }
  });

  function redactManualBiasForViewer(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    if (!payload.weights || typeof payload.weights !== 'object') return payload;
    const { manual: _removedManual, ...cleanWeights } = payload.weights;
    return {
      ...payload,
      weights: cleanWeights,
    };
  }

  router.get('/admin/clients', requireAdmin, async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const result = await clientAuth.listClients();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/admin/mail-config', requireAdmin, async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const status = await clientAuth.getMailStatus();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  router.post('/admin/mail-config', requireAdmin, async (req, res, next) => {
    try {
      const result = await clientAuth.saveAndVerifyGmailConfig(req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/admin/mail-test', requireAdmin, async (req, res, next) => {
    try {
      const result = await clientAuth.sendTestMail(req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/admin/mail-config', requireAdmin, async (_req, res, next) => {
    try {
      const result = await clientAuth.clearGmailConfig();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Public Free Trading Account Opening Link Config & Callback Request Submission
  router.get('/account-opening/config', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const result = await accountCallbacks.getPublicConfig();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/account-opening/callback', async (req, res, next) => {
    try {
      const result = await accountCallbacks.submitRequest(req.body || {}, req.clientUser || null);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Admin Free Trading Account Callback Queue & Partner URL Controls
  router.get('/admin/account-callbacks', requireAdmin, async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const result = await accountCallbacks.listRequests();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/admin/account-callbacks/:id', requireAdmin, async (req, res, next) => {
    try {
      const result = await accountCallbacks.updateRequestStatus(req.params.id, req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/admin/account-callbacks/config', requireAdmin, async (req, res, next) => {
    try {
      const result = await accountCallbacks.updatePublicConfig(req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // User & Admin Notification Messaging Endpoints (always serve saved notifications when killed)
  router.get('/notifications', async (req, res, next) => {
    try {
      const viewer =
        req.clientUser || (enforceClientAuth ? null : { id: 'default', email: '', role: 'user' });
      const result = await adminNotifications.listNotificationsForUser(viewer);
      if (killSwitchService?.isKilled()) {
        setSmartCache(res, { isPublic: false, maxAge: 60, swr: 120 });
        return res.json({
          ...result,
          cachedSnapshot: true,
          pausedByKillSwitch: true,
          killSwitch: killSwitchService.getStatus(),
        });
      }
      setSmartCache(res, { isPublic: false, maxAge: 30, swr: 60 });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/admin/notifications', requireAdmin, async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const result = await adminNotifications.listAllAdminNotifications();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/admin/notifications', requireAdmin, async (req, res, next) => {
    try {
      const result = await adminNotifications.createNotification(req.body || {}, req.clientUser);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/admin/notifications/:id', requireAdmin, async (req, res, next) => {
    try {
      const result = await adminNotifications.deleteNotification(req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  function requireAccessToken(req, res, next) {
    const token = store.getAccessToken();
    if (!token) {
      return res.status(401).json({
        status: 'ERROR',
        code: 'NO_ACTIVE_SESSION',
        message:
          'No active MONEY Access Token. Connect with your TOTP Secret, 6-digit TOTP, API Key & Secret, or daily Access Token.',
        authStatus: store.getPublicStatus(),
      });
    }
    req.growwAccessToken = token;
    return next();
  }

  router.get('/health', async (req, res) => {
    const pingMongo = req.query?.pingMongo === '1' || req.query?.pingMongo === 'true';
    const mongo = pingMongo
      ? await mongoStore.verifyConnection()
      : mongoStore.getCachedStatus();
    const gann = gannScheduler ? await gannScheduler.getStatus().catch(() => null) : null;
    const marketOpenStatus = marketOpenScheduler ? marketOpenScheduler.getStatus() : null;
    const gitCommit = process.env.VERCEL_GIT_COMMIT_SHA || process.env.RENDER_GIT_COMMIT || '';
    res.json({
      ok: true,
      service: 'ghost-trader-api',
      platform: config.vercel?.isVercel ? 'vercel' : process.env.RENDER ? 'render' : 'node',
      release: 'myview-v2',
      ...(gitCommit ? { gitCommit } : {}),
      timestamp: new Date().toISOString(),
      connected: Boolean(store.getAccessToken()),
      mongo,
      pausedFeatures: {
        gannNifty500: Boolean(gannNifty500Paused),
        exclusiveNifty: Boolean(exclusiveNiftyPaused),
        scannerMcxRemoved: !scannerIncludeMcx,
      },
      ...(gann ? { gannScheduler: gann } : {}),
      ...(marketOpenStatus ? { marketOpenScheduler: marketOpenStatus } : {}),
      ...(killSwitchService ? { killSwitch: killSwitchService.getStatus() } : {}),
    });
  });

  router.get('/auth/status', (_req, res) => {
    res.json(store.getPublicStatus());
  });

  router.post('/auth/inspect-jwt', (req, res) => {
    const { token = '', secret = '' } = req.body || {};
    const tokenInfo = inspectGrowwToken(token);
    const duplicate = Boolean(token && secret && token.trim() === secret.trim());
    res.json({
      tokenInfo,
      duplicateKeyAndSecret: duplicate,
    });
  });

  router.post('/auth/connect', async (req, res, next) => {
    try {
      const current = store.getCredentials();
      const mode = req.body?.mode || current.mode || 'totp';
      const apiKey = req.body?.apiKey !== undefined ? req.body.apiKey : current.apiKey;
      const totpCode = req.body?.totpCode || '';
      let apiSecret = req.body?.apiSecret !== undefined ? req.body.apiSecret : current.apiSecret;
      if (totpCode && req.body?.apiSecret === undefined && apiSecret && apiSecret === apiKey) {
        apiSecret = '';
      }
      const accessToken =
        req.body?.accessToken !== undefined ? req.body.accessToken : current.directAccessToken;

      // Save provided credentials even if exchange fails so diagnostics reflect user's attempt
      store.setPendingCredentials({ mode, apiKey, apiSecret, accessToken });

      const session = await exchangeAccessToken({
        mode,
        apiKey,
        apiSecret,
        totpCode,
        accessToken,
        fetchImpl,
      });

      store.setActiveSession({
        mode,
        apiKey,
        apiSecret,
        accessToken: session.token || session.accessToken,
        sessionMeta: session,
      });

      if (mongoStore.isConfigured() && typeof store.exportSession === 'function') {
        mongoStore.writeStateDoc('groww_active_session', store.exportSession()).catch(() => {});
      }

      res.json({
        ok: true,
        message: 'Connected to MONEY Trade API successfully.',
        authStatus: store.getPublicStatus(),
      });
    } catch (err) {
      store.setLastError(err.message);
      next(err);
    }
  });

  router.post('/auth/disconnect', (_req, res) => {
    store.clearSession();
    if (mongoStore.isConfigured()) {
      mongoStore.writeStateDoc('groww_active_session', null).catch(() => {});
    }
    res.json({
      ok: true,
      message: 'Disconnected active MONEY session.',
      authStatus: store.getPublicStatus(),
    });
  });

  router.get('/groww/preview', (_req, res) => {
    res.json(getSampleDashboard());
  });

  router.get('/groww/preview/quote', (req, res) => {
    const symbol = req.query.tradingSymbol || 'RELIANCE';
    const exchange = req.query.exchange || 'NSE';
    const segment = req.query.segment || 'CASH';
    res.json(getSampleQuote(symbol, exchange, segment));
  });

  router.get('/groww/preview/historical', (req, res) => {
    const symbol = req.query.tradingSymbol || 'RELIANCE';
    const interval = req.query.intervalInMinutes || 15;
    res.json(getSampleCandles(symbol, interval));
  });

  router.get('/groww/dashboard', requireAccessToken, async (req, res, next) => {
    try {
      const snapshot = await fetchDashboardSnapshot(req.growwAccessToken, fetchImpl);
      res.json(snapshot);
    } catch (err) {
      next(err);
    }
  });

  router.get('/groww/market', requireWebsiteActive, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const tradingSymbol = String(req.query.tradingSymbol || 'RELIANCE').trim().toUpperCase();
      const exchange = String(req.query.exchange || 'NSE').toUpperCase();
      const segment = String(req.query.segment || 'CASH').toUpperCase();
      const intervalInMinutes = Number(req.query.intervalInMinutes || 15);
      const token = store.getAccessToken();

      const now = new Date();
      const lookbackDays = intervalInMinutes >= 1440 ? 180 : intervalInMinutes >= 60 ? 30 : 5;
      const defaultStart = new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000);
      const formatGrowwDate = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;

      let quotePayload = null;
      let candles = [];
      let quoteSource = null;
      let chartSource = null;
      let growwNotice = null;
      let staleFallback = false;

      if (token) {
        const [qS, cS] = await Promise.allSettled([
          fetchQuote(token, { exchange, segment, tradingSymbol }, fetchImpl),
          fetchHistoricalCandles(
            token,
            {
              exchange,
              segment,
              tradingSymbol,
              startTime: req.query.startTime || formatGrowwDate(defaultStart),
              endTime: req.query.endTime || formatGrowwDate(now),
              intervalInMinutes,
            },
            fetchImpl
          ),
        ]);

        if (qS.status === 'fulfilled' && qS.value?.payload) {
          quotePayload = qS.value.payload;
          quoteSource = 'groww';
        } else if (qS.status === 'rejected') {
          growwNotice = qS.reason?.message || 'MONEY quote unavailable';
        }

        if (cS.status === 'fulfilled' && Array.isArray(cS.value?.payload?.candles)) {
          candles = dedupeAndSortCandles(cS.value.payload.candles);
          chartSource = 'groww';
        } else if (cS.status === 'rejected' && !growwNotice) {
          growwNotice = cS.reason?.message || 'MONEY chart unavailable';
        }
      }

      if (!quotePayload || candles.length === 0) {
        try {
          const fallback = await fetchPublicMarketChart(
            { tradingSymbol, exchange, intervalInMinutes },
            fetchImpl
          );
          if (!quotePayload) {
            quotePayload = fallback.quote;
            quoteSource = 'public_fallback';
          }
          if (candles.length === 0) {
            candles = fallback.candles;
            chartSource = 'public_fallback';
          }
          staleFallback = Boolean(fallback.staleFallback);
        } catch (fbErr) {
          if (!quotePayload && candles.length === 0) {
            throw new GrowwApiError(
              growwNotice
                ? `MONEY API: ${growwNotice}. Fallback feed also failed: ${fbErr.message}`
                : fbErr.message,
              { statusCode: 502, code: 'MARKET_DATA_UNAVAILABLE' }
            );
          }
        }
      }

      res.json({
        isSamplePreview: false,
        symbol: tradingSymbol,
        exchange,
        segment,
        intervalInMinutes,
        quoteSource: quoteSource || 'public_fallback',
        chartSource: chartSource || 'public_fallback',
        staleFallback,
        fetchedAt: new Date().toISOString(),
        growwNotice:
          quoteSource === 'public_fallback' || chartSource === 'public_fallback'
            ? token
              ? `MONEY returned "${growwNotice || 'Access forbidden'}" (MONEY Free API plan restricts Live/Historical Market Data to paid plans). Live NSE/BSE prices are streaming from the public market feed.`
              : 'Streaming live NSE/BSE prices from the public market feed. Connect a paid MONEY Trading API plan for MONEY level-5 market depth.'
            : null,
        payload: quotePayload,
        candles,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/groww/tick', requireWebsiteActive, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const tradingSymbol = String(req.query.tradingSymbol || 'RELIANCE').trim().toUpperCase();
      const exchange = String(req.query.exchange || 'NSE').toUpperCase();
      const segment = String(req.query.segment || 'CASH').toUpperCase();
      const token = store.getAccessToken();
      const skipGrowwWatchlist =
        fetchImpl === fetch && growwWatchlistForbiddenUntil > Date.now();

      if (token && !skipGrowwWatchlist) {
        try {
          const q = await fetchQuote(token, { exchange, segment, tradingSymbol }, fetchImpl);
          if (q?.payload) {
            return res.json({
              symbol: tradingSymbol,
              exchange,
              segment,
              source: 'groww',
              fetchedAt: new Date().toISOString(),
              payload: q.payload,
              latestCandle: null,
            });
          }
        } catch {
          // Fall back cleanly to public live tick
        }
      }

      const tick = await fetchPublicTick({ tradingSymbol, exchange }, fetchImpl);
      return res.json({
        symbol: tradingSymbol,
        exchange,
        segment,
        source: 'public_fallback',
        fetchedAt: tick.fetchedAt,
        payload: tick.quote,
        latestCandle: tick.latestCandle,
      });
    } catch (err) {
      next(err);
    }
  });

  const watchlistCache = createBoundedCache({ maxEntries: 40, ttlMs: 60_000 });
  let growwWatchlistForbiddenUntil = 0;
  const DEFAULT_WATCHLIST_SYMBOLS = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'NIFTY'];
  const SEARCHABLE_INDEX_ITEMS = [
    { symbol: 'NIFTY', exchange: 'NSE', indexGroup: 'INDEX SPOT' },
    { symbol: 'BANKNIFTY', exchange: 'NSE', indexGroup: 'INDEX SPOT' },
    { symbol: 'SENSEX', exchange: 'BSE', indexGroup: 'INDEX SPOT' },
    { symbol: 'FINNIFTY', exchange: 'NSE', indexGroup: 'INDEX SPOT' },
  ];

  function normalizeUserWatchlist(rawList) {
    const arr = Array.isArray(rawList) ? rawList : [];
    const out = [];
    const seen = new Set();
    for (const entry of arr) {
      const parsed = parseWatchlistSpec(entry);
      if (!parsed || seen.has(parsed.symbol)) continue;
      seen.add(parsed.symbol);
      out.push(parsed.symbol);
      if (out.length >= 30) break;
    }
    return out;
  }

  router.get('/groww/symbols', (req, res) => {
    setSmartCache(res, { isPublic: true, maxAge: 300, sMaxAge: 3600, swr: 86400 });
    const q = String(req.query.q || '').trim().toUpperCase();
    const pool = [
      ...SEARCHABLE_INDEX_ITEMS,
      ...NIFTY_500_SYMBOLS.map((sym) => ({
        symbol: sym,
        exchange: 'NSE',
        indexGroup: 'EQUITY',
      })),
    ];

    if (!q) {
      return res.json({ items: pool.slice(0, 20) });
    }

    const exact = [];
    const prefix = [];
    const contains = [];
    for (const item of pool) {
      if (item.symbol === q) exact.push(item);
      else if (item.symbol.startsWith(q)) prefix.push(item);
      else if (item.symbol.includes(q)) contains.push(item);
    }
    return res.json({ items: [...exact, ...prefix, ...contains].slice(0, 15) });
  });

  router.get('/groww/user-watchlist', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const filePath = resolveGannFilePath(
        sheetOptions.userWatchlistFile,
        path.join(config.dataDir, 'user-watchlists.json'),
        'user-watchlists.json'
      );
      const saved = (await mongoStore.readJsonWithFallback(filePath, docKeyFromFile(filePath))) || {};
      const userKey = req.clientUser?.id || 'default';
      const symbols =
        Array.isArray(saved[userKey]) && saved[userKey].length > 0
          ? normalizeUserWatchlist(saved[userKey])
          : DEFAULT_WATCHLIST_SYMBOLS;
      res.json({ symbols });
    } catch (err) {
      next(err);
    }
  });

  router.put('/groww/user-watchlist', async (req, res, next) => {
    try {
      const filePath = resolveGannFilePath(
        sheetOptions.userWatchlistFile,
        path.join(config.dataDir, 'user-watchlists.json'),
        'user-watchlists.json'
      );
      const nextSymbols = normalizeUserWatchlist(req.body?.symbols);
      const saved = (await mongoStore.readJsonWithFallback(filePath, docKeyFromFile(filePath))) || {};
      const userKey = req.clientUser?.id || 'default';
      saved[userKey] = nextSymbols;
      await mongoStore.writeJsonAndSync(filePath, saved, docKeyFromFile(filePath));
      res.json({ ok: true, symbols: nextSymbols });
    } catch (err) {
      next(err);
    }
  });

  const resolveWatchlistSnapshotFile = () =>
    sheetOptions.watchlistSnapshotFile ||
    (sheetOptions.dataFile
      ? path.join(path.dirname(sheetOptions.dataFile), 'watchlist-snapshot.json')
      : path.join(config.dataDir, 'watchlist-snapshot.json'));

  async function saveWatchlistSnapshot(items = []) {
    if (!Array.isArray(items) || items.length === 0) return;
    const snapFile = resolveWatchlistSnapshotFile();
    try {
      const prev =
        (await mongoStore.readJsonWithFallback(snapFile, docKeyFromFile(snapFile)).catch(() => null)) ||
        {};
      const bySymbol = { ...(prev.bySymbol || {}) };
      for (const item of items) {
        if (item?.symbol) {
          bySymbol[String(item.symbol).toUpperCase()] = item;
        }
      }
      await mongoStore
        .writeJsonAndSync(
          snapFile,
          { updatedAt: new Date().toISOString(), bySymbol, items: Object.values(bySymbol) },
          docKeyFromFile(snapFile)
        )
        .catch(() => {});
    } catch {
      // Non-fatal watchlist cache write
    }
  }

  router.get('/groww/watchlist', async (req, res, next) => {
    try {
      const symbols = normalizeUserWatchlist(
        String(req.query.symbols || DEFAULT_WATCHLIST_SYMBOLS.join(',')).split(',')
      );
      const effectiveSymbols = symbols.length > 0 ? symbols : DEFAULT_WATCHLIST_SYMBOLS;
      const force = req.query.force === 'true';
      const cacheKey = effectiveSymbols.join(',');
      setSmartCache(res, {
        isPublic: true,
        maxAge: force ? 0 : killSwitchService?.isKilled() ? 60 : 15,
        sMaxAge: force ? 0 : killSwitchService?.isKilled() ? 120 : 30,
        swr: 60,
        bypass: force,
      });

      if (killSwitchService?.isKilled()) {
        const ksStatus = killSwitchService.getStatus();
        const memCached = watchlistCache.get(cacheKey, { ignoreTtl: true });
        if (memCached?.items?.length > 0) {
          return res.json({
            ...memCached,
            source: 'last_scanned_snapshot',
            marketClosed: true,
            cachedSnapshot: true,
            pausedByKillSwitch: true,
            killSwitch: ksStatus,
          });
        }
        const snapFile = resolveWatchlistSnapshotFile();
        const saved = await mongoStore
          .readJsonWithFallback(snapFile, docKeyFromFile(snapFile))
          .catch(() => null);
        const bySymbol = saved?.bySymbol || {};
        const matched = effectiveSymbols
          .map((sym) => bySymbol[String(sym).toUpperCase()])
          .filter(Boolean);
        const items = matched.length > 0 ? matched : Array.isArray(saved?.items) ? saved.items : [];
        return res.json({
          source: 'last_scanned_snapshot',
          items,
          updatedAt: saved?.updatedAt || null,
          marketClosed: true,
          cachedSnapshot: true,
          pausedByKillSwitch: true,
          killSwitch: ksStatus,
        });
      }

      if (!force && fetchImpl === fetch && watchlistCache.has(cacheKey)) {
        const cached = watchlistCache.get(cacheKey);
        return res.json({
          ...cached,
          ...(!isNseMarketOpen() ? { marketClosed: true, cachedSnapshot: true } : { cached: true }),
        });
      }

      const token = store.getAccessToken();
      const skipGrowwWatchlist =
        fetchImpl === fetch && growwWatchlistForbiddenUntil > Date.now();

      if (token && !skipGrowwWatchlist) {
        try {
          const parsedSpecs = effectiveSymbols.map(parseWatchlistSpec).filter(Boolean);
          const exchSymbols = parsedSpecs.map((s) => `${s.exchange}_${s.tradingSymbol}`);
          const [ltpRes, ohlcRes] = await Promise.all([
            fetchLtp(token, { segment: 'CASH', exchangeSymbols: exchSymbols }, fetchImpl),
            fetchOhlc(token, { segment: 'CASH', exchangeSymbols: exchSymbols }, fetchImpl).catch(() => null),
          ]);
          const ltpMap = ltpRes?.payload || {};
          const ohlcMap = ohlcRes?.payload || {};
          const items = parsedSpecs
            .map((spec) => {
              const key = `${spec.exchange}_${spec.tradingSymbol}`;
              const ltp = Number(ltpMap[key] ?? 0);
              const bar = ohlcMap[key] || null;
              const prevClose = Number(bar?.close ?? 0) || null;
              const dayChange =
                prevClose && Math.abs(prevClose - ltp) > 0.001
                  ? Number((ltp - prevClose).toFixed(2))
                  : null;
              const dayChangePerc =
                dayChange !== null && prevClose > 0
                  ? Number(((dayChange / prevClose) * 100).toFixed(2))
                  : null;
              return {
                symbol: spec.symbol,
                tradingSymbol: spec.tradingSymbol,
                exchange: spec.exchange,
                last_price: ltp,
                day_change: dayChange,
                day_change_perc: dayChangePerc,
                open: bar?.open != null ? Number(bar.open) : null,
                high: bar?.high != null ? Number(bar.high) : null,
                low: bar?.low != null ? Number(bar.low) : null,
                prev_close: prevClose,
                volume: null,
              };
            })
            .filter((x) => x.last_price > 0);
          if (items.length > 0) {
            const payload = { source: 'groww', items };
            watchlistCache.set(cacheKey, payload);
            void saveWatchlistSnapshot(items);
            return res.json(payload);
          }
        } catch (err) {
          const msg = String(err?.message || '');
          if (
            fetchImpl === fetch &&
            (err?.statusCode === 401 ||
              err?.statusCode === 403 ||
              /access forbidden|plan excludes|live data/i.test(msg))
          ) {
            growwWatchlistForbiddenUntil = Date.now() + 10 * 60_000;
          }
          // Fall through cleanly to public NSE/BSE watchlist feed
        }
      }

      const items = await fetchPublicWatchlist(effectiveSymbols, fetchImpl);
      const payload = { source: 'public_fallback', items };
      if (items.length > 0) {
        watchlistCache.set(cacheKey, payload);
        void saveWatchlistSnapshot(items);
      }
      return res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get('/bias', async (req, res, next) => {
    try {
      const refresh = req.query.refresh !== 'false';
      const force = req.query.force === 'true';
      setSmartCache(res, {
        isPublic: true,
        maxAge: force ? 0 : killSwitchService?.isKilled() ? 60 : 30,
        sMaxAge: force ? 0 : killSwitchService?.isKilled() ? 120 : 60,
        swr: 120,
        bypass: force,
      });
      if (killSwitchService?.isKilled()) {
        const ksStatus = killSwitchService.getStatus();
        const liveFilePath =
          sheetOptions.liveFile ||
          (sheetOptions.dataFile
            ? path.join(path.dirname(sheetOptions.dataFile), 'live-bias-snapshot.json')
            : DEFAULT_LIVE_BIAS_FILE);
        const savedLive = await loadSavedSheetData(liveFilePath).catch(() => null);
        if (savedLive && (savedLive.niftyBias || savedLive.weights)) {
          return res.json({
            ...redactManualBiasForViewer(savedLive),
            source: 'last_scanned_snapshot',
            marketOpen: false,
            marketClosed: true,
            cachedSnapshot: true,
            pausedByKillSwitch: true,
            killSwitch: ksStatus,
          });
        }
        return res.json({
          hasSavedData: false,
          source: 'last_scanned_snapshot',
          marketOpen: false,
          marketClosed: true,
          cachedSnapshot: true,
          pausedByKillSwitch: true,
          killSwitch: ksStatus,
          niftyBias: null,
          weights: null,
          breakdown: null,
          stocks: [],
        });
      }
      const indicatorInterval = Number(req.query.indicatorInterval || 5);
      const bias = await getBuySellBias({
        refresh,
        force,
        indicatorInterval,
        accessToken: store.getAccessToken(),
        fetchImpl,
        ...sheetOptions,
      });
      res.json(redactManualBiasForViewer(bias));
    } catch (err) {
      next(err);
    }
  });

  router.post('/bias/sync', requireWebsiteActive, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (req.query.source === 'sheet') {
        const snapshot = await syncSheetData({
          fetchImpl,
          ...sheetOptions,
        });
        return res.json(redactManualBiasForViewer(extractBuySellBias(snapshot, 'live_sheet')));
      }
      const indicatorInterval = Number(req.body?.indicatorInterval || req.query.indicatorInterval || 5);
      const bias = await getBuySellBias({
        refresh: true,
        force: true,
        indicatorInterval,
        accessToken: store.getAccessToken(),
        fetchImpl,
        ...sheetOptions,
      });
      return res.json(redactManualBiasForViewer(bias));
    } catch (err) {
      next(err);
    }
  });

  router.post('/bias/manual', (_req, res) => {
    return res.status(410).json({
      ok: false,
      status: 'DISABLED',
      code: 'MANUAL_BIAS_REMOVED',
      message:
        'Manual input has been removed. Final NIFTY Bias is calculated purely from 50% Excel 50-stock bias + 50% 10 technical indicators.',
    });
  });

  router.get('/bias/hedge', requireWebsiteActive, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const indicatorInterval = Number(req.query.indicatorInterval || 5);
      const data = await getNiftyHedgingSuggestion({
        accessToken: store.getAccessToken(),
        indicatorInterval,
        fetchImpl,
        ...sheetOptions,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/strategy-builder/chain', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const symbol = String(req.query.symbol || 'NIFTY').trim().toUpperCase();
      const expiry = String(req.query.expiry || '').trim();
      const data = await getStrategyBuilderChain({
        symbol,
        expiry,
        includeSecondaryExpiry: true,
        accessToken: store.getAccessToken(),
        fetchImpl,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/strategy-builder/expiry-chain', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const symbol = String(req.query.symbol || 'NIFTY').trim().toUpperCase();
      const expiry = String(req.query.expiry || '').trim();
      const data = await getStrategyBuilderChain({
        symbol,
        expiry,
        includeSecondaryExpiry: false,
        accessToken: store.getAccessToken(),
        fetchImpl,
      });
      res.json({
        symbol: data.symbol,
        exchange: data.exchange,
        expiry: data.expiry,
        expiryDates: data.expiryDates,
        lotSize: data.lotSize,
        spotPrice: data.spotPrice,
        atmStrike: data.atmStrike,
        strikes: data.strikes,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/strategy-builder/evaluate', (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const {
        symbol = 'NIFTY',
        spotPrice = 25600,
        lotSize = 65,
        expiry = 'Near Expiry',
        vixValue = 15,
        stepHint = 50,
        legs = [],
      } = req.body || {};

      const evaluated = analyzeCustomOptionStrategy({
        symbol,
        spotPrice,
        lotSize,
        expiry,
        vixValue,
        stepHint,
        legs,
      });
      res.json(evaluated);
    } catch (err) {
      next(err);
    }
  });

  router.get('/monitor/live', async (req, res, next) => {
    try {
      if (killSwitchService?.isKilled()) {
        setSmartCache(res, { isPublic: false, maxAge: 60, swr: 120 });
        const ksStatus = killSwitchService.getStatus();
        const data = await liveMonitor.getSnapshot({ refresh: false, allowFetch: false });
        return res.json({
          ...data,
          marketClosed: true,
          cachedSnapshot: true,
          pausedByKillSwitch: true,
          killSwitch: ksStatus,
          monitorStats: {
            ...(data.monitorStats || {}),
            isMonitoring: false,
            paused: true,
            pausedByKillSwitch: true,
          },
        });
      }
      const refresh = req.query.refresh === 'true';
      setSmartCache(res, { isPublic: false, maxAge: 30, swr: 60, bypass: refresh });
      const data = await liveMonitor.getSnapshot({ refresh });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/monitor/toggle', requireWebsiteActive, (req, res) => {
    const paused = Boolean(req.body?.paused);
    res.json(liveMonitor.setPaused(paused));
  });

  router.get('/gann/calc', (req, res) => {
    const price = Number(req.query.price);
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({
        code: 'INVALID_PRICE',
        message: 'Query parameter "price" must be a positive number.',
      });
    }
    return res.json({ calculator: calculateGannSquareOf9(price) });
  });

  function resolveGannFilePath(explicitFile, defaultFile, fallbackBasename) {
    if (explicitFile) return explicitFile;
    if (sheetOptions.gannFile) {
      return sheetOptions.gannFile.replace(/[^\\/]+$/, fallbackBasename);
    }
    if (sheetOptions.dataFile) {
      return sheetOptions.dataFile.replace(/[^\\/]+$/, fallbackBasename);
    }
    return defaultFile;
  }

  async function handleGannUniverseScan(req, res, next) {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (gannNifty500Paused) {
        return res.json(buildPausedGannNifty500Payload());
      }
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      const gannFile = resolveGannFilePath(sheetOptions.gannFile, DEFAULT_GANN_FILE, 'gann-nifty500.json');
      const gannStateFile = resolveGannFilePath(
        sheetOptions.gannStateFile,
        DEFAULT_GANN_STATE_FILE,
        'gann-session-state.json'
      );
      const data = await scanNifty500GannEntries({
        accessToken: store.getAccessToken(),
        force,
        gannFile,
        gannStateFile,
        fetchImpl,
        ...(sheetOptions.gannSymbols ? { symbols: sheetOptions.gannSymbols } : {}),
        ...(sheetOptions.dataFile ? { dataFile: sheetOptions.dataFile } : {}),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  }

  router.get('/gann/nifty500', handleGannUniverseScan);
  router.get('/gann/nifty100', handleGannUniverseScan);

  router.post('/gann/reset-state', async (_req, res, next) => {
    try {
      if (gannNifty500Paused) {
        return res.status(409).json({
          ok: false,
          paused: true,
          code: 'FEATURE_PAUSED',
          message: 'Gann NIFTY 500 stocks scanning is temporarily paused.',
        });
      }
      const gannStateFile = resolveGannFilePath(
        sheetOptions.gannStateFile,
        DEFAULT_GANN_STATE_FILE,
        'gann-session-state.json'
      );
      const result = await resetGannSessionState(gannStateFile);
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  router.get('/gann/index-options', async (req, res, next) => {
    try {
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      setSmartCache(res, { isPublic: false, maxAge: 30, swr: 60, bypass: force });
      const gannFile = resolveGannFilePath(
        sheetOptions.gannIndexFile,
        DEFAULT_GANN_INDEX_FILE,
        'gann-index-options.json'
      );
      const gannStateFile = resolveGannFilePath(
        sheetOptions.gannIndexStateFile,
        DEFAULT_GANN_INDEX_STATE_FILE,
        'gann-index-options-state.json'
      );
      const data = await scanIndexOptionsGannEntries({
        force,
        gannFile,
        gannStateFile,
        fetchImpl,
        ...(sheetOptions.gannIndexScripts ? { scripts: sheetOptions.gannIndexScripts } : {}),
        ...(sheetOptions.dataFile ? { dataFile: sheetOptions.dataFile } : {}),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/gann/index-options/reset-state', async (_req, res, next) => {
    try {
      const gannStateFile = resolveGannFilePath(
        sheetOptions.gannIndexStateFile,
        DEFAULT_GANN_INDEX_STATE_FILE,
        'gann-index-options-state.json'
      );
      const result = await resetGannSessionState(gannStateFile);
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  const guardAdminExclusive = (req, res, next) =>
    enforceClientAuth ? requireAdmin(req, res, next) : next();

  const resolveExclusiveNiftyFile = () =>
    sheetOptions.exclusiveNiftyFile ||
    (sheetOptions.dataFile
      ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'exclusive-nifty.json')
      : DEFAULT_EXCLUSIVE_NIFTY_FILE);

  router.get('/exclusive-nifty', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (exclusiveNiftyPaused) {
        return res.json(buildPausedExclusiveNiftyPayload());
      }
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      const tolerancePct =
        req.query.tolerancePct !== undefined ? Number(req.query.tolerancePct) : undefined;
      const bandMode =
        req.query.bandMode !== undefined
          ? String(req.query.bandMode).toUpperCase()
          : tolerancePct !== undefined
            ? 'PCT'
            : 'ATR';
      const useDeltaBandOnly = req.query.useDeltaBandOnly === 'true';
      const days = req.query.days !== undefined ? Number(req.query.days) : undefined;
      const data = await getExclusiveNiftySnapshot({
        force,
        bandMode,
        useDeltaBandOnly,
        ...(Number.isFinite(tolerancePct) ? { tolerancePct } : {}),
        ...(Number.isFinite(days) ? { days } : {}),
        accessToken: store.getAccessToken(),
        dataFile: resolveExclusiveNiftyFile(),
        fetchImpl,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/exclusive-nifty/reset', guardAdminExclusive, async (req, res, next) => {
    try {
      if (exclusiveNiftyPaused) {
        return res.status(409).json({
          ok: false,
          paused: true,
          code: 'FEATURE_PAUSED',
          message: 'Exclusive Nifty page is temporarily paused until you prompt to start it.',
        });
      }
      const dataFile = resolveExclusiveNiftyFile();
      const resetRes = await resetExclusiveNiftyLedger({
        dataFile,
        actor: req.clientUser?.email || 'admin',
        reason: req.body?.reason || 'UI view archived cleanly (append-only audit preserved)',
      });
      const tolerancePct =
        req.body?.tolerancePct !== undefined ? Number(req.body.tolerancePct) : undefined;
      const bandMode =
        req.body?.bandMode !== undefined
          ? String(req.body.bandMode).toUpperCase()
          : tolerancePct !== undefined
            ? 'PCT'
            : 'ATR';
      const useDeltaBandOnly = Boolean(req.body?.useDeltaBandOnly);
      const days = req.body?.days !== undefined ? Number(req.body.days) : undefined;
      const snapshot = await getExclusiveNiftySnapshot({
        force: true,
        bandMode,
        useDeltaBandOnly,
        ...(Number.isFinite(tolerancePct) ? { tolerancePct } : {}),
        ...(Number.isFinite(days) ? { days } : {}),
        accessToken: store.getAccessToken(),
        dataFile,
        fetchImpl,
      });
      res.json({ ...resetRes, snapshot });
    } catch (err) {
      next(err);
    }
  });

  router.get('/exclusive-nifty/oos-report', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const dataFile = resolveExclusiveNiftyFile();
      const oosFile =
        dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
          ? DEFAULT_EXCLUSIVE_OOS_FILE
          : dataFile.replace(/[^\\/]+$/, 'exclusive-nifty-oos.json');
      const auditFile =
        dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
          ? DEFAULT_EXCLUSIVE_AUDIT_FILE
          : dataFile.replace(/[^\\/]+$/, 'exclusive-nifty-audit.json');
      const reportFile = sheetOptions.dataFile
        ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'tips-eod-report.json')
        : DEFAULT_TIPS_REPORT_FILE;
      const [trackerStore, oosDb] = await Promise.all([
        readTrackerStore(reportFile),
        readOosDatabase(oosFile),
      ]);
      const calibration = await evaluateOosCalibration({
        reportDays: trackerStore?.days || {},
        oosFile,
        auditFile,
      });
      res.json({
        ok: true,
        ...calibration,
        recentObservations: (oosDb?.observations || []).slice(-25).reverse(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/exclusive-nifty/audit-log', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const dataFile = resolveExclusiveNiftyFile();
      const auditFile =
        dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
          ? DEFAULT_EXCLUSIVE_AUDIT_FILE
          : dataFile.replace(/[^\\/]+$/, 'exclusive-nifty-audit.json');
      const auditStore = await readExclusiveAuditStore(auditFile);
      const limit = Math.min(200, Math.max(10, Number(req.query.limit || 50)));
      res.json({
        ok: true,
        viewCursorIso: auditStore.viewCursorIso,
        updatedAt: auditStore.updatedAt,
        totalEvents: auditStore.events.length,
        events: [...auditStore.events].reverse().slice(0, limit),
      });
    } catch (err) {
      next(err);
    }
  });

  const resolveExclusiveAuditFile = (dataFile) =>
    dataFile === DEFAULT_EXCLUSIVE_NIFTY_FILE
      ? DEFAULT_EXCLUSIVE_AUDIT_FILE
      : dataFile.replace(/[^\\/]+$/, 'exclusive-nifty-audit.json');

  router.delete('/exclusive-nifty/logs', guardAdminExclusive, async (req, res, next) => {
    try {
      const dataFile = resolveExclusiveNiftyFile();
      const scope = String(req.query.scope || req.body?.scope || 'all');
      const result = await deleteExclusiveNiftyLogs({
        scope,
        dataFile,
        auditFile: resolveExclusiveAuditFile(dataFile),
      });
      const updated = await mongoStore
        .readJsonWithFallback(dataFile, docKeyFromFile(dataFile))
        .catch(() => null);
      res.json({
        ...result,
        snapshot: updated?.lastPayload || null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/exclusive-nifty/logs/noted/:id', guardAdminExclusive, async (req, res, next) => {
    try {
      const dataFile = resolveExclusiveNiftyFile();
      const hitId = decodeURIComponent(String(req.params.id || ''));
      const result = await deleteExclusiveNiftyLogs({
        scope: 'noted',
        hitId,
        dataFile,
        auditFile: resolveExclusiveAuditFile(dataFile),
      });
      const updated = await mongoStore
        .readJsonWithFallback(dataFile, docKeyFromFile(dataFile))
        .catch(() => null);
      res.json({
        ...result,
        snapshot: updated?.lastPayload || null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/exclusive-nifty/audit-log', guardAdminExclusive, async (_req, res, next) => {
    try {
      const dataFile = resolveExclusiveNiftyFile();
      const result = await deleteExclusiveNiftyLogs({
        scope: 'audit',
        dataFile,
        auditFile: resolveExclusiveAuditFile(dataFile),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/exclusive-nifty/audit-log/:seqId', guardAdminExclusive, async (req, res, next) => {
    try {
      const dataFile = resolveExclusiveNiftyFile();
      const seqId = decodeURIComponent(String(req.params.seqId || ''));
      const result = await deleteExclusiveNiftyLogs({
        scope: 'audit',
        seqId,
        dataFile,
        auditFile: resolveExclusiveAuditFile(dataFile),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/history', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const historyFilePath =
        sheetOptions.historyFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'bias-history.json')
          : DEFAULT_HISTORY_FILE);
      const rawRecords = await readBiasHistory(historyFilePath);
      const records = rawRecords.map((r) => redactManualBiasForViewer(r));
      const clock = getIstClock();
      const todayRec = records.find((r) => r.date === clock.dateKey);
      const schedulerStatus = historyScheduler
        ? await historyScheduler.getStatus()
        : {
            enabled: true,
            scheduleIst: '15:35 IST (Mon–Fri) + Auto-Save on Live Calc',
            todayDate: clock.dateKey,
            todaySaved: Boolean(todayRec),
            todayEodCaptured: todayRec?.captureMode === 'auto_eod',
          };

      res.json({
        records,
        schedulerStatus,
        savedFile: 'server/data/bias-history.json',
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/history/capture', requireWebsiteActive, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const historyFilePath =
        sheetOptions.historyFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'bias-history.json')
          : DEFAULT_HISTORY_FILE);
      const indicatorInterval = Number(req.body?.indicatorInterval || 5);
      const fresh = await getBuySellBias({
        refresh: true,
        force: true,
        indicatorInterval,
        accessToken: store.getAccessToken(),
        fetchImpl,
        ...sheetOptions,
      });
      const { record, records } = await upsertDailyHistory(fresh, {
        historyFile: historyFilePath,
        captureMode: 'manual',
      });
      res.json({
        ok: true,
        record: redactManualBiasForViewer(record),
        records: records.map((r) => redactManualBiasForViewer(r)),
        savedFile: 'server/data/bias-history.json',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/oi/predictions', async (req, res, next) => {
    try {
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      setSmartCache(res, { isPublic: false, maxAge: 30, swr: 60, bypass: force });
      const oiFilePath =
        sheetOptions.oiFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'oi-predictions.json')
          : DEFAULT_OI_FILE);
      const data = await getIndicesOiPredictions({
        accessToken: store.getAccessToken(),
        force,
        oiFile: oiFilePath,
        fetchImpl,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  const resolveScannerFile = (presetId = '1h_15m') => {
    const presetCfg = resolveScannerPreset(presetId);
    if (presetCfg.id === '1d_4h') {
      return (
        sheetOptions.scanner1d4hFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'scanner-fno-1d-4h.json')
          : DEFAULT_SCANNER_1D_4H_FILE)
      );
    }
    if (presetCfg.id === '4h_1h') {
      return (
        sheetOptions.scanner4h1hFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'scanner-nifty50-4h-1h.json')
          : DEFAULT_SCANNER_4H_1H_FILE)
      );
    }
    return (
      sheetOptions.scannerFile ||
      (sheetOptions.dataFile
        ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'scanner-nifty50.json')
        : DEFAULT_SCANNER_FILE)
    );
  };

  const handleScannerRequest = (presetOverride = null) => async (req, res, next) => {
    try {
      const presetCfg = resolveScannerPreset(
        presetOverride || req.query.preset || req.query.mode || '1h_15m'
      );
      const compact = req.query.compact === '1' || req.query.compact === 'true';
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      const includeMcx = sheetOptions.scannerMcxSymbols
        ? req.query.includeMcx !== 'false'
        : Boolean(scannerIncludeMcx);

      if (killSwitchService?.isKilled()) {
        setSmartCache(res, { isPublic: false, maxAge: 60, swr: 180 });
        const ksStatus = killSwitchService.getStatus();
        const saved = await readSavedScannerSnapshot({
          preset: presetCfg.id,
          scannerFile: resolveScannerFile(presetCfg.id),
          includeMcx,
        });
        return res.json(
          formatScannerHttpPayload(
            {
              ...saved,
              pausedByKillSwitch: true,
              killSwitch: ksStatus,
            },
            { compact }
          )
        );
      }

      const browserMaxAge = presetCfg.id === '1d_4h' ? 120 : presetCfg.id === '4h_1h' ? 90 : 30;
      setSmartCache(res, {
        isPublic: false,
        maxAge: browserMaxAge,
        swr: browserMaxAge * 2,
        bypass: force,
      });

      const period = Number(req.query.period || 10);
      const multiplier = Number(req.query.multiplier || 3);
      const tolerancePct = Number(req.query.tolerancePct ?? 0.1);
      const data = await runNifty50SupertrendScanner({
        preset: presetCfg.id,
        period,
        multiplier,
        tolerancePct,
        force,
        accessToken: store.getAccessToken(),
        fetchImpl,
        symbols: sheetOptions.scannerSymbols,
        mcxSymbols: sheetOptions.scannerMcxSymbols,
        includeMcx,
        scannerFile: resolveScannerFile(presetCfg.id),
      });
      res.json(formatScannerHttpPayload(data, { compact }));
    } catch (err) {
      next(err);
    }
  };

  router.get('/scanner', handleScannerRequest(null));
  router.get('/scanner/4h-1h', handleScannerRequest('4h_1h'));
  router.get('/scanner/1d-4h', handleScannerRequest('1d_4h'));

  const sendScannerExcelResponse = (res, exported) => {
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${exported.fileName}"`
    );
    res.send(exported.buffer);
  };

  const mountScannerExcelRoutes = (routeSegment, presetId) => {
    router.get(`/scanner/${routeSegment}/daily-logs`, async (_req, res, next) => {
      try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const scannerFile = resolveScannerFile(presetId);
        const dataDir = path.dirname(scannerFile);
        const listing = await listScanner2DailyExports({
          preset: presetId,
          dataDir,
          exportsDir: path.join(dataDir, 'exports'),
        });
        res.json(listing);
      } catch (err) {
        next(err);
      }
    });

    router.get(`/scanner/${routeSegment}/excel/master`, async (_req, res, next) => {
      try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const scannerFile = resolveScannerFile(presetId);
        const dataDir = path.dirname(scannerFile);
        const exported = await getScanner2MasterExcelExport({
          preset: presetId,
          dataDir,
          exportsDir: path.join(dataDir, 'exports'),
        });
        sendScannerExcelResponse(res, exported);
      } catch (err) {
        next(err);
      }
    });

    router.get(`/scanner/${routeSegment}/excel`, async (req, res, next) => {
      try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const scannerFile = resolveScannerFile(presetId);
        const dataDir = path.dirname(scannerFile);
        const dateKey = String(req.query.date || '').trim();
        const mode = String(req.query.mode || '').trim().toLowerCase();
        const exported =
          mode === 'master' || dateKey.toLowerCase() === 'master'
            ? await getScanner2MasterExcelExport({
                preset: presetId,
                dataDir,
                exportsDir: path.join(dataDir, 'exports'),
              })
            : await getScanner2DailyExcelExport({
                preset: presetId,
                dateKey,
                dataDir,
                exportsDir: path.join(dataDir, 'exports'),
              });
        sendScannerExcelResponse(res, exported);
      } catch (err) {
        next(err);
      }
    });
  };

  mountScannerExcelRoutes('4h-1h', '4h_1h');
  mountScannerExcelRoutes('1d-4h', '1d_4h');

  const guardAdminDelete = (req, res, next) =>
    enforceClientAuth ? requireAdmin(req, res, next) : next();

  const resolveHistoryFile = () =>
    sheetOptions.historyFile ||
    (sheetOptions.dataFile
      ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'bias-history.json')
      : DEFAULT_HISTORY_FILE);

  const resolveReportFile = () =>
    sheetOptions.tipsReportFile ||
    (sheetOptions.dataFile
      ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'tips-eod-report.json')
      : DEFAULT_TIPS_REPORT_FILE);

  const resolveOiFile = () =>
    sheetOptions.oiFile ||
    (sheetOptions.dataFile
      ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'oi-predictions.json')
      : DEFAULT_OI_FILE);

  router.get('/tips/report', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const refresh = req.query.refresh === 'true' || req.query.force === 'true';
      const date = String(req.query.date || '').trim();
      const report = await getDailyTipsReport({
        date,
        refresh,
        accessToken: store.getAccessToken(),
        oiFile: resolveOiFile(),
        fetchImpl,
        reportFile: resolveReportFile(),
      });
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/tips/report', guardAdminDelete, async (_req, res, next) => {
    try {
      const result = await deleteAllTipsReports({
        reportFile: resolveReportFile(),
        oiFile: resolveOiFile(),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/tips/report/:date', guardAdminDelete, async (req, res, next) => {
    try {
      const result = await deleteTipsReportByDate(req.params.date, {
        reportFile: resolveReportFile(),
        oiFile: resolveOiFile(),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/tips/audit', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const data = await getMyViewAuditAndCalibration({
        reportFile: resolveReportFile(),
      });
      res.json({
        ...data,
        telegramConfigured: Boolean(config.telegram?.enabled),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tips/position-size', (req, res) => {
    const capitalInr = Number(req.body?.capitalInr ?? 100000);
    const riskPct = Number(req.body?.riskPct ?? 1);
    const riskPerUnitInr = Number(req.body?.riskPerUnitInr ?? 0);
    const lotSize = Number(req.body?.lotSize ?? 1);
    res.json({
      ...calculateClientPositionSize({ capitalInr, riskPct, riskPerUnitInr, lotSize }),
      disclaimer: EDUCATIONAL_COMPLIANCE_DISCLAIMER,
    });
  });

  router.post('/tips/telegram/test', guardAdminDelete, async (req, res, next) => {
    try {
      const customText = String(req.body?.message || '').trim();
      const text =
        customText ||
        `[Ghost Trader · Test Research Alert]\nTelegram bot webhook verified cleanly.\n\n${EDUCATIONAL_COMPLIANCE_DISCLAIMER}`;
      const result = await dispatchTelegramText({
        text,
        botToken: req.body?.botToken || config.telegram?.botToken,
        chatId: req.body?.chatId || config.telegram?.chatId,
        fetchImpl,
      });
      res.json({
        configured: Boolean(config.telegram?.enabled || (req.body?.botToken && req.body?.chatId)),
        ...result,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/chat/analyze', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const message = String(req.body?.message || '').trim();
      const contextSymbol = String(req.body?.contextSymbol || '').trim();
      const indicatorInterval = Number(req.body?.indicatorInterval || 15);
      const history = Array.isArray(req.body?.history) ? req.body.history : [];
      const riskProfile = req.body?.riskProfile && typeof req.body.riskProfile === 'object' ? req.body.riskProfile : null;
      if (!message) {
        return res.status(400).json({
          code: 'MISSING_MESSAGE',
          message: 'Please enter a stock, option contract, commodity, or market question.',
        });
      }
      const result = await analyzeChatQuery({
        message,
        contextSymbol,
        indicatorInterval,
        history,
        riskProfile,
        accessToken: store.getAccessToken(),
        sheetOptions: {
          ...sheetOptions,
          gannNifty500Paused: Boolean(gannNifty500Paused),
          scannerIncludeMcx: Boolean(scannerIncludeMcx),
        },
        fetchImpl,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/cron/tick', async (req, res, next) => {
    try {
      if (!isCronAuthorized(req)) {
        return res.status(401).json({
          status: 'ERROR',
          code: 'CRON_UNAUTHORIZED',
          message: 'Valid CRON_SECRET bearer token or admin session is required.',
        });
      }

      const clock = getIstClock();
      if (killSwitchService && killSwitchService.isKilled()) {
        const ks = killSwitchService.getStatus();
        return res.json({
          ok: true,
          skipped: true,
          code: 'MASTER_KILL_SWITCH_ACTIVE',
          reason: ks.reasonLabel,
          dateKey: clock.dateKey,
          killSwitch: ks,
          tasks: {
            biasHistory: 'paused_by_kill_switch',
            gannNifty500: gannNifty500Paused ? 'paused' : 'paused_by_kill_switch',
            indexGann: 'paused_by_kill_switch',
            exclusiveNifty: exclusiveNiftyPaused ? 'paused' : 'paused_by_kill_switch',
            scanner1_1h_15m: 'paused_by_kill_switch',
            scanner2_4h_1h_excel: 'paused_by_kill_switch',
            scanner3_1d_4h_fno_excel: 'paused_by_kill_switch',
            tipsReport: 'paused_by_kill_switch',
            oiPredictions: 'paused_by_kill_switch',
            momentumRadar: 'paused_by_kill_switch',
          },
        });
      }
      if (!clock.isWeekday && req.query.force !== 'true') {
        return res.json({
          ok: true,
          skipped: true,
          reason: 'Non-trading day (weekend IST). Pass ?force=true to run manually.',
          dateKey: clock.dateKey,
        });
      }

      const token = store.getAccessToken();
      const pastEodTime = clock.hour > 15 || (clock.hour === 15 && clock.minute >= 35);
      const captureMode = pastEodTime ? 'auto_eod' : 'auto_live';
      const historyFilePath = resolveHistoryFile();
      const reportFilePath = resolveReportFile();
      const oiFilePath = resolveOiFile();
      const exclusiveFilePath = resolveExclusiveNiftyFile();
      const indexGannFile = sheetOptions.dataFile
        ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-index-options.json')
        : DEFAULT_GANN_INDEX_FILE;
      const indexGannStateFile = sheetOptions.dataFile
        ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-index-state.json')
        : DEFAULT_GANN_INDEX_STATE_FILE;
      const gannNiftyFile = sheetOptions.dataFile
        ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-nifty500.json')
        : DEFAULT_GANN_FILE;
      const gannNiftyStateFile = sheetOptions.dataFile
        ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-session-state.json')
        : DEFAULT_GANN_STATE_FILE;

      // Run heavy market jobs in sequential stages so Vercel Fluid Compute peak heap stays low
      // (instead of firing 10 jobs / 1,100+ outbound HTTP calls at the exact same millisecond)
      const runJob = async (fn) => {
        try {
          await fn();
          return { status: 'fulfilled' };
        } catch (reason) {
          return { status: 'rejected', reason };
        }
      };

      const jobs = new Array(10);
      // Stage 1: Lightweight core snapshots
      const stage1 = await Promise.all([
        runJob(() =>
          getBuySellBias({ refresh: true, force: true, accessToken: token, fetchImpl, ...sheetOptions }).then(
            (bias) =>
              upsertDailyHistory(bias, {
                historyFile: historyFilePath,
                dateKey: clock.dateKey,
                captureMode,
              })
          )
        ),
        runJob(() =>
          scanIndexOptionsGannEntries({
            force: true,
            gannFile: indexGannFile,
            gannStateFile: indexGannStateFile,
            fetchImpl,
            isMarketOpenFn: isNseMarketOpen,
          })
        ),
        runJob(() =>
          getIndicesOiPredictions({
            force: true,
            accessToken: token,
            oiFile: oiFilePath,
            fetchImpl,
          })
        ),
      ]);
      jobs[0] = stage1[0];
      jobs[2] = stage1[1];
      jobs[7] = stage1[2];

      // Stage 2: Paused optional scans (no-ops while paused) + NIFTY 50 Scanner 1 + Tips Report
      jobs[1] = gannNifty500Paused
        ? { status: 'fulfilled' }
        : await runJob(() =>
            scanNifty500GannEntries({
              force: true,
              accessToken: token,
              dataFile: sheetOptions.dataFile || config.sheet.dataFile,
              gannFile: gannNiftyFile,
              gannStateFile: gannNiftyStateFile,
              fetchImpl,
              isMarketOpenFn: isNseMarketOpen,
            })
          );
      jobs[3] = exclusiveNiftyPaused
        ? { status: 'fulfilled' }
        : await runJob(() =>
            getExclusiveNiftySnapshot({
              force: true,
              accessToken: token,
              dataFile: exclusiveFilePath,
              fetchImpl,
            })
          );
      jobs[4] = await runJob(() =>
        runNifty50SupertrendScanner({
          preset: '1h_15m',
          force: true,
          accessToken: token,
          fetchImpl,
          symbols: sheetOptions.scannerSymbols,
          mcxSymbols: sheetOptions.scannerMcxSymbols,
          includeMcx: Boolean(scannerIncludeMcx),
          scannerFile: resolveScannerFile('1h_15m'),
        })
      );
      jobs[6] = await runJob(() =>
        getDailyTipsReport({
          refresh: true,
          accessToken: token,
          oiFile: oiFilePath,
          reportFile: reportFilePath,
          fetchImpl,
        })
      );

      // Stage 3: Heavy 218-stock F&O Scanners sequentially (keeps peak memory bounded!)
      jobs[5] = await runJob(() =>
        run4h1hSupertrendScanner({
          force: true,
          accessToken: token,
          fetchImpl,
          symbols: sheetOptions.scannerSymbols,
          mcxSymbols: sheetOptions.scannerMcxSymbols,
          includeMcx: Boolean(scannerIncludeMcx),
          scannerFile: resolveScannerFile('4h_1h'),
        })
      );
      jobs[9] = await runJob(() =>
        run1d4hSupertrendScanner({
          force: true,
          accessToken: token,
          fetchImpl,
          symbols: sheetOptions.scannerSymbols,
          mcxSymbols: sheetOptions.scannerMcxSymbols,
          includeMcx: Boolean(scannerIncludeMcx),
          scannerFile: resolveScannerFile('1d_4h'),
        })
      );

      // Stage 4: Momentum Radar sweep
      jobs[8] = await runJob(() =>
        typeof liveMonitor?.triggerNow === 'function'
          ? liveMonitor.triggerNow({ isWarmup: false })
          : Promise.resolve(null)
      );

      return res.json({
        ok: true,
        dateKey: clock.dateKey,
        captureMode,
        tasks: {
          biasHistory: jobs[0].status,
          gannNifty500: gannNifty500Paused ? 'paused' : jobs[1].status,
          indexGann: jobs[2].status,
          exclusiveNifty: exclusiveNiftyPaused ? 'paused' : jobs[3].status,
          scanner1_1h_15m: jobs[4].status,
          scanner2_4h_1h_excel: jobs[5].status,
          scanner3_1d_4h_fno_excel: jobs[9].status,
          tipsReport: jobs[6].status,
          oiPredictions: jobs[7].status,
          momentumRadar: jobs[8].status,
        },
        errors: jobs
          .map((job, idx) => (job.status === 'rejected' ? `#${idx}: ${job.reason?.message || 'failed'}` : null))
          .filter(Boolean),
      });
    } catch (err) {
      return next(err);
    }
  });

  router.delete('/history', guardAdminDelete, async (_req, res, next) => {
    try {
      const records = await deleteAllBiasHistory(resolveHistoryFile());
      res.json({ ok: true, records });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/history/:date', guardAdminDelete, async (req, res, next) => {
    try {
      const records = await deleteBiasHistoryRecord(req.params.date, resolveHistoryFile());
      res.json({ ok: true, records });
    } catch (err) {
      next(err);
    }
  });

  router.get('/groww/quote', requireAccessToken, async (req, res, next) => {
    try {
      const tradingSymbol = String(req.query.tradingSymbol || '').trim().toUpperCase();
      if (!tradingSymbol) {
        throw new GrowwApiError('tradingSymbol query parameter is required.', {
          statusCode: 400,
          code: 'MISSING_SYMBOL',
        });
      }
      const exchange = String(req.query.exchange || 'NSE').toUpperCase();
      const segment = String(req.query.segment || 'CASH').toUpperCase();
      const data = await fetchQuote(
        req.growwAccessToken,
        { exchange, segment, tradingSymbol },
        fetchImpl
      );
      res.json({ isSamplePreview: false, symbol: tradingSymbol, exchange, segment, ...data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/groww/ltp', requireAccessToken, async (req, res, next) => {
    try {
      const segment = String(req.query.segment || 'CASH').toUpperCase();
      const exchangeSymbols = String(req.query.exchangeSymbols || 'NSE_RELIANCE,NSE_TCS,NSE_INFY,NSE_HDFCBANK');
      const data = await fetchLtp(
        req.growwAccessToken,
        { segment, exchangeSymbols },
        fetchImpl
      );
      res.json({ isSamplePreview: false, ...data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/groww/historical', requireAccessToken, async (req, res, next) => {
    try {
      const tradingSymbol = String(req.query.tradingSymbol || '').trim().toUpperCase();
      if (!tradingSymbol) {
        throw new GrowwApiError('tradingSymbol query parameter is required.', {
          statusCode: 400,
          code: 'MISSING_SYMBOL',
        });
      }
      const exchange = String(req.query.exchange || 'NSE').toUpperCase();
      const segment = String(req.query.segment || 'CASH').toUpperCase();
      const intervalInMinutes = Number(req.query.intervalInMinutes || 15);

      const now = new Date();
      const defaultStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const formatGrowwDate = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;

      const startTime = req.query.startTime || formatGrowwDate(defaultStart);
      const endTime = req.query.endTime || formatGrowwDate(now);

      const data = await fetchHistoricalCandles(
        req.growwAccessToken,
        { exchange, segment, tradingSymbol, startTime, endTime, intervalInMinutes },
        fetchImpl
      );
      res.json({ isSamplePreview: false, ...data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/groww/order/:orderId', requireAccessToken, async (req, res, next) => {
    try {
      const { orderId } = req.params;
      const segment = String(req.query.segment || 'CASH').toUpperCase();
      const [detailS, tradesS] = await Promise.allSettled([
        fetchOrderDetail(req.growwAccessToken, orderId, segment, fetchImpl),
        fetchOrderTrades(req.growwAccessToken, orderId, segment, fetchImpl),
      ]);
      res.json({
        orderId,
        segment,
        detail: detailS.status === 'fulfilled' ? detailS.value?.payload || detailS.value : null,
        trades:
          tradesS.status === 'fulfilled'
            ? tradesS.value?.payload?.trade_list || tradesS.value?.payload || []
            : [],
        detailError: detailS.status === 'rejected' ? detailS.reason?.message : null,
        tradesError: tradesS.status === 'rejected' ? tradesS.reason?.message : null,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
