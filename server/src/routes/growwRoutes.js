import express from 'express';
import {
  GrowwApiError,
  exchangeAccessToken,
  fetchDashboardSnapshot,
  fetchHistoricalCandles,
  fetchLtp,
  fetchOrderDetail,
  fetchOrderTrades,
  fetchQuote,
} from '../services/growwClient.js';
import {
  dedupeAndSortCandles,
  fetchPublicMarketChart,
  fetchPublicTick,
  fetchPublicWatchlist,
} from '../services/publicMarketFeed.js';
import {
  DEFAULT_HISTORY_FILE,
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
import { buildMyViewRecommendations } from '../services/myViewService.js';
import {
  DEFAULT_TIPS_REPORT_FILE,
  getDailyTipsReport,
} from '../services/tipsTrackerService.js';
import { getNiftyHedgingSuggestion } from '../services/niftyHedgeService.js';
import {
  analyzeCustomOptionStrategy,
  getStrategyBuilderChain,
} from '../services/strategyBuilderService.js';
import { createLiveMomentumMonitor } from '../services/liveMomentumMonitorService.js';
import {
  DEFAULT_GANN_FILE,
  DEFAULT_GANN_STATE_FILE,
  calculateGannSquareOf9,
  resetGannSessionState,
  scanNifty100GannEntries,
} from '../services/gannSq9Service.js';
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
import { mongoStore } from '../services/mongoStore.js';

export function createGrowwRouter({
  store = sessionStore,
  fetchImpl = fetch,
  sheetOptions = {},
  historyScheduler = null,
  momentumMonitor = null,
  clientAuthService = null,
  enforceClientAuth = false,
} = {}) {
  const router = express.Router();
  const liveMonitor = momentumMonitor || createLiveMomentumMonitor({ store, fetchImpl });
  const clientAuth = clientAuthService || createClientAuthService();

  router.use(async (req, _res, next) => {
    try {
      const tok = extractClientTokenFromReq(req);
      req.clientUser = tok ? await clientAuth.authenticateToken(tok) : null;
      next();
    } catch (err) {
      next(err);
    }
  });

  if (enforceClientAuth) {
    router.use((req, res, next) => {
      const p = req.path;
      const isPublic =
        p === '/health' ||
        p === '/auth/status' ||
        p.startsWith('/client-auth/') ||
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

  router.post('/client-auth/logout', (req, res) => {
    clearClientSessionCookie(res, req);
    res.json({ ok: true, message: 'Signed out successfully.' });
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
    res.json({
      ok: true,
      service: 'ghost-trader-api',
      timestamp: new Date().toISOString(),
      connected: Boolean(store.getAccessToken()),
      mongo,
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

  router.get('/groww/market', async (req, res, next) => {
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

  router.get('/groww/tick', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const tradingSymbol = String(req.query.tradingSymbol || 'RELIANCE').trim().toUpperCase();
      const exchange = String(req.query.exchange || 'NSE').toUpperCase();
      const segment = String(req.query.segment || 'CASH').toUpperCase();
      const token = store.getAccessToken();

      if (token) {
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

  router.get('/groww/watchlist', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const symbols = String(req.query.symbols || 'RELIANCE,TCS,HDFCBANK,INFY,NIFTY')
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const token = store.getAccessToken();

      if (token) {
        try {
          const exchSymbols = symbols.map((s) => `NSE_${s}`);
          const ltpRes = await fetchLtp(
            token,
            { segment: 'CASH', exchangeSymbols: exchSymbols },
            fetchImpl
          );
          const map = ltpRes?.payload || {};
          const items = symbols
            .map((sym) => ({
              symbol: sym,
              last_price: Number(map[`NSE_${sym}`] ?? 0),
              day_change: null,
              day_change_perc: null,
            }))
            .filter((x) => x.last_price > 0);
          if (items.length > 0) {
            return res.json({ source: 'groww', items });
          }
        } catch {
          // Fall through cleanly to public NSE watchlist feed
        }
      }

      const items = await fetchPublicWatchlist(symbols, fetchImpl);
      return res.json({ source: 'public_fallback', items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/bias', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const refresh = req.query.refresh !== 'false';
      const force = req.query.force === 'true';
      const indicatorInterval = Number(req.query.indicatorInterval || 15);
      const bias = await getBuySellBias({
        refresh,
        force,
        indicatorInterval,
        accessToken: store.getAccessToken(),
        fetchImpl,
        ...sheetOptions,
      });
      res.json(bias);
    } catch (err) {
      next(err);
    }
  });

  router.post('/bias/sync', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (req.query.source === 'sheet') {
        const snapshot = await syncSheetData({
          fetchImpl,
          ...sheetOptions,
        });
        return res.json(extractBuySellBias(snapshot, 'live_sheet'));
      }
      const indicatorInterval = Number(req.body?.indicatorInterval || req.query.indicatorInterval || 15);
      const bias = await getBuySellBias({
        refresh: true,
        force: true,
        indicatorInterval,
        accessToken: store.getAccessToken(),
        fetchImpl,
        ...sheetOptions,
      });
      return res.json(bias);
    } catch (err) {
      next(err);
    }
  });

  router.post('/bias/manual', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const manualSell = Number(req.body?.manualSell ?? 0);
      const manualBuy = Number(req.body?.manualBuy ?? 0);
      const savedManual = await saveManualBias(
        { manualSell, manualBuy },
        sheetOptions.manualFile
      );

      const liveFilePath =
        sheetOptions.liveFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'live-bias-snapshot.json')
          : DEFAULT_LIVE_BIAS_FILE);
      const historyFilePath =
        sheetOptions.historyFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'bias-history.json')
          : DEFAULT_HISTORY_FILE);
      const savedLive = await loadSavedSheetData(liveFilePath);

      if (savedLive?.weights) {
        const recomposed = composeWeightedNiftyBias({
          excelRawBias: {
            sellPct: savedLive.weights.excel?.rawSellPct ?? 0,
            buyPct: savedLive.weights.excel?.rawBuyPct ?? 0,
          },
          indicatorsResult: savedLive.weights.indicators,
          manualBias: savedManual,
        });
        const updated = {
          ...savedLive,
          ...recomposed,
        };
        await saveSheetData(updated, liveFilePath);
        await upsertDailyHistory(updated, {
          historyFile: historyFilePath,
          captureMode: 'auto_live',
        });
        return res.json(updated);
      }

      const fresh = await getBuySellBias({
        refresh: true,
        accessToken: store.getAccessToken(),
        fetchImpl,
        ...sheetOptions,
      });
      return res.json(fresh);
    } catch (err) {
      next(err);
    }
  });

  router.get('/bias/hedge', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const indicatorInterval = Number(req.query.indicatorInterval || 15);
      const manualSell =
        req.query.manualSell !== undefined && req.query.manualSell !== ''
          ? Number(req.query.manualSell)
          : undefined;
      const manualBuy =
        req.query.manualBuy !== undefined && req.query.manualBuy !== ''
          ? Number(req.query.manualBuy)
          : undefined;

      const data = await getNiftyHedgingSuggestion({
        accessToken: store.getAccessToken(),
        indicatorInterval,
        manualSell,
        manualBuy,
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
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const refresh = req.query.refresh === 'true';
      const data = await liveMonitor.getSnapshot({ refresh });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/monitor/toggle', (req, res) => {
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

  router.get('/gann/nifty100', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      const gannFile =
        sheetOptions.gannFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-nifty100.json')
          : DEFAULT_GANN_FILE);
      const gannStateFile =
        sheetOptions.gannStateFile ||
        (sheetOptions.gannFile
          ? sheetOptions.gannFile.replace(/[^\\/]+$/, 'gann-session-state.json')
          : sheetOptions.dataFile
            ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-session-state.json')
            : DEFAULT_GANN_STATE_FILE);
      const data = await scanNifty100GannEntries({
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
  });

  router.post('/gann/reset-state', async (_req, res, next) => {
    try {
      const gannStateFile =
        sheetOptions.gannStateFile ||
        (sheetOptions.gannFile
          ? sheetOptions.gannFile.replace(/[^\\/]+$/, 'gann-session-state.json')
          : sheetOptions.dataFile
            ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-session-state.json')
            : DEFAULT_GANN_STATE_FILE);
      const result = await resetGannSessionState(gannStateFile);
      res.json({ ok: true, ...result });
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
      const records = await readBiasHistory(historyFilePath);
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

  router.post('/history/capture', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const historyFilePath =
        sheetOptions.historyFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'bias-history.json')
          : DEFAULT_HISTORY_FILE);
      const indicatorInterval = Number(req.body?.indicatorInterval || 15);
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
        record,
        records,
        savedFile: 'server/data/bias-history.json',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/oi/predictions', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const force = req.query.force === 'true' || req.query.refresh === 'true';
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

  router.get('/my-view', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      const indicatorInterval = Number(req.query.indicatorInterval || 15);
      const data = await buildMyViewRecommendations({
        accessToken: store.getAccessToken(),
        force,
        indicatorInterval,
        fetchImpl,
        sheetOptions,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/my-view/report', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      const refresh = req.query.refresh === 'true' || req.query.force === 'true';
      const date = String(req.query.date || '').trim();
      const reportFile =
        sheetOptions.tipsReportFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'tips-eod-report.json')
          : DEFAULT_TIPS_REPORT_FILE);
      const oiFile =
        sheetOptions.oiFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'oi-predictions.json')
          : DEFAULT_OI_FILE);
      const report = await getDailyTipsReport({
        date,
        refresh,
        accessToken: store.getAccessToken(),
        oiFile,
        fetchImpl,
        reportFile,
      });
      res.json(report);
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
      if (!message) {
        return res.status(400).json({
          code: 'MISSING_MESSAGE',
          message: 'Please enter a stock, option contract, or market question.',
        });
      }
      const result = await analyzeChatQuery({
        message,
        contextSymbol,
        indicatorInterval,
        history,
        accessToken: store.getAccessToken(),
        sheetOptions,
        fetchImpl,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  router.delete('/history/:date', async (req, res, next) => {
    try {
      const historyFilePath =
        sheetOptions.historyFile ||
        (sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'bias-history.json')
          : DEFAULT_HISTORY_FILE);
      const records = await deleteBiasHistoryRecord(req.params.date, historyFilePath);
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
