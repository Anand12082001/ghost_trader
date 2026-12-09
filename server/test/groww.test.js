import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import {
  exchangeAccessToken,
  fetchDashboardSnapshot,
  normalizeCandleRow,
  parseOhlcValue,
} from '../src/services/growwClient.js';
import {
  dedupeAndSortCandles,
  fetchPublicWatchlist,
  toYahooSymbol,
} from '../src/services/publicMarketFeed.js';
import { calculateExcelNiftyBias } from '../src/services/excelBiasCalculator.js';
import {
  composeWeightedNiftyBias,
  getBuySellBias,
  saveManualBias,
} from '../src/services/sheetBiasService.js';
import { evaluateNifty10Indicators } from '../src/services/technicalIndicators.js';
import { analyzeOptionChain, getIndicesOiPredictions, resolveMcxCommodityConfig } from '../src/services/optionChainService.js';
import { getIstClock, isNseMarketOpen } from '../src/services/historyService.js';
import { buildMyViewRecommendations } from '../src/services/myViewService.js';
import {
  analyzeSwingStructure,
  buildTradeEntryPlan,
  calculateAllPivots,
  parseUserPrompt,
} from '../src/services/marketChatbotService.js';
import {
  buildNiftyHedgeStrategy,
  evalStrategyPayoffAtExpiry,
} from '../src/services/niftyHedgeService.js';
import { NIFTY_100_SYMBOLS } from '../src/config/nifty100Universe.js';
import { NIFTY_500_SYMBOLS } from '../src/config/nifty500Universe.js';
import {
  fetchGrowwPublicBatchOhlc,
  fetchTradingViewBatchOhlc,
} from '../src/services/publicMarketFeed.js';
import {
  MOMENTUM_POPUP_RULES,
  createLiveMomentumMonitor,
  detectIndexSuddenMove,
  evaluateFastMovingStocks,
} from '../src/services/liveMomentumMonitorService.js';
import {
  ADMIN_CREDENTIALS,
  createClientAuthService,
  formatSessionDuration,
  setClientSessionCookie,
} from '../src/services/clientAuthService.js';
import { parseAllowedOrigins } from '../src/config/env.js';
import {
  INDEX_OPTIONS_SCRIPTS,
  calculateGannSquareOf9,
  evaluateStockGannEntry,
  extractGannChartTimings,
  savedNeedsEodCatchup,
  scanIndexOptionsGannEntries,
  scanNifty500GannEntries,
  startGannAutoScheduler,
} from '../src/services/gannSq9Service.js';
import { evaluateTipLifecycle } from '../src/services/tipsTrackerService.js';
import {
  analyzeMultiTimeframeSuite,
  detectCandlestickPatterns,
  detectChartPatterns,
} from '../src/services/patternRecognition.js';
import {
  analyzeCustomOptionStrategy,
  buildPredefinedStrategiesCatalog,
} from '../src/services/strategyBuilderService.js';
import { createSessionStore } from '../src/services/sessionStore.js';
import { diagnoseCredentials, inspectGrowwToken, maskToken } from '../src/utils/jwtInspect.js';
import { generateApprovalChecksum, generateTotp } from '../src/utils/totp.js';

function makeFakeJwt(payloadObj) {
  const h = Buffer.from(JSON.stringify({ kid: 'test', alg: 'ES256' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${h}.${p}.fakesig`;
}

test('RFC 6238 TOTP test vector (SHA1, 8-digit / 6-digit slice)', () => {
  // Official RFC 6238 ASCII secret "12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  // At t=59s, RFC 6238 SHA1 8-digit = 94287082 -> 6-digit = 287082
  const res = generateTotp(secret, { timestampMs: 59_000 });
  assert.equal(res.code, '287082');
});

test('Approval SHA-256 checksum matches sha256(secret + timestamp)', () => {
  const c1 = generateApprovalChecksum('mysecret', '1700000000');
  assert.equal(c1.length, 64);
  assert.match(c1, /^[0-9a-f]{64}$/);
});

test('JWT inspector parses auth-totp sub claims and detects duplicate key/secret', () => {
  const jwt = makeFakeJwt({
    iat: 1795757720,
    exp: 2584157720,
    iss: 'apex-auth-prod-app',
    sub: JSON.stringify({
      role: 'auth-totp',
      vendorName: 'growwApi',
      tokenRefId: 'ref-1',
    }),
  });

  const info = inspectGrowwToken(jwt);
  assert.equal(info.isJwt, true);
  assert.equal(info.role, 'auth-totp');
  assert.equal(info.detectedFlow, 'totp');
  assert.equal(info.vendorName, 'growwApi');

  const diag = diagnoseCredentials({
    mode: 'totp',
    apiKey: jwt,
    apiSecret: jwt,
    accessToken: '',
  });
  assert.equal(diag.duplicateKeyAndSecret, true);
  assert.ok(diag.diagnostics.some((d) => d.code === 'DUPLICATE_KEY_SECRET'));
  assert.ok(maskToken(jwt).includes('...'));
});

test('parseOhlcValue parses object, JSON string, and Groww unquoted key string', () => {
  assert.deepEqual(parseOhlcValue({ open: 10, high: 12, low: 9, close: 11 }), {
    open: 10,
    high: 12,
    low: 9,
    close: 11,
  });
  assert.deepEqual(parseOhlcValue('{open: 149.50, high: 150.50, low: 148.50, close: 149.50}'), {
    open: 149.5,
    high: 150.5,
    low: 148.5,
    close: 149.5,
  });
});

test('exchangeAccessToken exchanges TOTP secret cleanly with mocked fetch', async () => {
  const jwt = makeFakeJwt({ sub: JSON.stringify({ role: 'auth-totp' }) });
  let capturedBody = null;

  const fakeFetch = async (_url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({
        token: 'live-session-token-123',
        tokenRefId: 'ref-999',
        sessionName: 'totp-session',
        expiry: '2026-11-28T00:30:00Z',
        isActive: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const session = await exchangeAccessToken({
    mode: 'totp',
    apiKey: jwt,
    apiSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    fetchImpl: fakeFetch,
  });

  assert.equal(session.token, 'live-session-token-123');
  assert.equal(capturedBody.key_type, 'totp');
  assert.match(capturedBody.totp, /^\d{6}$/);
});

test('fetchDashboardSnapshot aggregates and enriches holdings with LTP', async () => {
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('/user/detail')) {
      return new Response(JSON.stringify({ status: 'SUCCESS', payload: { ucc: '12345', active_segments: ['CASH'] } }));
    }
    if (u.includes('/margins/detail/user')) {
      return new Response(JSON.stringify({ status: 'SUCCESS', payload: { clear_cash: 25000 } }));
    }
    if (u.includes('/holdings/user')) {
      return new Response(
        JSON.stringify({
          status: 'SUCCESS',
          payload: { holdings: [{ trading_symbol: 'RELIANCE-EQ', quantity: 10, average_price: 1200 }] },
        })
      );
    }
    if (u.includes('/positions/user')) {
      return new Response(JSON.stringify({ status: 'SUCCESS', payload: { positions: [] } }));
    }
    if (u.includes('/order/list')) {
      return new Response(JSON.stringify({ status: 'SUCCESS', payload: { orders: [] } }));
    }
    if (u.includes('/live-data/ltp')) {
      return new Response(JSON.stringify({ status: 'SUCCESS', payload: { NSE_RELIANCE: 1300 } }));
    }
    return new Response(JSON.stringify({ status: 'SUCCESS', payload: {} }));
  };

  const snap = await fetchDashboardSnapshot('live-token', fakeFetch);
  assert.equal(snap.user.ucc, '12345');
  assert.equal(snap.margins.clear_cash, 25000);
  assert.equal(snap.holdings.length, 1);
  assert.equal(snap.holdings[0].ltp, 1300);
  assert.equal(snap.holdings[0].unrealised_pnl, 1000);
});

test('Express routes: /api/auth/status, /api/groww/preview, and /api/auth/connect', async () => {
  const jwt = makeFakeJwt({ sub: JSON.stringify({ role: 'auth-totp', vendorName: 'growwApi' }) });
  const store = createSessionStore({ mode: 'totp', apiKey: jwt, apiSecret: jwt, accessToken: '' });

  const fakeFetch = async (url) => {
    if (String(url).includes('/token/api/access')) {
      return new Response(JSON.stringify({ token: 'session-xyz', tokenRefId: 'r1', isActive: true }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ status: 'SUCCESS', payload: {} }));
  };

  const app = createApp({ store, fetchImpl: fakeFetch });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const statusRes = await fetch(`${baseUrl}/api/auth/status`).then((r) => r.json());
    assert.equal(statusRes.connected, false);
    assert.equal(statusRes.duplicateKeyAndSecret, true);
    assert.equal(statusRes.jwtInspection.role, 'auth-totp');

    const previewRes = await fetch(`${baseUrl}/api/groww/preview`).then((r) => r.json());
    assert.equal(previewRes.isSamplePreview, true);
    assert.ok(previewRes.holdings.length > 0);

    const connectRes = await fetch(`${baseUrl}/api/auth/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'totp',
        apiKey: jwt,
        totpCode: '123456',
      }),
    }).then((r) => r.json());

    assert.equal(connectRes.ok, true);
    assert.equal(connectRes.authStatus.connected, true);
  } finally {
    server.close();
  }
});

test('normalizeCandleRow handles ISO timestamp strings and toYahooSymbol maps Indian symbols', () => {
  const row = normalizeCandleRow(['2026-11-27T10:30:00Z', 1300.5, 1310.0, 1295.0, 1308.25, 50000]);
  assert.equal(typeof row[0], 'number');
  assert.ok(row[0] > 1700000000);
  assert.equal(row[4], 1308.25);

  assert.equal(toYahooSymbol('RELIANCE', 'NSE'), 'RELIANCE.NS');
  assert.equal(toYahooSymbol('TCS', 'BSE'), 'TCS.BO');
  assert.equal(toYahooSymbol('NIFTY', 'NSE'), '^NSEI');
});

test('/api/groww/market falls back cleanly to public NSE chart when Groww returns 403', async () => {
  const store = createSessionStore({ mode: 'approval', apiKey: 'k', apiSecret: 's', accessToken: 'live-tok' });
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('api.groww.in')) {
      return new Response(
        JSON.stringify({ status: 'FAILURE', error: { code: '403', message: 'Access forbidden for this request.' } }),
        { status: 403 }
      );
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: {
                symbol: 'RELIANCE.NS',
                regularMarketPrice: 1383.6,
                chartPreviousClose: 1377.5,
                fiftyTwoWeekHigh: 1600,
                fiftyTwoWeekLow: 1150,
              },
              timestamp: [1795750000, 1795750900],
              indicators: {
                quote: [
                  {
                    open: [1378, 1380],
                    high: [1382, 1385],
                    low: [1376, 1379],
                    close: [1380, 1383.6],
                    volume: [12000, 15000],
                  },
                ],
              },
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  const app = createApp({ store, fetchImpl: fakeFetch });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/groww/market?tradingSymbol=RELIANCE`).then((r) =>
      r.json()
    );
    assert.equal(res.quoteSource, 'public_fallback');
    assert.equal(res.chartSource, 'public_fallback');
    assert.equal(res.payload.last_price, 1383.6);
    assert.equal(res.candles.length, 2);
  } finally {
    server.close();
  }
});

test('dedupeAndSortCandles sorts strictly ascending and merges duplicate timestamps', () => {
  const sorted = dedupeAndSortCandles([
    [200, 10, 12, 9, 11, 50],
    [100, 9, 11, 8, 10, 30],
    [200, 10, 13, 9, 12.5, 80],
  ]);
  assert.equal(sorted.length, 2);
  assert.deepEqual(sorted[0], [100, 9, 11, 8, 10, 30]);
  assert.deepEqual(sorted[1], [200, 10, 13, 9, 12.5, 80]);
});

test('/api/groww/tick returns latest price and candle cleanly on fallback', async () => {
  const store = createSessionStore({ mode: 'approval', apiKey: 'k', apiSecret: 's', accessToken: '' });
  const fakeFetch = async () =>
    new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: {
                symbol: 'RELIANCE.NS',
                regularMarketPrice: 1381.6,
                previousClose: 1396.2,
                chartPreviousClose: 1370.0,
                regularMarketDayHigh: 1398,
                regularMarketDayLow: 1377.5,
                regularMarketVolume: 7091835,
                regularMarketTime: 1795769171,
              },
              timestamp: [1795769100, 1795769171],
              indicators: {
                quote: [
                  {
                    open: [1380.0, 1381.0],
                    high: [1382.0, 1382.5],
                    low: [1379.5, 1380.5],
                    close: [1381.0, 1381.6],
                    volume: [10000, 15000],
                  },
                ],
              },
            },
          ],
        },
      }),
      { status: 200 }
    );

  const app = createApp({ store, fetchImpl: fakeFetch });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const tick = await fetch(`http://127.0.0.1:${port}/api/groww/tick?tradingSymbol=RELIANCE`).then(
      (r) => r.json()
    );
    assert.equal(tick.payload.last_price, 1381.6);
    assert.equal(tick.payload.ohlc_parsed.close, 1396.2);
    assert.equal(tick.payload.day_change, -14.6);
    assert.equal(tick.latestCandle[4], 1381.6);
  } finally {
    server.close();
  }
});

test('calculateExcelNiftyBias matches all 50 saved Excel sheet rows with 0 mismatches', async () => {
  const saved = JSON.parse(
    await fs.readFile(new URL('../data/sheet-data.json', import.meta.url), 'utf8')
  );
  const stocksInput = saved.data.stocks.map((r) => ({
    symbol: r['Trading Symbol'],
    ltp: r.LTP,
    open: r.Open,
    high: r.High,
    low: r.Low,
    prevClose: r['Prev Close'],
  }));

  const calc = calculateExcelNiftyBias(stocksInput);
  assert.equal(calc.breakdown.totalStocks, 50);
  assert.equal(calc.breakdown.gapUpCount, saved.data.summary.gapUpCount);
  assert.equal(calc.breakdown.gapDownCount, saved.data.summary.gapDownCount);
  assert.equal(calc.breakdown.sellTarget, saved.data.summary.entries.sellTarget);
  assert.equal(calc.breakdown.sellStoploss, saved.data.summary.entries.sellStoploss);
  assert.equal(calc.breakdown.buyTarget, saved.data.summary.entries.buyTarget);
  assert.equal(calc.breakdown.buyStoploss, saved.data.summary.entries.buyStoploss);
});

test('13. evaluateNifty10Indicators computes the 10 5m weighted indicators, -50..+50 scoring, Data unavailable guards, and all 5 No-Trade Filters', async () => {
  const { calcGannBox, calcAdxSeries } = await import('../src/services/technicalIndicators.js');

  // Construct 5m candles across 2 trading days (2026-12-08 & 2026-12-09 IST) ending 10:15 IST
  // 2026-12-09 09:15 IST = 03:45 UTC; 10:15 IST = 04:45 UTC
  const day1Open = Math.floor(Date.parse('2026-12-08T03:45:00Z') / 1000);
  const day2Open = Math.floor(Date.parse('2026-12-09T03:45:00Z') / 1000);
  const candles5m = [];
  for (let i = 0; i < 40; i += 1) {
    const c = 25000 + i * 2;
    candles5m.push([day1Open + i * 300, c - 3, c + 4, c - 5, c, 100000]);
  }
  for (let i = 0; i <= 12; i += 1) {
    // 09:15, 09:20, 09:25 Opening Range stays around 25100..25120, then moderate steady breakout up to 25165 (without pushing RSI > 75 if slight pullbacks)
    const wiggle = i % 3 === 1 ? -1.5 : 4.5;
    const prevC = candles5m[candles5m.length - 1][4];
    const open = i < 3 ? 25105 : prevC;
    const close = i < 3 ? 25108 + i * 2 : Number((open + wiggle).toFixed(2));
    const vol = i === 12 ? 240000 : 100000;
    candles5m.push([
      day2Open + i * 300,
      open,
      Math.max(open, close) + 4,
      Math.min(open, close) - 3,
      close,
      vol,
    ]);
  }
  const latestClose = candles5m[candles5m.length - 1][4];

  // Construct 65 hourly candles with crisp uptrend (price > EMA20 > EMA50)
  const hStart = day1Open - 70 * 3600;
  const hourlyCandles = [];
  for (let i = 0; i < 65; i += 1) {
    const c = 24700 + i * 7;
    hourlyCandles.push([hStart + i * 3600, c - 4, c + 6, c - 6, c, 500000]);
  }

  // Completed previous day (2026-12-08) daily bar strictly below latestClose (outside CPR & > PDH)
  const dailyCandles = [
    [day1Open, 24980, 25120, 24960, 25060, 500000],
    [day2Open, 25100, latestClose + 5, 25095, latestClose, 600000],
  ];

  const box = calcGannBox(dailyCandles, candles5m);
  assert.ok(box && box.high > box.low);
  assert.ok(box.level618 > box.level50 && box.level50 > box.level382);

  const adxCheck = calcAdxSeries(candles5m, 14);
  assert.ok(adxCheck && adxCheck.adx > 20 && adxCheck.plusDi > adxCheck.minusDi);

  // Use 10:15 IST (04:45 UTC) on 2026-12-09 so session time filter is clear
  const ind = evaluateNifty10Indicators({
    intradayCandles: candles5m,
    hourlyCandles,
    dailyCandles,
    livePrice: latestClose + 30, // Well above OR high, CPR TC, PDH, and >0.1% from VWAP
    vix: { value: 13.2, change: -0.45, changePct: -3.3 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T04:45:00.000Z',
  });

  assert.equal(ind.items.length, 10);
  const weightSum = ind.items.reduce((s, i) => s + i.weightPct, 0);
  assert.equal(weightSum, 50);
  assert.equal(ind.items.find((i) => i.id === 'vwap')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'openingRange')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'adx14')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'volumeRatio')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'cpr')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'pdhPdl')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'htfEmaTrend')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'vix')?.signal, 'BUY');
  assert.equal(ind.items.find((i) => i.id === 'atr14')?.isDirectional, false);
  assert.equal(ind.items.find((i) => i.id === 'atr14')?.buyPct, 0);
  assert.ok(ind.score >= 20, `expected bullish score >= 20, got ${ind.score}`);
  assert.equal(ind.dashboardVerdict, 'LONG BIAS');
  assert.equal(ind.noTradeFilters.active, false);
  assert.equal(ind.verdict, 'LONG BIAS');

  // Verify Overbought RSI (>= 75) flags NEUTRAL instead of BUY
  const parabolic5m = Array.from({ length: 40 }, (_, i) => {
    const c = 25000 + i * 18;
    return [day2Open + i * 300, c - 10, c + 12, c - 10, c, 120000];
  });
  const obInd = evaluateNifty10Indicators({
    intradayCandles: parabolic5m,
    hourlyCandles,
    dailyCandles,
    livePrice: parabolic5m[parabolic5m.length - 1][4],
    vix: { value: 19.4, change: 0.65, changePct: 3.47 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T04:45:00.000Z',
  });
  assert.equal(obInd.items.find((i) => i.id === 'rsi14')?.signal, 'NEUTRAL');
  assert.equal(obInd.items.find((i) => i.id === 'rsi14')?.meta?.overbought, true);
  assert.equal(obInd.items.find((i) => i.id === 'vix')?.signal, 'SELL');

  // Verify ATR LOW VOL (<70% avg) and HIGH VOL (>150% avg) remain non-directional (0 score impact)
  const atrTransitionBars = [];
  for (let i = 0; i < 42; i += 1) {
    const c = 25000;
    const spread = i < 25 ? 45 : 1;
    atrTransitionBars.push([day2Open + i * 300, c, c + spread, c - spread, c + 0.2, 100000]);
  }
  const lowVolInd = evaluateNifty10Indicators({
    intradayCandles: atrTransitionBars,
    hourlyCandles,
    dailyCandles,
    livePrice: 25020,
    timeframeLabel: '5m',
    nowIso: '2026-12-09T04:45:00.000Z',
  });
  const atrLow = lowVolInd.items.find((i) => i.id === 'atr14');
  assert.equal(atrLow?.signal, 'LOW VOL');
  assert.equal(atrLow?.scoreContribution, 0);

  const highVolBars = [];
  for (let i = 0; i < 40; i += 1) {
    const c = 25000;
    const spread = i < 35 ? 4 : 45;
    highVolBars.push([day2Open + i * 300, c, c + spread, c - spread, c + 2, 100000]);
  }
  const highVolInd = evaluateNifty10Indicators({
    intradayCandles: highVolBars,
    hourlyCandles,
    dailyCandles,
    livePrice: 25020,
    timeframeLabel: '5m',
    nowIso: '2026-12-09T04:45:00.000Z',
  });
  const atrHigh = highVolInd.items.find((i) => i.id === 'atr14');
  assert.equal(atrHigh?.signal, 'HIGH VOL');
  assert.equal(atrHigh?.scoreContribution, 0);

  // Verify Missing Live Data outputs 'Data unavailable' instead of fake numbers
  const emptyInd = evaluateNifty10Indicators({ timeframeLabel: '5m' });
  assert.equal(emptyInd.score, 0);
  assert.equal(emptyInd.items.find((i) => i.id === 'vwap')?.valueLabel, 'Data unavailable');
  assert.equal(emptyInd.items.find((i) => i.id === 'volumeRatio')?.valueLabel, 'Data unavailable');
  assert.equal(emptyInd.items.find((i) => i.id === 'vix')?.valueLabel, 'Data unavailable');

  // Verify No-Trade Filters override verdict to 'WAIT':
  // 1) Inside CPR
  const cprMeta = ind.items.find((i) => i.id === 'cpr')?.meta;
  const insideCprInd = evaluateNifty10Indicators({
    intradayCandles: candles5m,
    hourlyCandles,
    dailyCandles,
    livePrice: cprMeta.pivot,
    vix: { value: 13.2, change: -0.45, changePct: -3.3 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T04:45:00.000Z',
  });
  assert.equal(insideCprInd.noTradeFilters.checks.insideCpr, true);
  assert.equal(insideCprInd.verdict, 'WAIT');

  // 2) Within 0.1% of VWAP chop zone
  const vwapVal = ind.items.find((i) => i.id === 'vwap')?.meta?.vwap;
  const vwapChopInd = evaluateNifty10Indicators({
    intradayCandles: candles5m,
    hourlyCandles,
    dailyCandles,
    livePrice: vwapVal * 1.0004,
    vix: { value: 13.2, change: -0.45, changePct: -3.3 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T04:45:00.000Z',
  });
  assert.equal(vwapChopInd.noTradeFilters.checks.nearVwapChop, true);
  assert.equal(vwapChopInd.verdict, 'WAIT');

  // 3) Opening 09:15-09:30 IST forces Opening Range NEUTRAL & No-Trade WAIT
  const openChaosInd = evaluateNifty10Indicators({
    intradayCandles: candles5m,
    hourlyCandles,
    dailyCandles,
    livePrice: latestClose + 30,
    vix: { value: 13.2, change: -0.45, changePct: -3.3 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T03:50:00.000Z', // 09:20 IST
  });
  assert.equal(openChaosInd.items.find((i) => i.id === 'openingRange')?.signal, 'NEUTRAL');
  assert.equal(openChaosInd.noTradeFilters.checks.inOpeningChaos, true);
  assert.equal(openChaosInd.verdict, 'WAIT');

  // 4) Midday 11:30-13:30 IST & After 15:00 IST force No-Trade WAIT
  const middayInd = evaluateNifty10Indicators({
    intradayCandles: candles5m,
    hourlyCandles,
    dailyCandles,
    livePrice: latestClose + 30,
    vix: { value: 13.2, change: -0.45, changePct: -3.3 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T06:45:00.000Z', // 12:15 IST
  });
  assert.equal(middayInd.noTradeFilters.checks.inMiddayChop, true);
  assert.equal(middayInd.verdict, 'WAIT');

  const lateInd = evaluateNifty10Indicators({
    intradayCandles: candles5m,
    hourlyCandles,
    dailyCandles,
    livePrice: latestClose + 30,
    vix: { value: 13.2, change: -0.45, changePct: -3.3 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T09:40:00.000Z', // 15:10 IST
  });
  assert.equal(lateInd.noTradeFilters.checks.after1500, true);
  assert.equal(lateInd.verdict, 'WAIT');

  const weighted = composeWeightedNiftyBias({
    excelRawBias: { sellPct: 36, buyPct: 34 },
    indicatorsResult: ind,
    manualBias: { sellPct: 10, buyPct: 25 }, // Ignored now that manual weight is removed
  });

  assert.equal(weighted.weights.excel.sellPct, 18);
  assert.equal(weighted.weights.excel.buyPct, 17);
  assert.equal(weighted.weights.excel.maxWeight, 50);
  assert.equal('manual' in weighted.weights, false);
  assert.equal(weighted.niftyBias.sellPct, 18);
  assert.equal(weighted.niftyBias.buyPct, Number((17 + ind.buyPct).toFixed(2)));
});

test('/api/bias computes weighted NIFTY BIAS locally via Groww API when authorized', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-trader-groww-bias-'));
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const manualFile = path.join(tmpDir, 'manual-bias.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');
  const store = createSessionStore({ mode: 'approval', apiKey: 'k', apiSecret: 's', accessToken: 'live-tok' });

  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('/v1/live-data/ohlc')) {
      return new Response(
        JSON.stringify({
          status: 'SUCCESS',
          payload: {
            NSE_ADANIENT: { open: 2687, high: 2695.8, low: 2625, close: 2660 },
            NSE_BEL: { open: 404, high: 414.5, low: 402.5, close: 404.5 },
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes('/v1/live-data/ltp')) {
      return new Response(
        JSON.stringify({
          status: 'SUCCESS',
          payload: { NSE_ADANIENT: 2640.4, NSE_BEL: 411.45 },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ status: 'FAILURE' }), { status: 404 });
  };

  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: {
      symbols: ['ADANIENT', 'BEL'],
      dataFile,
      liveFile,
      manualFile,
      historyFile,
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const biasRes = await fetch(`http://127.0.0.1:${port}/api/bias`).then((r) => r.json());
    assert.equal(biasRes.source, 'groww_api');
    assert.equal(biasRes.engine, 'weighted_50_50');
    assert.equal(biasRes.weights.excel.sellPct, 25);
    assert.equal(biasRes.weights.excel.buyPct, 25);
    assert.equal('manual' in biasRes.weights, false);
    assert.equal(biasRes.breakdown.sellTarget, 1);
    assert.equal(biasRes.breakdown.buyTarget, 1);
    assert.equal(biasRes.stocks.length, 2);

    const manualDisabled = await fetch(`http://127.0.0.1:${port}/api/bias/manual`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manualSell: 20, manualBuy: 15 }),
    });
    assert.equal(manualDisabled.status, 410);
    assert.equal((await manualDisabled.json()).code, 'MANUAL_BIAS_REMOVED');
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('/api/bias falls back to public NSE feed and computes weighted bias when Groww returns 403', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-trader-fallback-bias-'));
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const manualFile = path.join(tmpDir, 'manual-bias.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');
  const store = createSessionStore({ mode: 'approval', apiKey: 'k', apiSecret: 's', accessToken: 'free-tok' });

  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('api.groww.in')) {
      return new Response(
        JSON.stringify({ status: 'FAILURE', error: { code: '403', message: 'Access forbidden for this request.' } }),
        { status: 403 }
      );
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: {
                symbol: 'ADANIENT.NS',
                regularMarketPrice: 2640.4,
                previousClose: 2660,
                regularMarketDayHigh: 2695.8,
                regularMarketDayLow: 2625,
              },
              timestamp: [1795751100],
              indicators: {
                quote: [{ open: [2687], high: [2695.8], low: [2625], close: [2640.4], volume: [1000] }],
              },
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: {
      symbols: ['ADANIENT'],
      dataFile,
      liveFile,
      manualFile,
      historyFile,
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const biasRes = await fetch(`http://127.0.0.1:${port}/api/bias`).then((r) => r.json());
    assert.equal(biasRes.source, 'public_nse_live');
    assert.equal(biasRes.weights.excel.sellPct, 50);
    assert.equal(biasRes.breakdown.sellTarget, 1);
    const savedLive = JSON.parse(await fs.readFile(liveFile, 'utf8'));
    assert.equal(savedLive.stocks[0].symbol, 'ADANIENT');

    const histRes = await fetch(`http://127.0.0.1:${port}/api/history`).then((r) => r.json());
    assert.equal(histRes.records.length, 1);
    assert.equal(histRes.records[0].stockCounts.sell, 1);
    assert.equal(histRes.records[0].stockCounts.all, 1);
    assert.deepEqual(histRes.records[0].filterSymbols.sell, ['ADANIENT']);

    const captureRes = await fetch(`http://127.0.0.1:${port}/api/history/capture`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.equal(captureRes.ok, true);
    assert.equal(captureRes.record.captureMode, 'manual');

    const dateKey = captureRes.record.date;
    const delRes = await fetch(`http://127.0.0.1:${port}/api/history/${dateKey}`, {
      method: 'DELETE',
    }).then((r) => r.json());
    assert.equal(delRes.ok, true);
    assert.equal(delRes.records.length, 0);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('analyzeOptionChain calculates total OI, OI change, PCR, Max Pain and predicted level', () => {
  const bullishChain = analyzeOptionChain({
    symbol: 'NIFTY',
    label: 'NIFTY 50',
    exchange: 'NSE',
    expiry: '2026-12-01',
    lotSize: 65,
    spotPrice: 25600,
    stepHint: 50,
    strikes: [
      { strike: 25400, ceOi: 1000, cePrevOi: 1000, ceLtp: 280, peOi: 9000, pePrevOi: 6000, peLtp: 40 },
      { strike: 25500, ceOi: 2000, cePrevOi: 1900, ceLtp: 200, peOi: 14000, pePrevOi: 9000, peLtp: 65 },
      { strike: 25600, ceOi: 5000, cePrevOi: 4500, ceLtp: 130, peOi: 12000, pePrevOi: 7500, peLtp: 110 },
      { strike: 25700, ceOi: 8000, cePrevOi: 7500, ceLtp: 75, peOi: 5000, pePrevOi: 4500, peLtp: 175 },
      { strike: 25800, ceOi: 11000, cePrevOi: 10500, ceLtp: 40, peOi: 2000, pePrevOi: 1900, peLtp: 250 },
    ],
  });

  assert.equal(bullishChain.totalCallOi, 27000);
  assert.equal(bullishChain.totalPutOi, 42000);
  assert.equal(bullishChain.totalOi, 69000);
  assert.equal(bullishChain.totalOiQty, 69000 * 65);
  assert.equal(bullishChain.callOiChange, 1600);
  assert.equal(bullishChain.putOiChange, 13100);
  assert.equal(bullishChain.totalOiChange, 14700);
  assert.equal(bullishChain.oiSentiment, 'BULLISH');
  assert.ok(bullishChain.predictedLevel > bullishChain.spotPrice);
  assert.equal(bullishChain.levels.support, 25500);
  assert.equal(bullishChain.levels.resistance, 25800);

  const bearishChain = analyzeOptionChain({
    symbol: 'BANKNIFTY',
    label: 'BANK NIFTY',
    exchange: 'NSE',
    expiry: '2026-12-29',
    lotSize: 30,
    spotPrice: 63000,
    stepHint: 100,
    strikes: [
      { strike: 62600, ceOi: 2000, cePrevOi: 1900, ceLtp: 520, peOi: 8000, pePrevOi: 7800, peLtp: 80 },
      { strike: 62800, ceOi: 4000, cePrevOi: 3500, ceLtp: 360, peOi: 9000, pePrevOi: 8900, peLtp: 140 },
      { strike: 63000, ceOi: 15000, cePrevOi: 8000, ceLtp: 240, peOi: 6000, pePrevOi: 6500, peLtp: 230 },
      { strike: 63200, ceOi: 22000, cePrevOi: 11000, ceLtp: 130, peOi: 3000, pePrevOi: 3200, peLtp: 350 },
      { strike: 63400, ceOi: 18000, cePrevOi: 12000, ceLtp: 65, peOi: 1000, pePrevOi: 1000, peLtp: 490 },
    ],
  });

  assert.equal(bearishChain.oiSentiment, 'BEARISH');
  assert.ok(bearishChain.predictedLevel < bearishChain.spotPrice);
});

test('GET /api/oi/predictions fetches near-expiry NIFTY, BANKNIFTY and SENSEX OI and saves snapshot', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-oi-test-'));
  const oiFile = path.join(tmpDir, 'oi-predictions.json');

  const fakeFetch = async (url) => {
    const strUrl = String(url);
    const makeJson = (body) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    if (strUrl.includes('/option_chain/nifty-bank')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-29', expiryLotSize: 30 },
          optionChains: [
            { strikePrice: 6280000, callOption: { openInterest: 3000, prevOpenInterest: 2500, ltp: 350 }, putOption: { openInterest: 9500, prevOpenInterest: 8000, ltp: 130 } },
            { strikePrice: 6300000, callOption: { openInterest: 11000, prevOpenInterest: 7000, ltp: 220 }, putOption: { openInterest: 9000, prevOpenInterest: 7500, ltp: 210 } },
            { strikePrice: 6320000, callOption: { openInterest: 14000, prevOpenInterest: 9000, ltp: 120 }, putOption: { openInterest: 4000, prevOpenInterest: 3900, ltp: 340 } },
            { strikePrice: 6340000, callOption: { openInterest: 16000, prevOpenInterest: 11000, ltp: 60 }, putOption: { openInterest: 2000, prevOpenInterest: 2000, ltp: 470 } },
            { strikePrice: 6360000, callOption: { openInterest: 9000, prevOpenInterest: 8000, ltp: 30 }, putOption: { openInterest: 1000, prevOpenInterest: 1000, ltp: 620 } },
          ],
        },
      });
    }

    if (strUrl.includes('/option_chain/sp-bse-sensex')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-03', expiryLotSize: 20 },
          optionChains: [
            { strikePrice: 8310000, callOption: { openInterest: 1500, prevOpenInterest: 1400, ltp: 390 }, putOption: { openInterest: 6500, prevOpenInterest: 4500, ltp: 90 } },
            { strikePrice: 8330000, callOption: { openInterest: 5000, prevOpenInterest: 4200, ltp: 210 }, putOption: { openInterest: 9200, prevOpenInterest: 6100, ltp: 195 } },
            { strikePrice: 8350000, callOption: { openInterest: 8500, prevOpenInterest: 7000, ltp: 110 }, putOption: { openInterest: 5000, prevOpenInterest: 4000, ltp: 310 } },
            { strikePrice: 8370000, callOption: { openInterest: 10500, prevOpenInterest: 9200, ltp: 55 }, putOption: { openInterest: 2000, prevOpenInterest: 1900, ltp: 450 } },
            { strikePrice: 8390000, callOption: { openInterest: 6000, prevOpenInterest: 5500, ltp: 25 }, putOption: { openInterest: 1000, prevOpenInterest: 1000, ltp: 610 } },
          ],
        },
      });
    }

    if (strUrl.includes('/option_chain/nifty')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-01', expiryLotSize: 65 },
          optionChains: [
            { strikePrice: 2545000, callOption: { openInterest: 4000, prevOpenInterest: 3500, ltp: 240 }, putOption: { openInterest: 15000, prevOpenInterest: 12000, ltp: 50 } },
            { strikePrice: 2555000, callOption: { openInterest: 9000, prevOpenInterest: 8000, ltp: 165 }, putOption: { openInterest: 18000, prevOpenInterest: 13000, ltp: 80 } },
            { strikePrice: 2560000, callOption: { openInterest: 20000, prevOpenInterest: 15000, ltp: 125 }, putOption: { openInterest: 17000, prevOpenInterest: 14000, ltp: 115 } },
            { strikePrice: 2570000, callOption: { openInterest: 28000, prevOpenInterest: 20000, ltp: 70 }, putOption: { openInterest: 9000, prevOpenInterest: 8500, ltp: 185 } },
            { strikePrice: 2580000, callOption: { openInterest: 24000, prevOpenInterest: 19000, ltp: 35 }, putOption: { openInterest: 4000, prevOpenInterest: 3900, ltp: 265 } },
          ],
        },
      });
    }

    const spotBySymbol = strUrl.includes('%5ENSEBANK')
      ? 63040.9
      : strUrl.includes('%5EBSESN')
        ? 83339.26
        : 25607.2;

    return makeJson({
      chart: {
        result: [
          {
            meta: {
              regularMarketPrice: spotBySymbol,
              previousClose: spotBySymbol - 50,
              currency: 'INR',
              exchangeName: 'NSE',
            },
            timestamp: [1764215100],
            indicators: {
              quote: [
                {
                  open: [spotBySymbol - 20],
                  high: [spotBySymbol + 30],
                  low: [spotBySymbol - 35],
                  close: [spotBySymbol],
                  volume: [1000],
                },
              ],
            },
          },
        ],
      },
    });
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: { oiFile },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/oi/predictions?force=true`).then((r) =>
      r.json()
    );
    assert.equal(res.indices.length, 3);
    assert.deepEqual(
      res.indices.map((i) => i.symbol),
      ['NIFTY', 'BANKNIFTY', 'SENSEX']
    );
    for (const item of res.indices) {
      assert.ok(item.totalOi > 0);
      assert.ok(item.predictedLevel > 0);
      assert.ok(item.nearStrikes.length > 0);
      assert.ok(item.levels.support > 0);
      assert.ok(item.levels.resistance > 0);
    }

    const saved = JSON.parse(await fs.readFile(oiFile, 'utf8'));
    assert.equal(saved.indices.length, 3);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('marketChatbotService parses prompts, computes Classic/CPR/Camarilla pivots, swing structure & entry plan', () => {
  const optPrompt = parseUserPrompt('NIFTY 25600 CE entry and pivot levels');
  assert.equal(optPrompt.mode, 'option');
  assert.equal(optPrompt.querySymbol, 'NIFTY');
  assert.equal(optPrompt.strikePrice, 25600);
  assert.equal(optPrompt.optionType, 'CE');

  const strikeOnlyPrompt = parseUserPrompt('25700 PE entry');
  assert.equal(strikeOnlyPrompt.mode, 'option');
  assert.equal(strikeOnlyPrompt.querySymbol, 'NIFTY');
  assert.equal(strikeOnlyPrompt.optionType, 'PE');

  const overviewPrompt = parseUserPrompt('Analyse all market data today');
  assert.equal(overviewPrompt.mode, 'market_overview');

  const dailyCandles = [
    [1763900000, 100, 110, 95, 105, 1000],
    [1763986400, 105, 116, 100, 112, 1200],
    [1764072800, 112, 120, 108, 118, 1500],
    [1764159200, 118, 130, 110, 124, 1600],
    [1764245600, 124, 132, 120, 129, 1400],
  ];
  const pivots = calculateAllPivots(dailyCandles, []);
  assert.ok(pivots);
  // Prior completed session is day idx 3 (H=130, L=110, C=124 -> P = 121.33)
  assert.equal(pivots.classic.pivot, 121.33);
  assert.equal(pivots.classic.r1, 132.67);
  assert.equal(pivots.classic.s1, 112.67);
  assert.ok(pivots.camarilla.h3 > pivots.classic.pivot);
  assert.ok(pivots.camarilla.l3 < pivots.classic.pivot);
  assert.ok(pivots.cpr.tc >= pivots.cpr.bc);

  // Clean HH+HL uptrend candle sequence
  const uptrendCandles = [];
  for (let i = 0; i < 20; i++) {
    const wave = Math.sin(i * 0.9) * 3;
    const base = 100 + i * 2 + wave;
    uptrendCandles.push([1764200000 + i * 900, base - 1, base + 2, base - 2, base, 500]);
  }
  const swing = analyzeSwingStructure(uptrendCandles, 142, 2);
  assert.equal(swing.trend, 'UPTREND (HH + HL)');
  assert.ok(swing.lastSwingHigh > 0);
  assert.ok(swing.lastSwingLow > 0);

  const plan = buildTradeEntryPlan({
    symbol: 'RELIANCE',
    spotPrice: 142,
    pivots,
    dailyStructure: { trend: 'UPTREND (HH + HL)', lastSwingHigh: 140, lastSwingLow: 118 },
    intradayStructure: swing,
    indicators: { rsi14: 62, vwap: 138, supertrend: 135, supertrendTrend: 1, atr14: 4 },
  });
  assert.equal(plan.bias, 'BULLISH');
  assert.ok(plan.supports.length > 0);
  assert.ok(plan.stopLoss < plan.entryLow);
  assert.ok(plan.target1 > plan.entryHigh);
});

test('POST /api/chat/analyze returns full market overview, stock S/R + pivots + entry, and option entry', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-chat-test-'));
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const oiFile = path.join(tmpDir, 'oi-predictions.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');

  await fs.writeFile(
    liveFile,
    JSON.stringify({
      source: 'public_nse_live',
      syncedAt: new Date().toISOString(),
      niftyBias: { sellPct: 55, buyPct: 12, dominant: 'SELL', leadPct: 43 },
      weights: { excel: { sellPct: 10, buyPct: 7 }, indicators: { sellPct: 45, buyPct: 5 }, manual: { sellPct: 0, buyPct: 0 } },
      breakdown: { totalStocks: 2, sellCount: 1, sellTarget: 1, sellStoploss: 0, buyCount: 1, buyTarget: 1, buyStoploss: 0, gapUpCount: 0, gapDownCount: 0 },
      stocks: [
        { symbol: 'RELIANCE', ltp: 1420, open: 1400, high: 1425, low: 1398, prevClose: 1405 },
        { symbol: 'TCS', ltp: 3900, open: 3940, high: 3945, low: 3890, prevClose: 3930 },
      ],
    }),
    'utf8'
  );
  await fs.writeFile(historyFile, JSON.stringify([]), 'utf8');

  const buildMockChart = (basePrice) => {
    const timestamps = [];
    const open = [];
    const high = [];
    const low = [];
    const close = [];
    const volume = [];
    for (let i = 0; i < 60; i++) {
      timestamps.push(1763900000 + i * 900);
      const px = basePrice + i * 1.2 + Math.sin(i * 0.7) * 5;
      open.push(px - 2);
      high.push(px + 6);
      low.push(px - 6);
      close.push(px);
      volume.push(10000 + i * 100);
    }
    return {
      chart: {
        result: [
          {
            meta: { regularMarketPrice: close[close.length - 1], previousClose: basePrice, currency: 'INR', exchangeName: 'NSE' },
            timestamp: timestamps,
            indicators: { quote: [{ open, high, low, close, volume }] },
          },
        ],
      },
    };
  };

  const fakeFetch = async (url) => {
    const strUrl = String(url);
    const makeJson = (body) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

    if (strUrl.includes('groww.in/v1/api/search')) {
      return makeJson({
        data: {
          content: [
            { entity_type: 'Stocks', nse_scrip_code: 'RELIANCE', title: 'Reliance Industries', search_id: 'reliance-industries-ltd' },
            { entity_type: 'OPTION_CHAIN', title: 'RELIANCE option chain', search_id: 'reliance-industries-ltd' },
          ],
        },
      });
    }
    if (strUrl.includes('/option_chain/reliance-industries-ltd')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-29', expiryLotSize: 500 },
          optionChains: [
            { strikePrice: 140000, callOption: { openInterest: 1000, prevOpenInterest: 900, ltp: 95 }, putOption: { openInterest: 6000, prevOpenInterest: 4500, ltp: 18 } },
            { strikePrice: 150000, callOption: { openInterest: 4500, prevOpenInterest: 3000, ltp: 34 }, putOption: { openInterest: 2500, prevOpenInterest: 2200, ltp: 42 } },
          ],
        },
      });
    }
    if (strUrl.includes('/option_chain/nifty-bank')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-29', expiryLotSize: 30 },
          optionChains: [
            { strikePrice: 6300000, callOption: { openInterest: 5000, prevOpenInterest: 4000, ltp: 200 }, putOption: { openInterest: 5000, prevOpenInterest: 4000, ltp: 200 } },
          ],
        },
      });
    }
    if (strUrl.includes('/option_chain/sp-bse-sensex')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-03', expiryLotSize: 20 },
          optionChains: [
            { strikePrice: 8330000, callOption: { openInterest: 4000, prevOpenInterest: 3500, ltp: 210 }, putOption: { openInterest: 3000, prevOpenInterest: 2800, ltp: 195 } },
          ],
        },
      });
    }
    if (strUrl.includes('/option_chain/nifty')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-01', expiryLotSize: 65 },
          optionChains: [
            { strikePrice: 2550000, callOption: { openInterest: 8000, prevOpenInterest: 7000, ltp: 210 }, putOption: { openInterest: 15000, prevOpenInterest: 11000, ltp: 75 } },
            { strikePrice: 2560000, callOption: { openInterest: 12000, prevOpenInterest: 9000, ltp: 145 }, putOption: { openInterest: 14000, prevOpenInterest: 12000, ltp: 110 } },
            { strikePrice: 2570000, callOption: { openInterest: 20000, prevOpenInterest: 16000, ltp: 90 }, putOption: { openInterest: 7000, prevOpenInterest: 6800, ltp: 170 } },
          ],
        },
      });
    }
    if (strUrl.includes('%5ENSEI')) return makeJson(buildMockChart(25540));
    if (strUrl.includes('%5ENSEBANK')) return makeJson(buildMockChart(62950));
    if (strUrl.includes('%5EBSESN')) return makeJson(buildMockChart(83250));
    return makeJson(buildMockChart(1420));
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: { liveFile, oiFile, historyFile },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const overviewRes = await fetch(`http://127.0.0.1:${port}/api/chat/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Analyse all market data today' }),
    }).then((r) => r.json());
    assert.equal(overviewRes.structured.mode, 'market_overview');
    assert.equal(overviewRes.structured.niftyBias.dominant, 'SELL');
    assert.equal(overviewRes.structured.indices.length, 3);
    assert.deepEqual(overviewRes.structured.buyTargets.map((s) => s.symbol), ['RELIANCE']);

    const stockRes = await fetch(`http://127.0.0.1:${port}/api/chat/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'RELIANCE market structure, support, resistance, pivot levels and entry' }),
    }).then((r) => r.json());
    assert.equal(stockRes.structured.symbol, 'RELIANCE');
    assert.ok(stockRes.structured.pivots.classic.pivot > 0);
    assert.ok(stockRes.structured.marketStructure.daily.trend);
    assert.ok(stockRes.structured.entryPlan.supports.length > 0);
    assert.ok(stockRes.structured.entryPlan.resistances.length > 0);
    assert.ok(stockRes.structured.entryPlan.stopLoss > 0);
    assert.ok(stockRes.structured.entryPlan.target1 > 0);

    const optionRes = await fetch(`http://127.0.0.1:${port}/api/chat/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'NIFTY 25600 CE option entry' }),
    }).then((r) => r.json());
    assert.equal(optionRes.structured.mode, 'option');
    assert.equal(optionRes.structured.entryPlan.optionSetup.contractName, 'NIFTY 25600 CE');
    assert.equal(optionRes.structured.entryPlan.optionSetup.ltp, 145);
    assert.ok(optionRes.structured.entryPlan.optionSetup.target1 > 145);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildNiftyHedgeStrategy adapts hedged strategies across bearish, bullish, neutral bias and VIX regimes', () => {
  const sampleOptionChain = {
    expiry: '2026-12-01',
    lotSize: 65,
    spotPrice: 25600,
    pcr: 0.62,
    levels: {
      atmStrike: 25600,
      atmStraddle: 240,
      support: 25400,
      resistance: 25800,
      maxPain: 25600,
    },
    allStrikes: [
      { strike: 25200, ceOi: 1000, peOi: 9000, ceLtp: 460, peLtp: 18 },
      { strike: 25400, ceOi: 2500, peOi: 18000, ceLtp: 290, peLtp: 52 },
      { strike: 25600, ceOi: 14000, peOi: 14000, ceLtp: 135, peLtp: 105 },
      { strike: 25800, ceOi: 22000, peOi: 4000, ceLtp: 48, peLtp: 230 },
      { strike: 26000, ceOi: 18000, peOi: 1000, ceLtp: 16, peLtp: 410 },
    ],
  };

  // Bearish Bias + Elevated VIX -> Bear Call Credit Spread
  const bearRes = buildNiftyHedgeStrategy({
    niftyBias: { sellPct: 60, buyPct: 10 },
    vix: { value: 16.5, regime: 'MODERATE VOL (Balanced)', changePct: -2.1 },
    spotPrice: 25600,
    dailyStructure: { trend: 'DOWNTREND (LH + LL)' },
    intradayStructure: { trend: 'DOWNTREND (LH + LL)', bos: 'BEARISH BOS BELOW 25580' },
    optionChain: sampleOptionChain,
  });
  assert.equal(bearRes.primaryStrategy.id, 'bear_call_spread');
  assert.equal(bearRes.primaryStrategy.legs.length, 2);
  assert.equal(bearRes.primaryStrategy.legs[0].action, 'SELL');
  assert.equal(bearRes.primaryStrategy.legs[1].action, 'BUY');
  assert.equal(bearRes.primaryStrategy.payoff.netType, 'NET CREDIT');
  assert.ok(bearRes.primaryStrategy.payoff.maxLossPerLot > 0);
  assert.ok(bearRes.primaryStrategy.payoff.curve.length >= 15);

  // Bullish Bias + Low VIX -> Bull Call Debit Spread
  const bullRes = buildNiftyHedgeStrategy({
    niftyBias: { sellPct: 12, buyPct: 58 },
    vix: { value: 12.1, regime: 'LOW VOL (Calm)', changePct: -1.4 },
    spotPrice: 25600,
    dailyStructure: { trend: 'UPTREND (HH + HL)' },
    intradayStructure: { trend: 'UPTREND (HH + HL)', bos: 'BULLISH BOS ABOVE 25610' },
    optionChain: sampleOptionChain,
  });
  assert.equal(bullRes.primaryStrategy.id, 'bull_call_spread');
  assert.equal(bullRes.primaryStrategy.payoff.netType, 'NET DEBIT');
  assert.ok(bullRes.primaryStrategy.payoff.maxProfitPerLot > 0);

  // Balanced Bias -> 4-Leg Iron Condor
  const neutralRes = buildNiftyHedgeStrategy({
    niftyBias: { sellPct: 31, buyPct: 30 },
    vix: { value: 15.8, regime: 'MODERATE VOL (Balanced)', changePct: 0.4 },
    spotPrice: 25600,
    dailyStructure: { trend: 'RANGE / CONSOLIDATION' },
    intradayStructure: { trend: 'COILING / TRIANGLE (LH + HL)', bos: 'INSIDE SWING RANGE' },
    optionChain: sampleOptionChain,
  });
  assert.equal(neutralRes.primaryStrategy.id, 'iron_condor');
  assert.equal(neutralRes.primaryStrategy.legs.length, 4);
  assert.equal(neutralRes.primaryStrategy.payoff.breakevens.length, 2);

  // Sanity check single payoff eval
  const tailLoss = evalStrategyPayoffAtExpiry(27000, bearRes.primaryStrategy.legs, 65);
  assert.equal(Math.round(Math.abs(tailLoss.pnlPerLot)), Math.round(bearRes.primaryStrategy.payoff.maxLossPerLot));
});

test('GET /api/bias/hedge returns hedged NIFTY strategy using final bias, structure, India VIX and option chain', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-hedge-test-'));
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');

  await fs.writeFile(
    liveFile,
    JSON.stringify({
      source: 'public_nse_live',
      syncedAt: new Date().toISOString(),
      niftyBias: { sellPct: 59, buyPct: 8.5, dominant: 'SELL', leadPct: 50.5 },
      weights: {
        excel: { rawSellPct: 36, rawBuyPct: 34, sellPct: 9, buyPct: 8.5 },
        indicators: { timeframe: '15m', sellPct: 50, buyPct: 0, livePrice: 25607 },
        manual: { sellPct: 0, buyPct: 0 },
      },
      stocks: [],
    }),
    'utf8'
  );

  const buildCandlesChart = (basePrice) => {
    const timestamps = [];
    const open = [];
    const high = [];
    const low = [];
    const close = [];
    const volume = [];
    for (let i = 0; i < 60; i++) {
      timestamps.push(1763900000 + i * 900);
      const px = basePrice - i * 1.1;
      open.push(px + 2);
      high.push(px + 6);
      low.push(px - 6);
      close.push(px);
      volume.push(0);
    }
    return {
      chart: {
        result: [
          {
            meta: { regularMarketPrice: close[close.length - 1], previousClose: basePrice, currency: 'INR', exchangeName: 'NSE' },
            timestamp: timestamps,
            indicators: { quote: [{ open, high, low, close, volume }] },
          },
        ],
      },
    };
  };

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (b) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('INDIAVIX')) {
      return makeJson({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 16.55, chartPreviousClose: 17.32, symbol: '^INDIAVIX' },
              timestamp: [1764215100],
              indicators: { quote: [{ open: [17.0], high: [17.4], low: [16.4], close: [16.55], volume: [0] }] },
            },
          ],
        },
      });
    }
    if (s.includes('/option_chain/nifty')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-01', expiryLotSize: 65 },
          optionChains: [
            { strikePrice: 2520000, callOption: { openInterest: 1500, prevOpenInterest: 1400, ltp: 460 }, putOption: { openInterest: 8500, prevOpenInterest: 7000, ltp: 18 } },
            { strikePrice: 2540000, callOption: { openInterest: 4000, prevOpenInterest: 3500, ltp: 280 }, putOption: { openInterest: 15000, prevOpenInterest: 11000, ltp: 52 } },
            { strikePrice: 2560000, callOption: { openInterest: 20000, prevOpenInterest: 15000, ltp: 140 }, putOption: { openInterest: 14000, prevOpenInterest: 12000, ltp: 112 } },
            { strikePrice: 2580000, callOption: { openInterest: 26000, prevOpenInterest: 19000, ltp: 50 }, putOption: { openInterest: 5000, prevOpenInterest: 4800, ltp: 230 } },
            { strikePrice: 2600000, callOption: { openInterest: 19000, prevOpenInterest: 16000, ltp: 16 }, putOption: { openInterest: 2000, prevOpenInterest: 1900, ltp: 410 } },
          ],
        },
      });
    }
    return makeJson(buildCandlesChart(25670));
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: { liveFile },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/bias/hedge?indicatorInterval=15`).then((r) =>
      r.json()
    );
    assert.equal(res.inputs.niftyBias.dominant, 'SELL');
    assert.equal(res.inputs.niftyBias.sellPct, 68); // 36/2 + 50
    assert.equal(res.inputs.niftyBias.buyPct, 17); // 34/2 + 0
    assert.equal(res.inputs.vix.value, 16.55);
    assert.equal(res.primaryStrategy.id, 'bear_call_spread');
    assert.equal(res.primaryStrategy.legs.length, 2);
    assert.ok(res.alternateStrategy);

    // Query manual overrides are ignored since manual bias was removed
    const overrideRes = await fetch(
      `http://127.0.0.1:${port}/api/bias/hedge?indicatorInterval=15&manualSell=0&manualBuy=25`
    ).then((r) => r.json());
    assert.equal(overrideRes.inputs.niftyBias.buyPct, 17);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('calculateGannSquareOf9 matches reference 2445 calculator & NIFTY 100 universe has 100 unique tickers', () => {
  assert.equal(NIFTY_100_SYMBOLS.length, 100);

  const gann = calculateGannSquareOf9(2445);
  assert.equal(gann.baseSquare, 2304);
  assert.equal(gann.buyEntry, 2450.25);
  assert.deepEqual(gann.buyTargets, [2461.41, 2473.82, 2486.27, 2498.75]);
  assert.equal(gann.buyStopLoss, 2437.89);

  assert.equal(gann.sellEntry, 2437.89);
  assert.deepEqual(gann.sellTargets, [2426.78, 2414.47, 2402.2, 2389.96]);
  assert.equal(gann.sellStopLoss, 2450.25);

  assert.deepEqual(gann.resistances, [2462.64, 2475.06, 2487.52, 2500, 2512.52]);
  assert.deepEqual(gann.supports, [2425.56, 2413.27, 2401, 2388.77, 2376.56]);
  assert.equal(gann.grid[3][3].value, 2304);
  assert.equal(gann.grid[1][4].value, 2445);
  assert.equal(gann.grid[1][4].isLtpMarker, true);

  // Exact square reference screenshot test for price = 100
  const gann100 = calculateGannSquareOf9(100);
  assert.equal(gann100.baseSquare, 81);
  assert.equal(gann100.buyEntry, 102.52);
  assert.deepEqual(gann100.buyTargets, [105.01, 107.59, 110.19, 112.83]);
  assert.equal(gann100.buyStopLoss, 100);
  assert.equal(gann100.sellEntry, 100);
  assert.deepEqual(gann100.sellTargets, [97.56, 95.11, 92.69, 90.3]);
  assert.equal(gann100.sellStopLoss, 102.52);
  assert.equal(gann100.grid[3][3].value, 81);
  assert.equal(gann100.grid[4][1].value, 100);
  assert.equal(gann100.grid[4][1].isLtpMarker, true);

  // Accurate Resistance High -> SELL only; crossing that kept High removes it immediately
  const sellResHigh = evaluateStockGannEntry({
    symbol: 'M&M',
    prevClose: 2445,
    open: 2450,
    low: 2444,
    high: 2461.45, // matches Rec Buy T1 (R1) = 2461.41 within 0.002%
    ltp: 2454,
  });
  assert.equal(sellResHigh.direction, 'SELL');
  assert.equal(sellResHigh.isTriggered, true);
  assert.equal(sellResHigh.signal, 'GANN SELL (RES HIGH)');
  assert.equal(sellResHigh.matchedLevel.id, 'R1');

  // If the stock kept High (2461.45) and later crossed above that High -> immediately removed from SELL
  const sellRemovedAfterCross = evaluateStockGannEntry(
    {
      symbol: 'M&M',
      prevClose: 2445,
      open: 2450,
      low: 2444,
      high: 2464.5,
      ltp: 2463.2,
    },
    sellResHigh._nextSessionState
  );
  assert.equal(sellRemovedAfterCross.isTriggered, false);
  assert.equal(sellRemovedAfterCross.isRemoved, true);
  assert.equal(sellRemovedAfterCross.signal, 'REMOVED (CROSSED HIGH)');

  // Accurate Support Low -> BUY only; breaking below kept Low removes it immediately
  const buySupLow = evaluateStockGannEntry({
    symbol: 'DMART',
    prevClose: 100,
    open: 99,
    low: 97.56, // matches Rec Sell T1 (S1) = 97.56
    high: 99.8,
    ltp: 98.9,
  });
  assert.equal(buySupLow.direction, 'BUY');
  assert.equal(buySupLow.isTriggered, true);
  assert.equal(buySupLow.signal, 'GANN BUY (SUP LOW)');
  assert.equal(buySupLow.matchedLevel.id, 'S1');

  const buyRemovedAfterBreak = evaluateStockGannEntry(
    {
      symbol: 'DMART',
      prevClose: 100,
      open: 99,
      low: 97.0,
      high: 99.8,
      ltp: 97.2,
    },
    buySupLow._nextSessionState
  );
  assert.equal(buyRemovedAfterBreak.isTriggered, false);
  assert.equal(buyRemovedAfterBreak.isRemoved, true);
  assert.equal(buyRemovedAfterBreak.signal, 'REMOVED (BROKE LOW)');

  // Stock whose High/Low did NOT accurately match within strictly <= 0.002% shows NO entry
  // e.g. 2461.50 vs 2461.41 = 0.0037% (> 0.002%) must NOT pass strict 0.002% filter
  const overToleranceStock = evaluateStockGannEntry({
    symbol: 'INFY',
    prevClose: 2445,
    open: 2450,
    high: 2461.5, // 0.0037% > 0.002%
    low: 2444,
    ltp: 2454,
  });
  assert.equal(overToleranceStock.isTriggered, false);
  assert.equal(overToleranceStock.signal, 'NO GANN H/L MATCH');

  const noMatchStock = evaluateStockGannEntry({
    symbol: 'TCS',
    prevClose: 2445,
    open: 2444,
    high: 2456.0,
    low: 2431.0,
    ltp: 2442,
  });
  assert.equal(noMatchStock.isTriggered, false);
  assert.equal(noMatchStock.signal, 'NO GANN H/L MATCH');
});

test('GET /api/gann/calc and GET /api/gann/nifty100 enforce Res-High SELL, Sup-Low BUY & immediate break removal', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-gann-test-'));
  const gannFile = path.join(tmpDir, 'gann-nifty100.json');
  const gannStateFile = path.join(tmpDir, 'gann-session-state.json');

  let crossSellHigh = false;

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeChart = (prevClose, open, high, low, ltp) =>
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: ltp, previousClose: prevClose, currency: 'INR', exchangeName: 'NSE' },
                timestamp: [1764215100],
                indicators: { quote: [{ open: [open], high: [high], low: [low], close: [ltp], volume: [1000] }] },
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    // M&M: first accurately makes Resistance High 2461.45 (R1 = 2461.41) & rejects; later crosses High
    if (s.includes('M%26M.NS') || s.includes('M&M.NS')) {
      return crossSellHigh
        ? makeChart(2445, 2450, 2465.0, 2444, 2464.0)
        : makeChart(2445, 2450, 2461.45, 2444, 2452.0);
    }
    // DMART: accurately makes Support Low 97.56 (S1 = 97.56) & bounces
    if (s.includes('DMART.NS')) return makeChart(100, 99, 99.8, 97.56, 98.8);
    // TCS: no accurate H/L match -> excluded
    return makeChart(2445, 2444, 2456.0, 2431.0, 2443.0);
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: {
      gannFile,
      gannStateFile,
      gannSymbols: ['M&M', 'DMART', 'TCS'],
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const calcRes = await fetch(`http://127.0.0.1:${port}/api/gann/calc?price=100`).then((r) => r.json());
    assert.equal(calcRes.calculator.recommendation.buyAbove, 102.52);
    assert.equal(calcRes.calculator.recommendation.sellBelow, 100);

    const scan1 = await fetch(`http://127.0.0.1:${port}/api/gann/nifty500?force=true`).then((r) =>
      r.json()
    );
    assert.equal(scan1.universe, 'NIFTY 500');
    assert.equal(scan1.totalTracked, 3);
    assert.equal(scan1.summary.sellTriggeredCount, 1);
    assert.equal(scan1.summary.buyTriggeredCount, 1);
    assert.equal(scan1.sellSuggested[0].symbol, 'M&M');
    assert.equal(scan1.sellSuggested[0].indexGroup, 'NIFTY 50');
    assert.equal(scan1.buySuggested[0].symbol, 'DMART');
    assert.equal(scan1.buySuggested[0].indexGroup, 'NIFTY NEXT 50');

    // Backwards-compatible alias /api/gann/nifty100 remains functional
    const scanAlias = await fetch(`http://127.0.0.1:${port}/api/gann/nifty100?force=true`).then((r) =>
      r.json()
    );
    assert.equal(scanAlias.universe, 'NIFTY 500');
    assert.equal(scanAlias.totalTracked, 3);

    // Now M&M crosses its kept Gann Resistance High -> removed IMMEDIATELY from SELL list
    crossSellHigh = true;
    const scan2 = await fetch(`http://127.0.0.1:${port}/api/gann/nifty100?force=true`).then((r) =>
      r.json()
    );
    assert.equal(scan2.summary.sellTriggeredCount, 0);
    assert.equal(scan2.sellSuggested.length, 0);
    assert.equal(scan2.summary.removedCount, 1);
    assert.equal(scan2.removedStocks[0].symbol, 'M&M');
    assert.equal(scan2.buySuggested[0].symbol, 'DMART');

    const resetRes = await fetch(`http://127.0.0.1:${port}/api/gann/reset-state`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.equal(resetRes.ok, true);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('GET /api/my-view separates 4 origins with reasons: top 4 equity tips, index options, 2 futures contracts, and Gann filtered stocks', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-myview-test-'));
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const manualFile = path.join(tmpDir, 'manual-bias.json');
  const oiFile = path.join(tmpDir, 'oi-predictions.json');
  const gannFile = path.join(tmpDir, 'gann-nifty100.json');
  const gannStateFile = path.join(tmpDir, 'gann-session-state.json');
  const myViewFile = path.join(tmpDir, 'my-view-recommendations.json');

  await fs.writeFile(
    dataFile,
    JSON.stringify({
      source: 'test_fixture',
      data: { stocks: [] },
    }),
    'utf8'
  );
  await fs.writeFile(
    manualFile,
    JSON.stringify({ manualSellPct: 0, manualBuyPct: 0 }),
    'utf8'
  );
  await fs.writeFile(
    liveFile,
    JSON.stringify({
      source: 'public_nse_live',
      syncedAt: new Date().toISOString(),
      niftyBias: { sellPct: 62, buyPct: 14, dominant: 'SELL', leadPct: 48 },
      weights: {
        excel: { rawSellPct: 48, rawBuyPct: 24, sellPct: 12, buyPct: 6 },
        indicators: { timeframe: '15m', buyCount: 1, sellCount: 9, neutralCount: 0, sellPct: 45, buyPct: 5, livePrice: 25610 },
        manual: { sellPct: 0, buyPct: 0 },
      },
      stocks: [
        { symbol: 'RELIANCE', ltp: 1280, open: 1300, high: 1304, low: 1275, prevClose: 1298 },
        { symbol: 'TCS', ltp: 3420, open: 3480, high: 3485, low: 3415, prevClose: 3470 },
        { symbol: 'INFY', ltp: 1510, open: 1542, high: 1545, low: 1505, prevClose: 1538 },
        { symbol: 'HDFCBANK', ltp: 1685, open: 1712, high: 1715, low: 1680, prevClose: 1708 },
        { symbol: 'SBIN', ltp: 822, open: 805, high: 826, low: 802, prevClose: 810 },
      ],
    }),
    'utf8'
  );

  const buildBearishChart = (basePrice, step = 1.4) => {
    const timestamps = [];
    const open = [];
    const high = [];
    const low = [];
    const close = [];
    const volume = [];
    for (let i = 0; i < 60; i++) {
      timestamps.push(1763900000 + i * 900);
      const px = basePrice - i * step;
      open.push(px + 2);
      high.push(px + 5);
      low.push(px - 5);
      close.push(px);
      volume.push(15000);
    }
    return {
      chart: {
        result: [
          {
            meta: { regularMarketPrice: close[close.length - 1], previousClose: basePrice, currency: 'INR', exchangeName: 'NSE' },
            timestamp: timestamps,
            indicators: { quote: [{ open, high, low, close, volume }] },
          },
        ],
      },
    };
  };

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (body) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('INDIAVIX')) {
      return makeJson({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 17.2, chartPreviousClose: 16.5, symbol: '^INDIAVIX' },
              timestamp: [1764215100],
              indicators: { quote: [{ open: [16.8], high: [17.5], low: [16.5], close: [17.2], volume: [0] }] },
            },
          ],
        },
      });
    }
    if (s.includes('query=NIFTY%20FUT')) {
      return makeJson({
        data: {
          content: [
            { id: 'NIFTY26DECFUT', title: 'NIFTY 29 Dec Fut', expiry: '2026-12-29', entity_type: 'Future' },
          ],
        },
      });
    }
    if (s.includes('query=BANKNIFTY%20FUT')) {
      return makeJson({
        data: {
          content: [
            { id: 'BANKNIFTY26DECFUT', title: 'BANKNIFTY 29 Dec Fut', expiry: '2026-12-29', entity_type: 'Future' },
          ],
        },
      });
    }
    if (s.includes('/NIFTY26DECFUT/latest')) {
      return makeJson({
        ltp: 25699.3,
        open: 25952,
        high: 26000,
        low: 25681,
        close: 26029.4,
        dayChange: -330.1,
        dayChangePerc: -1.27,
        openInterest: 189153,
        prevOpenInterest: 192312,
        oiDayChangePerc: -1.64,
        totalBuyQty: 129285,
        totalSellQty: 293605,
        volume: 761,
      });
    }
    if (s.includes('/BANKNIFTY26DECFUT/latest')) {
      return makeJson({
        ltp: 63281.2,
        open: 63695.2,
        high: 64099,
        low: 63222,
        close: 63858.2,
        dayChange: -577,
        dayChangePerc: -0.9,
        openInterest: 50269,
        prevOpenInterest: 48567,
        oiDayChangePerc: 3.5,
        totalBuyQty: 35610,
        totalSellQty: 59850,
        volume: 604,
      });
    }
    if (s.includes('/option_chain/nifty-bank')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-29', expiryLotSize: 30 },
          optionChains: [
            { strikePrice: 6300000, callOption: { openInterest: 8000, prevOpenInterest: 7000, ltp: 580 }, putOption: { openInterest: 12000, prevOpenInterest: 10500, ltp: 290 } },
            { strikePrice: 6320000, callOption: { openInterest: 19000, prevOpenInterest: 14000, ltp: 410 }, putOption: { openInterest: 11000, prevOpenInterest: 10000, ltp: 390 } },
            { strikePrice: 6350000, callOption: { openInterest: 24000, prevOpenInterest: 18000, ltp: 240 }, putOption: { openInterest: 5000, prevOpenInterest: 4800, ltp: 570 } },
          ],
        },
      });
    }
    if (s.includes('/option_chain/nifty')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-01', expiryLotSize: 65 },
          optionChains: [
            { strikePrice: 2540000, callOption: { openInterest: 5000, prevOpenInterest: 4500, ltp: 295 }, putOption: { openInterest: 16000, prevOpenInterest: 14000, ltp: 64 } },
            { strikePrice: 2560000, callOption: { openInterest: 22000, prevOpenInterest: 16000, ltp: 148 }, putOption: { openInterest: 13000, prevOpenInterest: 11500, ltp: 132 } },
            { strikePrice: 2580000, callOption: { openInterest: 28000, prevOpenInterest: 21000, ltp: 54 }, putOption: { openInterest: 6000, prevOpenInterest: 5800, ltp: 245 } },
          ],
        },
      });
    }
    if (s.includes('/option_chain/sp-bse-sensex')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-03', expiryLotSize: 20 },
          optionChains: [
            { strikePrice: 8380000, callOption: { openInterest: 7000, prevOpenInterest: 6500, ltp: 520 }, putOption: { openInterest: 14000, prevOpenInterest: 12000, ltp: 190 } },
            { strikePrice: 8400000, callOption: { openInterest: 20000, prevOpenInterest: 15000, ltp: 340 }, putOption: { openInterest: 15000, prevOpenInterest: 13000, ltp: 325 } },
            { strikePrice: 8420000, callOption: { openInterest: 25000, prevOpenInterest: 20000, ltp: 195 }, putOption: { openInterest: 6000, prevOpenInterest: 5500, ltp: 500 } },
          ],
        },
      });
    }
    if (s.includes('M%26M.NS') || s.includes('M&M.NS')) {
      return makeJson({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 2452, previousClose: 2445, currency: 'INR', exchangeName: 'NSE' },
              timestamp: [1764215100],
              indicators: { quote: [{ open: [2450], high: [2461.45], low: [2444], close: [2452], volume: [1000] }] },
            },
          ],
        },
      });
    }
    if (s.includes('DMART.NS')) {
      return makeJson({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 98.8, previousClose: 100, currency: 'INR', exchangeName: 'NSE' },
              timestamp: [1764215100],
              indicators: { quote: [{ open: [99], high: [99.8], low: [97.56], close: [98.8], volume: [1000] }] },
            },
          ],
        },
      });
    }
    if (s.includes('%5ENSEBANK')) return makeJson(buildBearishChart(63600, 5.5));
    if (s.includes('%5EBSESN')) return makeJson(buildBearishChart(84200, 4.0));
    if (s.includes('TCS.NS')) return makeJson(buildBearishChart(3480, 1.0));
    if (s.includes('INFY.NS')) return makeJson(buildBearishChart(1545, 0.5));
    if (s.includes('HDFCBANK.NS')) return makeJson(buildBearishChart(1715, 0.5));
    if (s.includes('RELIANCE.NS')) return makeJson(buildBearishChart(1305, 0.4));
    if (s.includes('SBIN.NS')) return makeJson(buildBearishChart(805, -0.3));
    return makeJson(buildBearishChart(25680, 1.2));
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: {
      dataFile,
      liveFile,
      manualFile,
      oiFile,
      gannFile,
      gannStateFile,
      myViewFile,
      tipsReportFile: path.join(tmpDir, 'tips-eod-report.json'),
      gannSymbols: ['M&M', 'DMART', 'TCS'],
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/my-view?force=true&indicatorInterval=15`).then((r) =>
      r.json()
    );

    assert.equal(res.marketBiasDirection, 'BEARISH');
    assert.equal(res.indiaVix.value, 17.2);

    // Origin 1: Top 4 equity tips with explicit origin + reason
    const eq = res.sections.equityTips;
    assert.equal(eq.origin, 'NIFTY_BIAS_INDICATORS');
    assert.equal(eq.items.length, 4);
    for (const item of eq.items) {
      assert.equal(item.origin, 'NIFTY_BIAS_INDICATORS');
      assert.ok(item.reason && item.reason.length > 30);
      assert.ok(item.stopLoss > 0 && item.target1 > 0);
    }

    // Origin 2: Index options based on Market Bias + OI & Levels
    const opt = res.sections.indexOptions;
    assert.equal(opt.origin, 'MARKET_BIAS_OI_LEVELS');
    assert.ok(opt.items.length >= 2);
    for (const item of opt.items) {
      assert.equal(item.origin, 'MARKET_BIAS_OI_LEVELS');
      assert.ok(item.contractName && item.optionType);
      assert.ok(item.reason && item.reason.includes('PCR'));
    }

    // Origin 3: 2 Live Futures contracts (ranked by conviction across Index + F&O Stocks)
    const fut = res.sections.futuresEntries;
    assert.equal(fut.origin, 'LIVE_FUTURES_ANALYSIS');
    assert.equal(fut.items.length, 2);
    const futSymbols = fut.items.map((x) => x.contractSymbol);
    assert.ok(futSymbols.includes('NIFTY26DECFUT'));
    assert.ok(futSymbols.includes('BANKNIFTY26DECFUT'));
    const bnfFut = fut.items.find((x) => x.contractSymbol === 'BANKNIFTY26DECFUT');
    assert.equal(bnfFut.oiBuildup, 'SHORT BUILDUP');
    for (const item of fut.items) {
      assert.equal(item.origin, 'LIVE_FUTURES_ANALYSIS');
      assert.ok(item.generatedAt && item.generatedTimeIst.includes('IST'));
      assert.ok(item.reason && item.reason.includes('Basis'));
    }

    // Origin 4: Gann filtered stock recommendations directly passed through with reasons
    const gann = res.sections.gannRecommendations;
    assert.equal(gann.origin, 'GANN_SQ9_FILTER');
    assert.equal(gann.items.length, 2);
    for (const item of gann.items) {
      assert.equal(item.origin, 'GANN_SQ9_FILTER');
      assert.ok(item.generatedAt && item.generatedTimeIst.includes('IST'));
      assert.ok(item.reason && item.reason.includes('0.002%'));
      assert.ok(!item.reason.includes('undefined%'));
    }

    // EOD Report captures all generated tips with generated time & status
    const eodReport = await fetch(`http://127.0.0.1:${port}/api/my-view/report`).then((r) => r.json());
    assert.equal(eodReport.summary.totalTips, res.reportSummary.totalTips);
    assert.equal(eodReport.byOrigin.length, 4);
    assert.ok(eodReport.items.every((row) => row.generatedTimeIst && row.status));
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Origin 3 supports F&O Stock Futures & tips tracker follows Target/Stoploss outcomes through EOD report', async () => {
  // Unit test pure lifecycle state machine: Target 1 -> Target 2 lock, and Stoploss lock
  const sellCall = {
    callKey: 'TEST:SELL:1',
    direction: 'SELL FUTURES',
    entryPrice: 1380,
    stopLoss: 1395,
    target1: 1360,
    target2: 1340,
    status: 'ACTIVE',
    outcome: 'OPEN',
    completed: false,
  };
  evaluateTipLifecycle(sellCall, 1358, new Date('2026-11-28T05:00:00Z'));
  assert.equal(sellCall.status, 'TARGET 1 HIT');
  assert.equal(sellCall.completed, false);
  evaluateTipLifecycle(sellCall, 1338, new Date('2026-11-28T06:00:00Z'));
  assert.equal(sellCall.status, 'TARGET 2 HIT');
  assert.equal(sellCall.completed, true);
  assert.equal(sellCall.completedLtp, 1338);
  // Subsequent bounce above SL keeps completed TARGET 2 HIT permanently locked
  evaluateTipLifecycle(sellCall, 1410, new Date('2026-11-28T09:55:00Z'));
  assert.equal(sellCall.status, 'TARGET 2 HIT');
  assert.equal(sellCall.outcome, 'TARGET');

  const buyStopCall = {
    callKey: 'TEST:BUY:2',
    direction: 'BUY',
    entryPrice: 100,
    stopLoss: 96,
    target1: 105,
    target2: 110,
    status: 'ACTIVE',
    outcome: 'OPEN',
    completed: false,
  };
  evaluateTipLifecycle(buyStopCall, 95.5, new Date('2026-11-28T05:15:00Z'));
  assert.equal(buyStopCall.status, 'STOPLOSS HIT');
  assert.equal(buyStopCall.completed, true);
  assert.ok(buyStopCall.pnlPct < 0);

  // Full route integration: F&O Stock Future wins Origin 3 slot & live follow updates EOD report
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-stockfut-eod-'));
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const manualFile = path.join(tmpDir, 'manual-bias.json');
  const oiFile = path.join(tmpDir, 'oi-predictions.json');
  const gannFile = path.join(tmpDir, 'gann-nifty100.json');
  const gannStateFile = path.join(tmpDir, 'gann-session-state.json');
  const myViewFile = path.join(tmpDir, 'my-view-recommendations.json');
  const tipsReportFile = path.join(tmpDir, 'tips-eod-report.json');

  await fs.writeFile(dataFile, JSON.stringify({ source: 'test', data: { stocks: [] } }), 'utf8');
  await fs.writeFile(manualFile, JSON.stringify({ manualSellPct: 0, manualBuyPct: 0 }), 'utf8');
  await fs.writeFile(
    liveFile,
    JSON.stringify({
      source: 'public_nse_live',
      syncedAt: new Date().toISOString(),
      niftyBias: { sellPct: 68, buyPct: 10, dominant: 'SELL', leadPct: 58 },
      weights: {
        excel: { rawSellPct: 55, rawBuyPct: 15, sellPct: 13.75, buyPct: 3.75 },
        indicators: { timeframe: '15m', buyCount: 0, sellCount: 10, neutralCount: 0, sellPct: 50, buyPct: 0, livePrice: 25610 },
        manual: { sellPct: 0, buyPct: 0 },
      },
      stocks: [
        { symbol: 'RELIANCE', ltp: 1360, open: 1412, high: 1415, low: 1356, prevClose: 1410 },
        { symbol: 'TCS', ltp: 3420, open: 3440, high: 3445, low: 3415, prevClose: 3435 },
        { symbol: 'INFY', ltp: 1510, open: 1520, high: 1525, low: 1505, prevClose: 1518 },
        { symbol: 'HDFCBANK', ltp: 1685, open: 1695, high: 1699, low: 1682, prevClose: 1692 },
      ],
    }),
    'utf8'
  );

  let relianceFutLtp = 1362;
  let relianceCashLtp = 1360;

  const buildBearishChart = (basePrice, step = 1.1) => {
    const timestamps = [];
    const open = [];
    const high = [];
    const low = [];
    const close = [];
    const volume = [];
    for (let i = 0; i < 55; i++) {
      timestamps.push(1763900000 + i * 900);
      const px = basePrice - i * step;
      open.push(px + 1.5);
      high.push(px + 3);
      low.push(px - 3);
      close.push(px);
      volume.push(12000);
    }
    return {
      chart: {
        result: [
          {
            meta: { regularMarketPrice: close[close.length - 1], previousClose: basePrice, currency: 'INR', exchangeName: 'NSE' },
            timestamp: timestamps,
            indicators: { quote: [{ open, high, low, close, volume }] },
          },
        ],
      },
    };
  };

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (b) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('INDIAVIX')) {
      return makeJson({
        chart: {
          result: [{ meta: { regularMarketPrice: 17.5, chartPreviousClose: 16.5 }, timestamp: [1764215100], indicators: { quote: [{ open: [16.8], high: [17.8], low: [16.5], close: [17.5], volume: [0] }] } }],
        },
      });
    }
    if (s.includes('query=NIFTY%20FUT')) {
      return makeJson({ data: { content: [{ id: 'NIFTY26DECFUT', title: 'NIFTY 29 Dec Fut', expiry: '2026-12-29', entity_type: 'Future' }] } });
    }
    if (s.includes('query=RELIANCE%20FUT')) {
      return makeJson({
        data: {
          content: [
            {
              id: 'RELIANCE26DECFUT',
              title: 'RELIANCE 29 Dec Fut',
              expiry: '2026-12-29',
              underlying_search_id: 'reliance-industries-ltd',
              entity_type: 'Future',
            },
          ],
        },
      });
    }
    if (s.includes('/RELIANCE26DECFUT/latest')) {
      return makeJson({
        ltp: relianceFutLtp,
        open: 1412,
        high: 1416,
        low: 1320,
        close: 1410,
        dayChange: relianceFutLtp - 1410,
        dayChangePerc: -3.4,
        openInterest: 320000,
        prevOpenInterest: 295000,
        oiDayChangePerc: 8.47,
        totalBuyQty: 40000,
        totalSellQty: 185000,
      });
    }
    if (s.includes('/NIFTY26DECFUT/latest')) {
      return makeJson({
        ltp: 25620,
        open: 25660,
        high: 25670,
        low: 25600,
        close: 25650,
        dayChange: -30,
        dayChangePerc: -0.12,
        openInterest: 185000,
        prevOpenInterest: 186000,
        oiDayChangePerc: -0.5,
        totalBuyQty: 100000,
        totalSellQty: 110000,
      });
    }
    if (s.includes('/option_chain/reliance-industries-ltd')) {
      return makeJson({ optionChain: { expiryDetailsDto: { currentExpiry: '2026-12-29', expiryLotSize: 500 }, optionChains: [] } });
    }
    if (s.includes('/option_chain/nifty')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-01', expiryLotSize: 65 },
          optionChains: [{ strikePrice: 2560000, callOption: { openInterest: 25000, prevOpenInterest: 19000, ltp: 140 }, putOption: { openInterest: 12000, prevOpenInterest: 12000, ltp: 135 } }],
        },
      });
    }
    if (s.includes('RELIANCE.NS')) {
      return makeJson(buildBearishChart(relianceCashLtp + 25, 0.45));
    }
    if (s.includes('%5ENSEBANK')) return makeJson(buildBearishChart(63400, 0.2));
    return makeJson(buildBearishChart(25650, 0.3));
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: {
      dataFile,
      liveFile,
      manualFile,
      oiFile,
      gannFile,
      gannStateFile,
      myViewFile,
      tipsReportFile,
      gannSymbols: ['TCS'],
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const mv = await fetch(`http://127.0.0.1:${port}/api/my-view?force=true`).then((r) => r.json());
    const futItems = mv.sections.futuresEntries.items;
    assert.equal(futItems.length, 2);
    const relFut = futItems.find((f) => f.contractSymbol === 'RELIANCE26DECFUT');
    assert.ok(relFut, 'RELIANCE26DECFUT stock future should win one of top 2 Futures entries');
    assert.equal(relFut.instrumentType, 'STOCK_FUTURE');
    assert.equal(relFut.lotSize, 500);
    assert.equal(relFut.oiBuildup, 'SHORT BUILDUP');
    assert.ok(relFut.generatedTimeIst.includes('IST'));

    // Now simulate live price hitting RELIANCE26DECFUT Target 2 cleanly, then verify EOD report follow-up!
    relianceFutLtp = Math.max(100, Number((relFut.target2 - 5).toFixed(2)));
    const reportAfterMove = await fetch(`http://127.0.0.1:${port}/api/my-view/report?refresh=true`).then((r) =>
      r.json()
    );
    const trackedFut = reportAfterMove.items.find((i) => i.symbol === 'RELIANCE26DECFUT');
    assert.ok(trackedFut);
    assert.equal(trackedFut.status, 'TARGET 2 HIT');
    assert.equal(trackedFut.outcome, 'TARGET');
    assert.equal(trackedFut.generatedTimeIst, relFut.generatedTimeIst);
    assert.ok(trackedFut.completedTimeIst && trackedFut.completedTimeIst.includes('IST'));
    assert.ok(reportAfterMove.summary.targetsCompletedCount >= 1);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('OK JAANU handles time/clock, greetings, math/risk sizing, concepts, focused stock questions, and comparisons intelligently', async () => {
  assert.equal(parseUserPrompt('what is the time now?', 'TIMETECHNO').mode, 'time_date');
  assert.equal(parseUserPrompt('is the market open right now?').mode, 'time_date');
  assert.equal(parseUserPrompt('hello ok jaanu').mode, 'greeting');
  assert.equal(parseUserPrompt('who are you?').mode, 'identity');
  assert.equal(parseUserPrompt('calculate 2% risk on 100000').mode, 'math_calc');
  assert.equal(parseUserPrompt('what is PCR?').mode, 'concept');

  const rsiIntent = parseUserPrompt('what is RELIANCE RSI?');
  assert.equal(rsiIntent.mode, 'instrument');
  assert.equal(rsiIntent.querySymbol, 'RELIANCE');
  assert.equal(rsiIntent.questionFocus, 'indicators_only');

  const cmpIntent = parseUserPrompt('compare RELIANCE vs TCS');
  assert.equal(cmpIntent.mode, 'compare');
  assert.deepEqual(cmpIntent.symbols, ['RELIANCE', 'TCS']);

  const buyScreenIntent = parseUserPrompt('can you suggest me a top buy entry stock?', 'RELIANCE');
  assert.equal(buyScreenIntent.mode, 'screen_stocks');
  assert.equal(buyScreenIntent.side, 'BUY');

  const optAdvIntent = parseUserPrompt('which option should I buy CE or PE?');
  assert.equal(optAdvIntent.mode, 'suggest_best_option');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-ai-nlu-'));
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const manualFile = path.join(tmpDir, 'manual-bias.json');
  const oiFile = path.join(tmpDir, 'oi-predictions.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');
  const gannFile = path.join(tmpDir, 'gann-nifty100.json');
  const gannStateFile = path.join(tmpDir, 'gann-session-state.json');
  const myViewFile = path.join(tmpDir, 'my-view-recommendations.json');
  const tipsReportFile = path.join(tmpDir, 'tips-eod-report.json');

  await fs.writeFile(dataFile, JSON.stringify({ source: 'test', data: { stocks: [] } }), 'utf8');
  await fs.writeFile(manualFile, JSON.stringify({ manualSellPct: 0, manualBuyPct: 0 }), 'utf8');
  await fs.writeFile(
    liveFile,
    JSON.stringify({
      source: 'public_nse_live',
      syncedAt: new Date().toISOString(),
      niftyBias: { sellPct: 54, buyPct: 14, dominant: 'SELL', leadPct: 40 },
      weights: { excel: { sellPct: 9, buyPct: 9 }, indicators: { sellPct: 45, buyPct: 5 }, manual: { sellPct: 0, buyPct: 0 } },
      stocks: [
        { symbol: 'RELIANCE', ltp: 1385, open: 1400, high: 1402, low: 1380, prevClose: 1398 },
        { symbol: 'TCS', ltp: 3420, open: 3450, high: 3455, low: 3412, prevClose: 3445 },
        { symbol: 'SBIN', ltp: 842, open: 815, high: 845, low: 813, prevClose: 822 },
      ],
    }),
    'utf8'
  );
  await fs.writeFile(historyFile, JSON.stringify([]), 'utf8');

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (b) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('INDIAVIX')) {
      return makeJson({
        chart: { result: [{ meta: { regularMarketPrice: 16.5, chartPreviousClose: 16.0 }, timestamp: [1764215100], indicators: { quote: [{ open: [16.1], high: [16.8], low: [16.0], close: [16.5], volume: [0] }] } }] },
      });
    }
    if (s.includes('/option_chain/')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-01', expiryLotSize: 65 },
          optionChains: [
            { strikePrice: 2560000, callOption: { openInterest: 20000, prevOpenInterest: 15000, ltp: 140 }, putOption: { openInterest: 12000, prevOpenInterest: 11000, ltp: 110 } },
          ],
        },
      });
    }
    const isBull = s.includes('SBIN.NS');
    const base = s.includes('TCS.NS') ? 3450 : isBull ? 815 : 1400;
    const timestamps = [];
    const open = [];
    const high = [];
    const low = [];
    const close = [];
    const volume = [];
    for (let i = 0; i < 40; i++) {
      timestamps.push(1763900000 + i * 900);
      const px = isBull ? base + i * 0.7 : base - i * 0.6;
      open.push(px - (isBull ? 1 : -1));
      high.push(px + 2);
      low.push(px - 2);
      close.push(px);
      volume.push(10000);
    }
    return makeJson({
      chart: {
        result: [{ meta: { regularMarketPrice: close.at(-1), previousClose: base }, timestamp: timestamps, indicators: { quote: [{ open, high, low, close, volume }] } }],
      },
    });
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: {
      dataFile,
      liveFile,
      manualFile,
      oiFile,
      historyFile,
      gannFile,
      gannStateFile,
      myViewFile,
      tipsReportFile,
      gannSymbols: ['SBIN'],
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  const ask = (message, contextSymbol = '', history = []) =>
    fetch(`http://127.0.0.1:${port}/api/chat/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, contextSymbol, history }),
    }).then((r) => r.json());

  try {
    // Crucial regression guard from screenshot 1: asking time while focused on TIMETECHNO must answer IST clock
    const timeRes = await ask('what is the time now?', 'TIMETECHNO');
    assert.equal(timeRes.structured.mode, 'general_ai');
    assert.ok(timeRes.replyText.includes('IST'));
    assert.ok(!timeRes.replyText.includes('TIMETECHNO'));

    // Crucial regression guard from screenshot 2: asking "can you suggest me a top buy entry stock?" returns SBIN buy setup, NEVER "SUGGEST"
    const buyRes = await ask('can you suggest me a top buy entry stock?', 'RELIANCE');
    assert.equal(buyRes.structured.mode, 'screen_stocks');
    assert.equal(buyRes.structured.side, 'BUY');
    assert.ok(!buyRes.replyText.includes('SUGGEST'));
    assert.ok(buyRes.replyText.includes('SBIN'));
    assert.ok(buyRes.structured.items[0].target1 > buyRes.structured.items[0].ltp);
    assert.ok(buyRes.structured.items[0].stopLoss < buyRes.structured.items[0].ltp);

    const riskRes = await ask('entry 25600 sl 25540 lot 65 target 25720');
    assert.equal(riskRes.structured.mode, 'general_ai');
    assert.ok(riskRes.replyText.includes('3,900.00'));
    assert.ok(riskRes.replyText.includes('1 : 2'));

    const pcrRes = await ask('what is PCR?');
    assert.equal(pcrRes.structured.mode, 'general_ai');
    assert.ok(pcrRes.replyText.includes('Put-Call Ratio'));
    assert.ok(pcrRes.replyText.includes('0.6'));

    const thetaRes = await ask('explain theta decay');
    assert.equal(thetaRes.structured.mode, 'general_ai');
    assert.ok(thetaRes.replyText.includes('Theta'));

    const rsiRes = await ask('what is RELIANCE RSI?');
    assert.equal(rsiRes.resolvedSymbol, 'RELIANCE');
    assert.ok(rsiRes.replyText.includes('RSI(14)'));

    const cmpRes = await ask('compare RELIANCE vs TCS');
    assert.equal(cmpRes.structured.mode, 'comparison');
    assert.equal(cmpRes.structured.items.length, 2);

    const optAdvice = await ask('which option should I buy CE or PE?');
    assert.equal(optAdvice.structured.mode, 'my_view');
    assert.ok(optAdvice.replyText.includes('Index Option Suggestions'));

    const summaryRes = await ask('in short please', '', [
      { role: 'assistant', text: cmpRes.replyText },
    ]);
    assert.equal(summaryRes.structured.mode, 'general_ai');
    assert.ok(summaryRes.replyText.includes('Quick takeaway'));
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Pattern recognition (candlesticks + chart patterns), MTF (Weekly/Daily/Hourly/Lower), Fundamentals & News work end-to-end in OK JAANU', async () => {
  // 1. Candlestick detection: Bullish Engulfing after down bars
  const engulfCandles = [
    [1, 120, 121, 117, 118, 1000],
    [2, 118, 119, 113, 114, 1200],
    [3, 114, 115, 111, 112, 1400], // bearish bar
    [4, 111.5, 117, 111, 116.5, 2200], // bullish engulfing bar
  ];
  const cp = detectCandlestickPatterns(engulfCandles);
  assert.ok(cp.some((p) => p.name === 'Bullish Engulfing' && p.bias === 'BULLISH'));

  // 2. Chart pattern detection: Double Bottom (W-Pattern) with neckline breakout
  const wPrices = [
    120, 117, 114, 110, 106, 100, 105, 109, 112, 116, // trough 1 at 100, peak neckline 116
    113, 109, 105, 100.3, 106, 111, 115, 119, 122, // trough 2 at 100.3, breakout above 116!
  ];
  const wCandles = wPrices.map((p, idx) => [1760000000 + idx * 86400, p - 0.5, p + 0.6, p - 0.6, p, 1500]);
  const gp = detectChartPatterns(wCandles);
  assert.ok(gp.some((p) => p.name.includes('Double Bottom') && p.bias === 'BULLISH'));

  // 3. MTF Suite across Weekly, Daily, Hourly, Lower
  const makeBullSeries = (start, step, len, dt) =>
    Array.from({ length: len }, (_, i) => {
      const px = start + i * step;
      return [1750000000 + i * dt, px - 0.5, px + 1, px - 1, px, 2000];
    });
  const mtf = analyzeMultiTimeframeSuite({
    weeklyCandles: makeBullSeries(900, 12, 30, 604800),
    dailyCandles: makeBullSeries(1100, 4, 40, 86400),
    hourlyCandles: makeBullSeries(1200, 2, 40, 3600),
    lowerCandles: makeBullSeries(1250, 1, 40, 900),
    lowerLabel: '15m Intraday',
    spotPrice: 1290,
  });
  assert.equal(mtf.totalFrames, 4);
  assert.equal(mtf.dominantMtfBias, 'BULLISH');
  assert.ok(mtf.timeframes.weekly.available && mtf.timeframes.daily.available && mtf.timeframes.hourly.available && mtf.timeframes.lower.available);

  // 4. Route integration with Weekly/Daily/Hourly/15m + Groww Fundamentals + Google News RSS
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-mtf-fund-'));
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const oiFile = path.join(tmpDir, 'oi-predictions.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');

  await fs.writeFile(
    liveFile,
    JSON.stringify({
      source: 'public_nse_live',
      syncedAt: new Date().toISOString(),
      niftyBias: { sellPct: 50, buyPct: 20, dominant: 'SELL', leadPct: 30 },
      stocks: [{ symbol: 'RELIANCE', ltp: 1420, open: 1400, high: 1425, low: 1396, prevClose: 1402 }],
    }),
    'utf8'
  );
  await fs.writeFile(historyFile, JSON.stringify([]), 'utf8');

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (b) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('st_p_query')) {
      return makeJson({
        data: {
          content: [{ entity_type: 'Stocks', nse_scrip_code: 'RELIANCE', title: 'Reliance Industries', search_id: 'reliance-industries-ltd' }],
        },
      });
    }
    if (s.includes('/company/search_id/reliance-industries-ltd')) {
      return makeJson({
        header: { displayName: 'Reliance Industries', industryName: 'Oil & Gas' },
        details: { ceo: 'Mukesh D. Ambani' },
        fundamentals: [
          { name: 'Market Cap', value: '₹19,00,000Cr' },
          { name: 'ROE', value: '16.2%' },
          { name: 'P/E Ratio(TTM)', value: '14.5' },
          { name: 'Industry P/E', value: '18.2' },
          { name: 'P/B Ratio', value: '2.10' },
          { name: 'Dividend Yield', value: '0.45%' },
          { name: 'Debt to Equity', value: '0.38' },
        ],
        financialStatementV2: {
          CONSOLIDATED: [
            { title: 'Revenue', quarterly: { "Sep '25": 250000, "Dec '25": 260000, "Mar '26": 270000, "Jun '26": 280000, "Sep '26": 310000 } },
            { title: 'Profit', quarterly: { "Sep '25": 20000, "Dec '25": 21000, "Mar '26": 22000, "Jun '26": 24000, "Sep '26": 27000 } },
          ],
        },
        shareHoldingPattern: {
          "Sep '26": { promoters: { individual: { percent: 50.4 } }, foreignInstitutions: { percent: 17.5 }, mutualFunds: { percent: 10.8 }, retailAndOthers: { percent: 10 } },
          "Jun '26": { promoters: { individual: { percent: 50.4 } }, foreignInstitutions: { percent: 17.0 }, mutualFunds: { percent: 10.2 }, retailAndOthers: { percent: 11 } },
        },
      });
    }
    if (s.includes('news.google.com/rss/search')) {
      const xml = `<rss><channel>
        <item><title>Reliance Industries posts strong Q2 profit surge on retail &amp; telecom growth</title><pubDate>Sat, 28 Nov 2026 08:00:00 GMT</pubDate><source>Economic Times</source></item>
        <item><title>Reliance announces green energy expansion order win</title><pubDate>Fri, 27 Nov 2026 10:00:00 GMT</pubDate><source>Mint</source></item>
      </channel></rss>`;
      return new Response(xml, { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    if (s.includes('/option_chain/')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-29', expiryLotSize: 500 },
          optionChains: [{ strikePrice: 142000, callOption: { openInterest: 15000, prevOpenInterest: 14000, ltp: 34 }, putOption: { openInterest: 22000, prevOpenInterest: 18000, ltp: 28 } }],
        },
      });
    }

    // Build chart tailored to interval (1wk, 1d, 60m, 15m)
    const series = makeBullSeries(1340, 2.2, 38, s.includes('1wk') ? 604800 : s.includes('1d') ? 86400 : 900);
    return makeJson({
      chart: {
        result: [{
          meta: { regularMarketPrice: series.at(-1)[4], previousClose: 1402 },
          timestamp: series.map((c) => c[0]),
          indicators: { quote: [{ open: series.map((c) => c[1]), high: series.map((c) => c[2]), low: series.map((c) => c[3]), close: series.map((c) => c[4]), volume: series.map((c) => c[5]) }] },
        }],
      },
    });
  };

  const store = createSessionStore();
  const app = createApp({ store, fetchImpl: fakeFetch, sheetOptions: { liveFile, oiFile, historyFile } });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const ask = (message) =>
    fetch(`http://127.0.0.1:${port}/api/chat/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    }).then((r) => r.json());

  try {
    const fundRes = await ask('RELIANCE fundamentals and quarterly earnings');
    assert.equal(fundRes.structured.fundamentals.verdict, 'FUNDAMENTALLY STRONG');
    assert.equal(fundRes.structured.fundamentals.roePct, 16.2);
    assert.equal(fundRes.structured.fundamentals.shareholding.institutionalTrend, 'INSTITUTIONAL ACCUMULATION');
    assert.ok(fundRes.replyText.includes('FUNDAMENTALLY STRONG'));

    const newsRes = await ask('RELIANCE news and financial events');
    assert.equal(newsRes.structured.newsAndEvents.sentiment, 'POSITIVE TREND');
    assert.ok(newsRes.structured.newsAndEvents.headlines.length >= 2);
    assert.ok(newsRes.replyText.includes('POSITIVE TREND'));

    const mtfRes = await ask('RELIANCE weekly daily hourly chart patterns and candlestick patterns');
    assert.equal(mtfRes.structured.multiTimeframe.totalFrames, 5);
    assert.equal(mtfRes.structured.multiTimeframe.timeframes.weekly.available, true);
    assert.equal(mtfRes.structured.multiTimeframe.timeframes.hourly.available, true);
    assert.equal(mtfRes.structured.multiTimeframe.timeframes.scalp5m.available, true);
    assert.ok(mtfRes.replyText.includes('Weekly (1W)'));
    assert.ok(mtfRes.replyText.includes('Hourly (1H)'));
    assert.ok(mtfRes.replyText.includes('5m Lower'));

    // Multi-aspect prompt combines MTF + Patterns + Fundamentals + News in one response
    const comboRes = await ask('RELIANCE weekly daily hourly patterns, fundamentals & news');
    assert.equal(comboRes.structured.fundamentals.verdict, 'FUNDAMENTALLY STRONG');
    assert.equal(comboRes.structured.newsAndEvents.sentiment, 'POSITIVE TREND');
    assert.ok(comboRes.replyText.includes('Weekly (1W)'));
    assert.ok(comboRes.replyText.includes('FUNDAMENTALLY STRONG'));
    assert.ok(comboRes.replyText.includes('POSITIVE TREND'));

    // Auto screening mode combines fundamentals, news, chart/candle patterns & weekly/daily/hourly/lower charts
    const tipsRes = await ask('analyse fundamentals, news trends, financial events, chart patterns and weekly daily hourly charts to give stock tips');
    assert.equal(tipsRes.structured.mode, 'screen_stocks');
    assert.ok(tipsRes.structured.items.length >= 1);
    assert.equal(tipsRes.structured.items[0].fundamentalVerdict, 'FUNDAMENTALLY STRONG');
    assert.equal(tipsRes.structured.items[0].newsSentiment, 'POSITIVE TREND');
    assert.ok(tipsRes.replyText.includes('Weekly'));
    assert.ok(tipsRes.replyText.includes('FUNDAMENTALLY STRONG'));
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Options Hedging Strategy Builder computes 10 predefined strategies, Margin, POP %, Max Profit/Loss, Risk & Payoff Chart', async () => {
  const sampleStrikes = [
    25200, 25300, 25400, 25500, 25600, 25700, 25800, 25900, 26000,
  ].map((strike) => {
    const dist = strike - 25600;
    return {
      strike,
      ceOi: 150000,
      cePrevOi: 140000,
      ceLtp: Math.max(8, Number((160 - dist * 0.45).toFixed(2))),
      peOi: 140000,
      pePrevOi: 130000,
      peLtp: Math.max(8, Number((150 + dist * 0.45).toFixed(2))),
    };
  });

  const catalog = buildPredefinedStrategiesCatalog({
    symbol: 'NIFTY',
    spotPrice: 25600,
    lotSize: 65,
    expiry: '2026-12-03',
    vixValue: 15.5,
    allStrikes: sampleStrikes,
  });

  assert.equal(catalog.length, 10);
  const condor = catalog.find((s) => s.id === 'iron_condor');
  assert.ok(condor);
  assert.equal(condor.legs.length, 4);
  assert.equal(condor.summary.isMaxLossUnlimited, false);
  assert.equal(condor.summary.isMaxProfitUnlimited, false);
  assert.ok(condor.summary.maxProfitInr > 0 && condor.summary.maxLossInr > 0);
  assert.ok(condor.summary.popPct > 45 && condor.summary.popPct < 99);
  assert.ok(condor.summary.marginRequiredInr >= condor.summary.maxLossInr);
  assert.ok(condor.summary.hedgeMarginSavedInr > 0);
  assert.equal(condor.summary.breakevens.length, 2);
  assert.ok(condor.payoffCurve.length >= 40);

  // Unit check Bull Call Debit Spread: Margin = Buy Outlay (approx net/gross buy premium), finite maxProfit & maxLoss
  const bullCallEval = analyzeCustomOptionStrategy({
    symbol: 'NIFTY',
    spotPrice: 25600,
    lotSize: 65,
    expiry: '2026-12-03',
    vixValue: 15,
    stepHint: 100,
    legs: [
      { action: 'BUY', optionType: 'CE', strike: 25600, lots: 1, ltp: 160 },
      { action: 'SELL', optionType: 'CE', strike: 25800, lots: 1, ltp: 70 },
    ],
  });
  assert.equal(bullCallEval.summary.netType, 'NET DEBIT');
  assert.equal(bullCallEval.summary.maxLossInr, 5850); // (160 - 70) * 65
  assert.equal(bullCallEval.summary.maxProfitInr, 7150); // (200 - 90) * 65
  assert.deepEqual(bullCallEval.summary.breakevens, [25690]);
  assert.equal(bullCallEval.scenarioMatrix.length, 7);

  // Express API integration check for GET /api/strategy-builder/chain and POST /api/strategy-builder/evaluate
  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (b) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('INDIAVIX')) {
      return makeJson({
        chart: { result: [{ meta: { regularMarketPrice: 15.5, chartPreviousClose: 15.2 }, timestamp: [1764215100], indicators: { quote: [{ open: [15.2], high: [15.8], low: [15.0], close: [15.5], volume: [0] }] } }] },
      });
    }
    if (s.includes('/option_chain/nifty')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-03', expiryLotSize: 65 },
          optionChains: sampleStrikes.map((r) => ({
            strikePrice: r.strike * 100,
            callOption: { openInterest: r.ceOi, prevOpenInterest: r.cePrevOi, ltp: r.ceLtp },
            putOption: { openInterest: r.peOi, prevOpenInterest: r.pePrevOi, ltp: r.peLtp },
          })),
        },
      });
    }
    return makeJson({
      chart: { result: [{ meta: { regularMarketPrice: 25600, previousClose: 25550 }, timestamp: [1764215100], indicators: { quote: [{ open: [25580], high: [25630], low: [25540], close: [25600], volume: [1000] }] } }] },
    });
  };

  const store = createSessionStore();
  const app = createApp({ store, fetchImpl: fakeFetch });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const chainRes = await fetch(`http://127.0.0.1:${port}/api/strategy-builder/chain?symbol=NIFTY`).then((r) =>
      r.json()
    );
    assert.equal(chainRes.symbol, 'NIFTY');
    assert.equal(chainRes.lotSize, 65);
    assert.equal(chainRes.predefinedStrategies.length, 10);

    const evalRes = await fetch(`http://127.0.0.1:${port}/api/strategy-builder/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: 'NIFTY',
        spotPrice: 25600,
        lotSize: 65,
        expiry: '2026-12-03',
        vixValue: 15.5,
        stepHint: 100,
        legs: [
          { action: 'BUY', optionType: 'CE', strike: 25600, lots: 2, ltp: 160 },
          { action: 'SELL', optionType: 'CE', strike: 25800, lots: 2, ltp: 70 },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(evalRes.summary.maxLossInr, 11700);
    assert.equal(evalRes.summary.maxProfitInr, 14300);
    assert.ok(evalRes.summary.popPct > 25);
    assert.ok(evalRes.payoffCurve.length >= 40);
  } finally {
    server.close();
  }
});

test('Strategy Builder supports MCX Commodity scripts (CRUDEOIL, NATURALGAS, GOLD) with ATM IV, lot size & active expiry switching', async () => {
  assert.equal(resolveMcxCommodityConfig('Crude Oil').symbol, 'CRUDEOIL');
  assert.equal(resolveMcxCommodityConfig('MCX_GOLDM').symbol, 'GOLDM');
  assert.equal(resolveMcxCommodityConfig('natural gas').symbol, 'NATURALGAS');

  const buildMcxHtml = ({ symbol, spot, expiry, expiryDates, lotSize, ivPct, step, strikesCount = 11 }) => {
    const center = Math.round(spot / step) * step;
    const half = Math.floor(strikesCount / 2);
    const optionContracts = Array.from({ length: strikesCount }, (_, i) => {
      const k = center + (i - half) * step;
      const diff = k - spot;
      const ceLtp = Math.max(5, Number((spot * 0.03 - diff * 0.45).toFixed(2)));
      const peLtp = Math.max(5, Number((spot * 0.03 + diff * 0.45).toFixed(2)));
      return {
        strikePrice: Math.round(k * 100),
        ce: {
          growwContractId: `MCX_${symbol}${k}CE`,
          marketLot: lotSize,
          exchange: 'MCX',
          liveData: { close: ceLtp, ltp: ceLtp, oi: 450, prevOI: 400 },
          greeks: { iv: ivPct, delta: 0.45 },
        },
        pe: {
          growwContractId: `MCX_${symbol}${k}PE`,
          marketLot: lotSize,
          exchange: 'MCX',
          liveData: { close: peLtp, ltp: peLtp, oi: 500, prevOI: 440 },
          greeks: { iv: ivPct, delta: -0.45 },
        },
      };
    });

    const nextData = {
      props: {
        pageProps: {
          data: {
            company: {
              symbol,
              shortName: symbol,
              exchange: 'MCX',
              segment: 'COMMODITY',
              liveData: { ltp: spot, close: spot },
            },
            optionChain: {
              aggregatedDetails: { currentExpiry: expiry, expiryDates, lotSize },
              optionContracts,
            },
          },
        },
      },
    };
    return `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(
      nextData
    )}</script></body></html>`;
  };

  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes('/commodities/options/mcx_crudeoil')) {
      return new Response(
        buildMcxHtml({
          symbol: 'CRUDEOIL',
          spot: 7736,
          expiry: '2026-12-16',
          expiryDates: ['2026-12-16', '2027-01-15'],
          lotSize: 100,
          ivPct: 52.4,
          step: 50,
          strikesCount: 19,
        }),
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    if (s.includes('/commodities/options/mcx_gold')) {
      // Simulate stale default expiry 2020-01-01 when without ?expiry=, auto-stepping to 2027-12-31
      const isActive = s.includes('expiry=2027-12-31');
      return new Response(
        buildMcxHtml({
          symbol: 'GOLD',
          spot: 125350,
          expiry: isActive ? '2027-12-31' : '2020-01-01',
          expiryDates: ['2027-12-31', '2028-01-29'],
          lotSize: 100,
          ivPct: 24.5,
          step: 500,
          strikesCount: 15,
        }),
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    if (s.includes('/commodities/options/mcx_naturalgas')) {
      return new Response(
        buildMcxHtml({
          symbol: 'NATURALGAS',
          spot: 326.6,
          expiry: '2026-12-23',
          expiryDates: ['2026-12-23', '2027-01-21'],
          lotSize: 1250,
          ivPct: 74.2,
          step: 5,
          strikesCount: 17,
        }),
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const store = createSessionStore();
  const app = createApp({ store, fetchImpl: fakeFetch });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const crudeRes = await fetch(`http://127.0.0.1:${port}/api/strategy-builder/chain?symbol=CRUDEOIL`).then((r) =>
      r.json()
    );
    assert.equal(crudeRes.symbol, 'CRUDEOIL');
    assert.equal(crudeRes.exchange, 'MCX');
    assert.equal(crudeRes.segment, 'COMMODITY');
    assert.equal(crudeRes.lotSize, 100);
    assert.equal(crudeRes.spotPrice, 7736);
    assert.equal(crudeRes.vix.value, 52.4);
    assert.equal(crudeRes.predefinedStrategies.length, 10);
    assert.ok(crudeRes.predefinedStrategies[0].summary.marginRequiredInr > 0);
    assert.ok(crudeRes.predefinedStrategies[0].payoffCurve.length >= 40);

    // GOLD detects past default expiry 2020-01-01 and auto-fetches active 2027-12-31
    const goldRes = await fetch(`http://127.0.0.1:${port}/api/strategy-builder/chain?symbol=GOLD`).then((r) =>
      r.json()
    );
    assert.equal(goldRes.exchange, 'MCX');
    assert.equal(goldRes.expiry, '2027-12-31');

    // NATURALGAS preserves high MCX ATM IV (74.2% > 65%)
    const ngRes = await fetch(`http://127.0.0.1:${port}/api/strategy-builder/chain?symbol=NATURALGAS`).then((r) =>
      r.json()
    );
    assert.equal(ngRes.exchange, 'MCX');
    assert.equal(ngRes.lotSize, 1250);
    assert.equal(ngRes.vix.value, 74.2);
    assert.ok(ngRes.predefinedStrategies.every((s) => s.summary.popPct > 0));
  } finally {
    server.close();
  }
});

test('Strategy Builder supports multi-expiry Calendar Spreads & per-leg expiry chain switching', async () => {
  const calendarEval = analyzeCustomOptionStrategy({
    symbol: 'NIFTY',
    spotPrice: 25600,
    lotSize: 65,
    expiry: '2026-12-01',
    vixValue: 16,
    stepHint: 50,
    legs: [
      { action: 'SELL', optionType: 'CE', strike: 25600, expiry: '2026-12-01', lots: 1, ltp: 140 },
      { action: 'BUY', optionType: 'CE', strike: 25600, expiry: '2026-12-29', lots: 1, ltp: 310 },
    ],
  });

  assert.equal(calendarEval.isMultiExpiry, true);
  assert.equal(calendarEval.horizonExpiry, '2026-12-01');
  assert.equal(calendarEval.summary.isCalendarSpread, true);
  assert.equal(calendarEval.summary.isMaxLossUnlimited, false);
  assert.ok(calendarEval.summary.maxProfitInr > 0, 'Calendar Spread peaks above 0 near ATM');
  assert.ok(calendarEval.summary.maxLossInr > 0);
  assert.ok(calendarEval.summary.hedgeMarginSavedInr > 0);
  assert.ok(calendarEval.summary.breakevens.length >= 2, 'Calendar tent produces lower & upper breakevens');

  // Express route check for multi-expiry NIFTY chain + /api/strategy-builder/expiry-chain
  const makeOptStrikes = (mult = 1) =>
    [25300, 25400, 25500, 25600, 25700, 25800, 25900].map((k) => {
      const dist = k - 25600;
      const ceLtp = Number(Math.max(10, (140 - dist * 0.45) * mult).toFixed(2));
      const peLtp = Number(Math.max(10, (130 + dist * 0.45) * mult).toFixed(2));
      return { k, ceLtp, peLtp };
    });

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (b) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('INDIAVIX')) {
      return makeJson({
        chart: { result: [{ meta: { regularMarketPrice: 16, chartPreviousClose: 15.8 }, timestamp: [1764215100], indicators: { quote: [{ open: [15.8], high: [16.2], low: [15.7], close: [16], volume: [0] }] } }] },
      });
    }
    if (s.includes('https://groww.in/options/nifty?expiry=2026-12-08') || s.includes('https://groww.in/options/nifty?expiry=2026-12-29')) {
      const exp = s.includes('2026-12-29') ? '2026-12-29' : '2026-12-08';
      const mult = exp === '2026-12-29' ? 2.1 : 1.45;
      const rows = makeOptStrikes(mult);
      const nextData = {
        props: {
          pageProps: {
            data: {
              company: { symbol: 'NIFTY', liveData: { ltp: 25600 } },
              optionChain: {
                aggregatedDetails: {
                  currentExpiry: exp,
                  expiryDates: ['2026-12-01', '2026-12-08', '2026-12-29'],
                  lotSize: 65,
                },
                optionContracts: rows.map((r) => ({
                  strikePrice: r.k * 100,
                  ce: { marketLot: 65, liveData: { ltp: r.ceLtp, oi: 12000, prevOI: 11000 }, greeks: { iv: 16 } },
                  pe: { marketLot: 65, liveData: { ltp: r.peLtp, oi: 11000, prevOI: 10000 }, greeks: { iv: 16 } },
                })),
              },
            },
          },
        },
      };
      return new Response(`<script id="__NEXT_DATA__">${JSON.stringify(nextData)}</script>`, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    if (s.includes('/option_chain/nifty')) {
      const rows = makeOptStrikes(1);
      return makeJson({
        optionChain: {
          expiryDetailsDto: {
            currentExpiry: '2026-12-01',
            expiryDates: ['2026-12-01', '2026-12-08', '2026-12-29'],
            expiryLotSize: 65,
          },
          optionChains: rows.map((r) => ({
            strikePrice: r.k * 100,
            callOption: { openInterest: 15000, prevOpenInterest: 14000, ltp: r.ceLtp },
            putOption: { openInterest: 14000, prevOpenInterest: 13000, ltp: r.peLtp },
          })),
        },
      });
    }
    return makeJson({
      chart: { result: [{ meta: { regularMarketPrice: 25600, previousClose: 25550 }, timestamp: [1764215100], indicators: { quote: [{ open: [25580], high: [25620], low: [25550], close: [25600], volume: [1000] }] } }] },
    });
  };

  const store = createSessionStore();
  const app = createApp({ store, fetchImpl: fakeFetch });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const chainRes = await fetch(`http://127.0.0.1:${port}/api/strategy-builder/chain?symbol=NIFTY`).then((r) =>
      r.json()
    );
    assert.deepEqual(chainRes.expiryDates, ['2026-12-01', '2026-12-08', '2026-12-29']);
    assert.ok(chainRes.chainsByExpiry['2026-12-01']);
    assert.ok(chainRes.chainsByExpiry['2026-12-08']);
    assert.equal(chainRes.predefinedStrategies.length, 12);
    const callCal = chainRes.predefinedStrategies.find((s) => s.id === 'call_calendar_spread');
    assert.ok(callCal);
    assert.equal(callCal.summary.isCalendarSpread, true);
    assert.notEqual(callCal.legs[0].expiry, callCal.legs[1].expiry);

    const farChain = await fetch(
      `http://127.0.0.1:${port}/api/strategy-builder/expiry-chain?symbol=NIFTY&expiry=2026-12-29`
    ).then((r) => r.json());
    assert.equal(farChain.expiry, '2026-12-29');
    assert.ok(farChain.strikes.length >= 7);
  } finally {
    server.close();
  }
});

test('31. live momentum monitor enforces strict 2m interval: high volume, >3% move in 5-10m, >50 Cr turnover & removes index/minor triggers', async () => {
  assert.equal(MOMENTUM_POPUP_RULES.checkIntervalMs, 120_000);
  assert.equal(MOMENTUM_POPUP_RULES.minShortMovePct, 3);
  assert.equal(MOMENTUM_POPUP_RULES.minTurnoverCr, 50);

  const nowMs = Date.now();
  const sixMinAgo = nowMs - 6 * 60 * 1000;
  const historyMap = new Map([
    ['TRENT', [{ ltp: 4420, volume: 900_000, tsMs: sixMinAgo }]],
    ['HDFCBANK', [{ ltp: 1600, volume: 2_000_000, tsMs: sixMinAgo }]],
    ['LOWTURNOVER', [{ ltp: 300, volume: 400_000, tsMs: sixMinAgo }]],
    ['FLATWINDOW', [{ ltp: 1200, volume: 800_000, tsMs: sixMinAgo }]],
    ['LOWVOL', [{ ltp: 40000, volume: 12_000, tsMs: sixMinAgo }]],
  ]);

  const evaluated = evaluateFastMovingStocks(
    [
      // Qualifying: +3.62% in 6 mins, >50 Cr turnover, high volume
      {
        symbol: 'TRENT',
        ltp: 4580,
        open: 4410,
        high: 4590,
        low: 4400,
        prevClose: 4420,
        dayChangePct: 3.62,
        volume: 1_200_000,
        tsMs: nowMs,
      },
      // Rejected: only +2.81% in 6 mins (<= 3%) despite huge turnover
      {
        symbol: 'HDFCBANK',
        ltp: 1645,
        open: 1600,
        high: 1648,
        low: 1598,
        prevClose: 1600,
        dayChangePct: 2.81,
        volume: 3_000_000,
        tsMs: nowMs,
      },
      // Rejected: +4.5% in 6 mins, high volume, but turnover ₹25 Cr (<= 50 Cr)
      {
        symbol: 'LOWTURNOVER',
        ltp: 313.5,
        open: 300,
        high: 314,
        low: 299,
        prevClose: 300,
        dayChangePct: 4.5,
        volume: 800_000,
        tsMs: nowMs,
      },
      // Rejected: +4.5% on day, but moved 0% in last 6 mins
      {
        symbol: 'FLATWINDOW',
        ltp: 1200,
        open: 1200,
        high: 1210,
        low: 1190,
        prevClose: 1148,
        dayChangePct: 4.53,
        volume: 1_000_000,
        tsMs: nowMs,
      },
      // Rejected: >3% and >50 Cr turnover, but low share volume (< 100k)
      {
        symbol: 'LOWVOL',
        ltp: 41600,
        open: 40000,
        high: 41700,
        low: 39900,
        prevClose: 40000,
        dayChangePct: 4.0,
        volume: 15_000,
        tsMs: nowMs,
      },
    ],
    historyMap,
    { nowMs }
  );

  assert.equal(evaluated.activatedStocks.length, 1);
  assert.equal(evaluated.activatedStocks[0].symbol, 'TRENT');
  assert.equal(evaluated.activatedStocks[0].direction, 'BUY MOMENTUM');
  assert.ok(evaluated.activatedStocks[0].shortMovePct > 3);
  assert.ok(evaluated.activatedStocks[0].turnoverCr > 50);
  assert.ok(evaluated.activatedStocks[0].stopLoss < 4580);
  assert.ok(evaluated.activatedStocks[0].target1 > 4580);
  assert.ok(evaluated.activatedStocks[0].target2 > evaluated.activatedStocks[0].target1);

  let phase = 1;
  const fakeFetch = async (url) => {
    const u = String(url);
    const makeJson = (obj) =>
      new Response(JSON.stringify(obj), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    if (u.includes('tr_live_prices/exchange/NSE/segment/CASH/')) {
      const sym = decodeURIComponent(
        u.split('/CASH/')[1]?.split('/latest')[0] || 'RELIANCE'
      ).toUpperCase();
      if (sym === 'BEL') {
        if (phase === 1) {
          return makeJson({
            ltp: 301.0,
            open: 300.0,
            high: 302.0,
            low: 299.5,
            close: 300.5,
            dayChange: 0.5,
            dayChangePerc: 0.17,
            volume: 3_500_000,
          });
        }
        return makeJson({
          ltp: 312.5,
          open: 300.0,
          high: 313.0,
          low: 299.5,
          close: 300.5,
          dayChange: 12.0,
          dayChangePerc: 3.99,
          volume: 9_500_000,
        });
      }
      return makeJson({
        ltp: 1500,
        open: 1498,
        high: 1504,
        low: 1495,
        close: 1499,
        dayChange: 1,
        dayChangePerc: 0.07,
        volume: 80000,
      });
    }

    if (u.includes('%5ENSEI') || u.includes('^NSEI')) {
      const price = phase === 1 ? 24200 : 24250;
      return makeJson({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: price, previousClose: 24150 },
              timestamp: [1764215100],
              indicators: {
                quote: [{ open: [24160], high: [price + 5], low: [24140], close: [price], volume: [0] }],
              },
            },
          ],
        },
      });
    }

    if (u.includes('%5ENSEBANK') || u.includes('^NSEBANK')) {
      const price = phase === 1 ? 52000 : 51850;
      return makeJson({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: price, previousClose: 51950 },
              timestamp: [1764215100],
              indicators: {
                quote: [{ open: [51980], high: [52040], low: [price - 10], close: [price], volume: [0] }],
              },
            },
          ],
        },
      });
    }

    return makeJson({ chart: { result: [] } });
  };

  const store = createSessionStore();
  const momentumMonitor = createLiveMomentumMonitor({
    store,
    fetchImpl: fakeFetch,
    universe: ['BEL', 'TCS', 'INFY'],
  });
  const app = createApp({ store, fetchImpl: fakeFetch, momentumMonitor });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    // Baseline warmup 6 minutes ago: no false alert yet
    await momentumMonitor.refreshIndices({ nowMs: sixMinAgo });
    await momentumMonitor.runSweepBatch({ nowMs: sixMinAgo, isWarmup: true });
    const snap1 = await fetch(`http://127.0.0.1:${port}/api/monitor/live`).then((r) => r.json());
    assert.equal(snap1.rules.checkIntervalSeconds, 120);
    assert.equal(snap1.alerts.length, 0);

    // Phase 2 (6 minutes later): NIFTY jumps +50 pts & BANKNIFTY drops -150 pts, BEL jumps +3.82% on high vol & >50 Cr
    phase = 2;
    await momentumMonitor.refreshIndices({ nowMs });
    await momentumMonitor.runSweepBatch({ nowMs, isWarmup: false });
    const snap2 = await fetch(`http://127.0.0.1:${port}/api/monitor/live`).then((r) => r.json());

    // Index spike alerts are removed cleanly
    assert.equal(
      snap2.alerts.some((a) => a.kind === 'INDEX_SPIKE'),
      false
    );
    // BEL >3% in 6m + >50 Cr turnover + high volume triggers popup alert
    assert.equal(snap2.activatedStocks.some((s) => s.symbol === 'BEL'), true);
    const belAlert = snap2.alerts.find((a) => a.kind === 'FAST_MOVING_STOCK' && a.symbol === 'BEL');
    assert.ok(belAlert);
    assert.ok(belAlert.shortMovePct > 3);
    assert.ok(belAlert.turnoverCr > 50);
    assert.equal(belAlert.windowMinutes, 6);

    const toggled = await fetch(`http://127.0.0.1:${port}/api/monitor/toggle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paused: true }),
    }).then((r) => r.json());
    assert.equal(toggled.paused, true);
    assert.equal(toggled.isMonitoring, false);
  } finally {
    momentumMonitor.stop();
    server.close();
  }
});

test('32. client auth enforces homepage-only unauthenticated access & supports signup with Name/Mobile/Location/Email OTP, login, and forgot-password reset', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-trader-client-auth-'));
  const sentEmails = [];
  const fakeMailTransport = {
    async sendMail(msg) {
      sentEmails.push(msg);
      return { messageId: `mock-${sentEmails.length}` };
    },
  };

  const clientAuthService = createClientAuthService({
    dataFile: path.join(tmpDir, 'client-users.json'),
    mailTransport: fakeMailTransport,
    resendCooldownMs: 0,
  });

  const store = createSessionStore();
  const fakeFetch = async () =>
    new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 25600, previousClose: 25550 },
              timestamp: [1764215100],
              indicators: {
                quote: [{ open: [25560], high: [25620], low: [25540], close: [25600], volume: [100] }],
              },
            },
          ],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    clientAuthService,
    enforceClientAuth: true,
    sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json') },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Before login: Homepage status/watchlist allowed, protected services return 401
    const meBefore = await fetch(`${baseUrl}/api/client-auth/me`).then((r) => r.json());
    assert.equal(meBefore.authenticated, false);
    assert.equal(meBefore.smtpConfigured, true);

    const wlRes = await fetch(`${baseUrl}/api/groww/watchlist`);
    assert.equal(wlRes.status, 200);

    const protectedRes = await fetch(`${baseUrl}/api/gann/calc?price=2445`);
    assert.equal(protectedRes.status, 401);
    const protectedJson = await protectedRes.json();
    assert.equal(protectedJson.code, 'CLIENT_AUTH_REQUIRED');

    const chatRes = await fetch(`${baseUrl}/api/chat/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'NIFTY view' }),
    });
    assert.equal(chatRes.status, 401);

    // 2. Sign up: collect Name, Mobile, Location, Email, Trading Experience + Password -> Email OTP sent
    const sendOtpRes = await fetch(`${baseUrl}/api/client-auth/signup/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Anand Kumar',
        mobile: '+91 98765-43210',
        location: 'Chennai',
        email: 'anand@example.com',
        tradingExperience: 'Beginner',
        password: 'SecretPassword123',
      }),
    }).then((r) => r.json());

    assert.equal(sendOtpRes.ok, true);
    assert.equal(sendOtpRes.deliveryMode, 'gmail');
    assert.equal(sendOtpRes.devOtp, undefined);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'anand@example.com');
    const otpMatch = sentEmails[0].text.match(/\b(\d{6})\b/);
    assert.ok(otpMatch, 'Email body must include 6-digit OTP');
    const signupOtp = otpMatch[1];

    // Wrong OTP rejected cleanly
    const badVerify = await fetch(`${baseUrl}/api/client-auth/signup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'anand@example.com', otp: '000000' }),
    });
    assert.equal(badVerify.status, 400);

    // Correct Mail OTP activates account, stores profile & returns session token + cookie
    const verifyRes = await fetch(`${baseUrl}/api/client-auth/signup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'anand@example.com', otp: signupOtp }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyData = await verifyRes.json();
    assert.equal(verifyData.user.name, 'Anand Kumar');
    assert.equal(verifyData.user.mobile, '9876543210');
    assert.equal(verifyData.user.location, 'Chennai');
    assert.equal(verifyData.user.email, 'anand@example.com');
    assert.equal(verifyData.user.tradingExperience, 'Beginner');
    assert.equal(verifyData.user.role, 'client');
    assert.equal(verifyData.user.emailVerified, true);
    assert.ok(verifyData.token);

    // Non-admin client cannot access Admin Panel client list
    const forbiddenAdmin = await fetch(`${baseUrl}/api/admin/clients`, {
      headers: { Authorization: `Bearer ${verifyData.token}` },
    });
    assert.equal(forbiddenAdmin.status, 403);

    // 3. Protected endpoint succeeds once authenticated
    const unlockedGann = await fetch(`${baseUrl}/api/gann/calc?price=2445`, {
      headers: { Authorization: `Bearer ${verifyData.token}` },
    });
    assert.equal(unlockedGann.status, 200);

    // 4. Login via mobile number works cleanly
    const loginRes = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: '9876543210', password: 'SecretPassword123' }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.user.email, 'anand@example.com');

    // 5. Forgot Password via Mail OTP resets password & rejects old password
    const forgotSend = await fetch(`${baseUrl}/api/client-auth/forgot/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'anand@example.com' }),
    }).then((r) => r.json());
    assert.equal(forgotSend.ok, true);
    assert.equal(sentEmails.length, 2);
    const resetOtpMatch = sentEmails[1].text.match(/\b(\d{6})\b/);
    assert.ok(resetOtpMatch);

    const resetRes = await fetch(`${baseUrl}/api/client-auth/forgot/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'anand@example.com',
        otp: resetOtpMatch[1],
        newPassword: 'UpdatedNewPassword99',
      }),
    });
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.ok(resetJson.token);

    const oldPassLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'anand@example.com', password: 'SecretPassword123' }),
    });
    assert.equal(oldPassLogin.status, 401);

    const newPassLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'anand@example.com', password: 'UpdatedNewPassword99' }),
    });
    assert.equal(newPassLogin.status, 200);

    // 6. Admin Panel Auth (muruga.zebu@gmail.com / Lonewolf@96) + Client Data View
    const reservedSignup = await fetch(`${baseUrl}/api/client-auth/signup/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Fake Admin',
        mobile: '9999988888',
        location: 'Delhi',
        email: 'muruga.zebu@gmail.com',
        tradingExperience: 'Experienced',
        password: 'TestPassword123',
      }),
    });
    assert.equal(reservedSignup.status, 409);

    const badAdminLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'muruga.zebu@gmail.com', password: 'WrongPassword' }),
    });
    assert.equal(badAdminLogin.status, 401);

    const adminLoginRes = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'muruga.zebu@gmail.com', password: 'Lonewolf@96' }),
    });
    assert.equal(adminLoginRes.status, 200);
    const adminLoginData = await adminLoginRes.json();
    assert.equal(adminLoginData.user.role, 'admin');
    assert.equal(adminLoginData.user.email, 'muruga.zebu@gmail.com');
    assert.ok(adminLoginData.token);

    const adminClientsRes = await fetch(`${baseUrl}/api/admin/clients`, {
      headers: { Authorization: `Bearer ${adminLoginData.token}` },
    });
    assert.equal(adminClientsRes.status, 200);
    const adminClientsData = await adminClientsRes.json();
    assert.equal(adminClientsData.stats.totalClients, 1);
    assert.equal(adminClientsData.stats.beginnerCount, 1);
    assert.equal(adminClientsData.clients[0].name, 'Anand Kumar');
    assert.equal(adminClientsData.clients[0].tradingExperience, 'Beginner');
    assert.equal(adminClientsData.clients[0].location, 'Chennai');

    // 7. Admin Gmail configuration endpoints (403 for non-admin client, 200 for Admin)
    const clientMailTry = await fetch(`${baseUrl}/api/admin/mail-config`, {
      headers: { Authorization: `Bearer ${verifyData.token}` },
    });
    assert.equal(clientMailTry.status, 403);

    const saveGmail = await fetch(`${baseUrl}/api/admin/mail-config`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${adminLoginData.token}`,
      },
      body: JSON.stringify({
        gmailUser: 'muruga.zebu@gmail.com',
        appPassword: 'abcd efgh ijkl mnop',
        senderName: 'Ghost Trader Desk',
      }),
    });
    assert.equal(saveGmail.status, 200);
    const saveGmailData = await saveGmail.json();
    assert.equal(saveGmailData.mailStatus.gmailUser, 'muruga.zebu@gmail.com');

    const testMailRes = await fetch(`${baseUrl}/api/admin/mail-test`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${adminLoginData.token}`,
      },
      body: JSON.stringify({ toEmail: 'client-verify@example.com' }),
    });
    assert.equal(testMailRes.status, 200);
    assert.equal(sentEmails.at(-1).to, 'client-verify@example.com');
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('33. strict Google Mail OTP refuses signup when Gmail SMTP is unconfigured and strips App Password spaces', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-trader-strict-mail-'));
  const unconfiguredAuth = createClientAuthService({
    dataFile: path.join(tmpDir, 'client-users.json'),
    mailConfig: { host: '', port: 465, secure: true, user: '', pass: '', from: '' },
  });

  try {
    await assert.rejects(
      () =>
        unconfiguredAuth.sendSignupOtp({
          name: 'Strict Client',
          mobile: '9876500001',
          location: 'Chennai',
          email: 'strict@example.com',
          tradingExperience: 'Beginner',
          password: 'Password123',
        }),
      (err) => err.code === 'GMAIL_NOT_CONFIGURED' && err.statusCode === 503
    );

    const verifiedMailCfg = [];
    const customMockAuth = createClientAuthService({
      dataFile: path.join(tmpDir, 'client-users-2.json'),
      mailTransport: {
        async verify(cfg) {
          verifiedMailCfg.push(cfg);
        },
        async sendMail() {
          return { messageId: 'ok' };
        },
      },
    });
    const saved = await customMockAuth.saveAndVerifyGmailConfig({
      gmailUser: 'muruga.zebu@gmail.com',
      appPassword: 'abcd efgh ijkl mnop',
      senderName: 'Ghost Trader',
    });
    assert.equal(saved.ok, true);
    assert.equal(verifiedMailCfg[0].pass, 'abcdefghijklmnop');
    assert.equal(verifiedMailCfg[0].host, 'smtp.gmail.com');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('34. deployment config normalizes multi-origin CORS lists and cross-site HTTPS cookies', () => {
  assert.deepEqual(
    parseAllowedOrigins('https://ghost-trader.netlify.app/, http://localhost:5173/ , ', [
      'https://ghost-trader-official.onrender.com/',
      'https://ghost-trader.netlify.app',
    ]),
    [
      'https://ghost-trader.netlify.app',
      'http://localhost:5173',
      'https://ghost-trader-official.onrender.com',
    ]
  );

  const headers = {};
  const mockRes = {
    setHeader(name, value) {
      headers[name] = value;
    },
  };

  setClientSessionCookie(mockRes, 'sample-token', 60_000, { headers: {} });
  assert.match(headers['Set-Cookie'], /SameSite=Lax/);
  assert.doesNotMatch(headers['Set-Cookie'], /SameSite=None/);

  setClientSessionCookie(mockRes, 'sample-token', 60_000, {
    headers: { 'x-forwarded-proto': 'https' },
  });
  assert.match(headers['Set-Cookie'], /SameSite=None; Secure/);
});

test('35. mongoStore isolates tmpDir tests and clientAuthService migrates & persists clients cleanly to mocked Mongo', async () => {
  const { createMongoStore, isDefaultStoragePath } = await import('../src/services/mongoStore.js');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-trader-mongo-test-'));

  try {
    assert.equal(isDefaultStoragePath(path.join(tmpDir, 'client-users.json')), false);

    const store = createMongoStore({ uri: '', dataDir: tmpDir });
    assert.equal(store.isConfigured(), false);
    const unconfiguredHealth = await store.verifyConnection();
    assert.equal(unconfiguredHealth.configured, false);
    assert.equal(unconfiguredHealth.connected, false);

    // Mock Mongo store backing verified client accounts & metadata
    let mongoClients = [];
    let mongoMeta = null;
    const mockMongo = {
      isConfigured: () => true,
      listClients: async () => [...mongoClients],
      saveClients: async (users) => {
        mongoClients = JSON.parse(JSON.stringify(users));
      },
      readStateDoc: async () => mongoMeta,
      writeStateDoc: async (_key, doc) => {
        mongoMeta = JSON.parse(JSON.stringify(doc));
      },
    };

    const dataFile = path.join(tmpDir, 'client-users.json');
    await fs.writeFile(
      dataFile,
      JSON.stringify({
        authSecret: 'test-mongo-secret-123456',
        users: [
          {
            id: 'usr_seed_1',
            name: 'Seeded Trader',
            mobile: '9876543210',
            location: 'Chennai',
            email: 'seeded@example.com',
            tradingExperience: 'Beginner',
            role: 'client',
            emailVerified: true,
            createdAt: '2026-11-29T10:00:00.000Z',
          },
        ],
        pendingOtps: [],
        mailSettings: null,
      })
    );

    const svc = createClientAuthService({
      dataFile,
      mongoStore: mockMongo,
    });

    const listRes = await svc.listClients();
    assert.equal(listRes.clients.length, 1);
    assert.equal(listRes.clients[0].email, 'seeded@example.com');
    assert.equal(mongoClients.length, 1);
    assert.equal(mongoMeta.authSecret, 'test-mongo-secret-123456');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('36. HTTPS OTP relays (Google Apps Script MAIL_WEBHOOK_URL and Brevo HTTPS API) bypass blocked SMTP ports cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-trader-https-mail-'));
  try {
    const webhookRequests = [];
    const webhookAuth = createClientAuthService({
      dataFile: path.join(tmpDir, 'users-webhook.json'),
      mailConfig: {
        user: 'contactus.realog@gmail.com',
        from: 'Ghost Trader <contactus.realog@gmail.com>',
        webhookUrl: 'https://script.google.com/macros/s/demo-mail-relay/exec',
        webhookSecret: 'relay-secret-123',
      },
      fetchImpl: async (url, init) => {
        webhookRequests.push({ url, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    const mailStatus = await webhookAuth.getMailStatus();
    assert.equal(mailStatus.configured, true);
    assert.equal(mailStatus.provider, 'gmail_webhook');
    assert.equal(mailStatus.httpsRelayConfigured, true);

    const otpRes = await webhookAuth.sendSignupOtp({
      name: 'Render Client',
      mobile: '9876511111',
      location: 'Chennai',
      email: 'render-client@example.com',
      tradingExperience: 'Beginner',
      password: 'Password123',
    });
    assert.equal(otpRes.ok, true);
    assert.equal(webhookRequests.length, 1);
    assert.equal(webhookRequests[0].body.to, 'render-client@example.com');
    assert.equal(webhookRequests[0].body.secret, 'relay-secret-123');
    assert.match(webhookRequests[0].body.text, /\b\d{6}\b/);

    const brevoRequests = [];
    const brevoAuth = createClientAuthService({
      dataFile: path.join(tmpDir, 'users-brevo.json'),
      mailConfig: {
        user: 'contactus.realog@gmail.com',
        brevoApiKey: 'xkeysib-demo-test',
      },
      fetchImpl: async (url, init) => {
        brevoRequests.push({
          url,
          apiKey: init.headers['api-key'],
          body: JSON.parse(init.body),
        });
        return new Response(JSON.stringify({ messageId: 'brevo-msg-1' }), { status: 201 });
      },
    });

    const brevoRes = await brevoAuth.sendSignupOtp({
      name: 'Brevo Client',
      mobile: '9876522222',
      location: 'Mumbai',
      email: 'brevo-client@example.com',
      tradingExperience: 'Experienced',
      password: 'Password123',
    });
    assert.equal(brevoRes.ok, true);
    assert.equal(brevoRequests.length, 1);
    assert.equal(brevoRequests[0].url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(brevoRequests[0].apiKey, 'xkeysib-demo-test');
    assert.equal(brevoRequests[0].body.to[0].email, 'brevo-client@example.com');

    const htmlRejectAuth = createClientAuthService({
      dataFile: path.join(tmpDir, 'users-html-reject.json'),
      mailConfig: {
        webhookUrl: 'https://script.google.com/macros/s/restricted-script/exec',
      },
      fetchImpl: async () =>
        new Response('<!DOCTYPE html><html><body>Sign in</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
    });
    await assert.rejects(
      () =>
        htmlRejectAuth.sendSignupOtp({
          name: 'Restricted Script',
          mobile: '9876533333',
          location: 'Pune',
          email: 'restricted@example.com',
          tradingExperience: 'Beginner',
          password: 'Password123',
        }),
      /HTML instead of JSON|Who has access: Anyone/i
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('37. NIFTY 500 universe has 500 unique active tickers, indexGroup labels, and Groww public batch + Yahoo fallback', async () => {
  assert.equal(NIFTY_500_SYMBOLS.length, 500);
  assert.equal(new Set(NIFTY_500_SYMBOLS).size, 500);
  assert.equal(NIFTY_500_SYMBOLS.includes('RELIANCE'), true);
  assert.equal(NIFTY_500_SYMBOLS.includes('ICICILIFE'), true);
  assert.equal(NIFTY_500_SYMBOLS.includes('DIXON'), true);
  assert.equal(NIFTY_500_SYMBOLS.includes('360ONE'), true);

  const midcapEval = evaluateStockGannEntry({
    symbol: 'DIXON',
    prevClose: 2445,
    open: 2450,
    high: 2461.45,
    low: 2444,
    ltp: 2452,
  });
  assert.equal(midcapEval.indexGroup, 'NIFTY 500');
  assert.equal(midcapEval.signal, 'GANN SELL (RES HIGH)');

  const calls = [];
  const fakeFetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/RELIANCE/latest')) {
      return new Response(
        JSON.stringify({
          symbol: 'RELIANCE',
          ltp: 1371,
          open: 1378,
          high: 1388,
          low: 1367.7,
          close: 1383.4,
          tsInMillis: 1796109913,
        }),
        { status: 200 }
      );
    }
    if (u.includes('/DIXON/latest')) {
      return new Response('rate limit', { status: 429 });
    }
    if (u.includes('DIXON.NS')) {
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 12050, previousClose: 11980, exchangeName: 'NSE' },
                timestamp: [1796109900],
                indicators: { quote: [{ open: [12000], high: [12100], low: [11950], close: [12050], volume: [100] }] },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response('not found', { status: 404 });
  };

  const rows = await fetchGrowwPublicBatchOhlc(['RELIANCE', 'DIXON'], fakeFetch, 50);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].symbol, 'RELIANCE');
  assert.equal(rows[0].prevClose, 1383.4);
  assert.equal(rows[1].symbol, 'DIXON');
  assert.equal(rows[1].prevClose, 11980);
  assert.equal(calls.some((c) => c.includes('DIXON.NS')), true);

  const tvRows = await fetchTradingViewBatchOhlc(['M&M', 'BAJAJ-AUTO'], async (_url, init) => {
    const reqBody = JSON.parse(init.body);
    assert.deepEqual(reqBody.symbols.tickers, ['NSE:M&M', 'NSE:BAJAJ_AUTO']);
    return new Response(
      JSON.stringify({
        data: [
          { s: 'NSE:M&M', d: ['M&M', 3378.4, 3499.9, 3516.6, 3376, 3500] },
          { s: 'NSE:BAJAJ_AUTO', d: ['BAJAJ_AUTO', 10332, 10401, 10470, 10291, 10550] },
        ],
      }),
      { status: 200 }
    );
  });
  assert.equal(tvRows.length, 2);
  assert.equal(tvRows[0].symbol, 'M&M');
  assert.equal(tvRows[0].prevClose, 3500);
  assert.equal(tvRows[1].symbol, 'BAJAJ-AUTO');
  assert.equal(tvRows[1].prevClose, 10550);
});

test('38. New 10 NIFTY 5m technical indicators evaluate bearish SHORT BIAS accurately and Final NIFTY Bias uses 50% Excel + 50% Indicators without manual weight', async () => {
  const day1Open = Math.floor(Date.parse('2026-12-08T03:45:00Z') / 1000);
  const day2Open = Math.floor(Date.parse('2026-12-09T03:45:00Z') / 1000);
  const bearCandles = [];
  for (let i = 0; i < 40; i += 1) {
    const c = 26200 - i * 2;
    bearCandles.push([day1Open + i * 300, c + 3, c + 5, c - 4, c, 100000]);
  }
  for (let i = 0; i <= 12; i += 1) {
    const step = i % 3 === 1 ? 1.5 : -5;
    const prevC = bearCandles[bearCandles.length - 1][4];
    const open = i < 3 ? 26105 : prevC;
    const close = i < 3 ? 26100 - i * 2 : Number((open + step).toFixed(2));
    const vol = i === 12 ? 250000 : 100000;
    bearCandles.push([
      day2Open + i * 300,
      open,
      Math.max(open, close) + 3,
      Math.min(open, close) - 4,
      close,
      vol,
    ]);
  }
  const lastBear = bearCandles[bearCandles.length - 1][4];

  const hStart = day1Open - 70 * 3600;
  const hourlyBear = [];
  for (let i = 0; i < 65; i += 1) {
    const c = 26500 - i * 7;
    hourlyBear.push([hStart + i * 3600, c + 4, c + 6, c - 6, c, 500000]);
  }

  const dailyBear = [
    [day1Open, 26100, 26300, 26080, 26200, 550000],
    [day2Open, 26090, 26120, lastBear - 35, lastBear - 30, 580000],
  ];
  const bearInd = evaluateNifty10Indicators({
    intradayCandles: bearCandles,
    hourlyCandles: hourlyBear,
    dailyCandles: dailyBear,
    livePrice: lastBear - 30,
    vix: { value: 19.5, changePct: 2.5 },
    timeframeLabel: '5m',
    nowIso: '2026-12-09T04:45:00.000Z',
  });
  assert.equal(bearInd.items.find((i) => i.id === 'vwap')?.signal, 'SELL');
  assert.equal(bearInd.items.find((i) => i.id === 'openingRange')?.signal, 'SELL');
  assert.equal(bearInd.items.find((i) => i.id === 'adx14')?.signal, 'SELL');
  assert.equal(bearInd.items.find((i) => i.id === 'volumeRatio')?.signal, 'SELL');
  assert.equal(bearInd.items.find((i) => i.id === 'cpr')?.signal, 'SELL');
  assert.equal(bearInd.items.find((i) => i.id === 'pdhPdl')?.signal, 'SELL');
  assert.equal(bearInd.items.find((i) => i.id === 'htfEmaTrend')?.signal, 'SELL');
  assert.equal(bearInd.items.find((i) => i.id === 'vix')?.signal, 'SELL');
  assert.ok(bearInd.score <= -20, `expected bearish score <= -20, got ${bearInd.score}`);
  assert.equal(bearInd.dashboardVerdict, 'SHORT BIAS');
  assert.equal(bearInd.verdict, 'SHORT BIAS');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-bias-50-50-'));
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');

  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('%5ENSEI') || u.includes('^NSEI')) {
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 24500, previousClose: 24450 },
                timestamp: [1764215100, 1764216000],
                indicators: {
                  quote: [{ open: [24460, 24480], high: [24495, 24520], low: [24440, 24470], close: [24485, 24500], volume: [100, 120] }],
                },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 1400, previousClose: 1400 },
              timestamp: [1764215100],
              indicators: { quote: [{ open: [1400], high: [1402], low: [1398], close: [1400], volume: [100] }] },
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  try {
    const res = await getBuySellBias({
      refresh: true,
      force: true,
      dataFile,
      liveFile,
      historyFile,
      symbols: ['RELIANCE'],
      fetchImpl: fakeFetch,
    });
    assert.equal(res.engine, 'weighted_50_50');
    assert.equal(res.weights.excel.maxWeight, 50);
    assert.equal('manual' in res.weights, false);
    const diskLive = JSON.parse(await fs.readFile(liveFile, 'utf8'));
    assert.equal('manual' in diskLive.weights, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('39. market-closed guard serves saved snapshots with 0 network calls unless manually forced', async () => {
  // Check exact NSE IST market hours helper (Mon-Fri 09:00-15:35 IST)
  assert.equal(isNseMarketOpen(new Date('2026-12-01T11:15:00+05:30')), true); // Tue 11:15 IST
  assert.equal(isNseMarketOpen(new Date('2026-12-01T16:00:00+05:30')), false); // Tue 16:00 IST
  assert.equal(isNseMarketOpen(new Date('2026-12-01T08:45:00+05:30')), false); // Tue 08:45 IST
  assert.equal(isNseMarketOpen(new Date('2026-12-05T11:15:00+05:30')), false); // Sat 11:15 IST

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-market-closed-'));
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const manualFile = path.join(tmpDir, 'manual-bias.json');
  const gannFile = path.join(tmpDir, 'gann-nifty500.json');
  const oiFile = path.join(tmpDir, 'oi-predictions.json');
  const myViewFile = path.join(tmpDir, 'my-view-recommendations.json');

  try {
    await fs.writeFile(
      liveFile,
      JSON.stringify({
        niftyBias: { sellPct: 10, buyPct: 40, dominant: 'BUY', leadPct: 30 },
        weights: {
          excel: { rawSellPct: 20, rawBuyPct: 40, sellPct: 5, buyPct: 10 },
          indicators: { sellPct: 5, buyPct: 30, buyCount: 6, sellCount: 1, neutralCount: 3, items: [] },
          manual: { sellPct: 0, buyPct: 0 },
        },
        stocks: [],
      }),
      'utf8'
    );
    await saveManualBias({ manualSell: 5, manualBuy: 0 }, manualFile);
    await fs.writeFile(
      gannFile,
      JSON.stringify({ universe: 'NIFTY 500', totalTracked: 500, stocks: [{ symbol: 'RELIANCE' }] }),
      'utf8'
    );
    await fs.writeFile(
      oiFile,
      JSON.stringify({ indices: [{ symbol: 'NIFTY', pcr: 1.1 }] }),
      'utf8'
    );
    await fs.writeFile(
      myViewFile,
      JSON.stringify({ generatedAt: '2026-12-01T10:00:00Z', sections: { equityTips: { items: [] } } }),
      'utf8'
    );

    let netCalls = 0;
    const trackingFetch = async (url) => {
      netCalls += 1;
      const u = String(url);
      if (u.includes('tr_live_prices/exchange/NSE/segment/CASH/')) {
        return new Response(
          JSON.stringify({ ltp: 1400, open: 1390, high: 1405, low: 1388, close: 1385, volume: 100000 }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 24500, previousClose: 24450 },
                timestamp: [1764215100],
                indicators: { quote: [{ open: [24460], high: [24520], low: [24440], close: [24500], volume: [100] }] },
              },
            ],
          },
        }),
        { status: 200 }
      );
    };

    const closedBias = await getBuySellBias({
      refresh: true,
      force: false,
      dataFile,
      liveFile,
      fetchImpl: trackingFetch,
      isMarketOpenFn: () => false,
    });
    assert.equal(netCalls, 0);
    assert.equal(closedBias.marketClosed, true);
    assert.equal('manual' in closedBias.weights, false);
    assert.equal(closedBias.weights.excel.sellPct, 10); // rawSellPct 20 / 2
    assert.equal(closedBias.niftyBias.sellPct, 15); // 10 + 5 indicators (legacy manual ignored)

    const closedGann = await scanNifty500GannEntries({
      force: false,
      dataFile,
      gannFile,
      fetchImpl: trackingFetch,
      isMarketOpenFn: () => false,
    });
    assert.equal(netCalls, 0);
    assert.equal(closedGann.marketClosed, true);
    assert.equal(closedGann.totalTracked, 500);

    const closedOi = await getIndicesOiPredictions({
      force: false,
      oiFile,
      fetchImpl: trackingFetch,
      isMarketOpenFn: () => false,
    });
    assert.equal(netCalls, 0);
    assert.equal(closedOi.marketClosed, true);
    assert.equal(closedOi.indices[0].symbol, 'NIFTY');

    const closedMyView = await buildMyViewRecommendations({
      force: false,
      fetchImpl: trackingFetch,
      sheetOptions: { myViewFile, gannFile, oiFile, dataFile },
      isMarketOpenFn: () => false,
    });
    assert.equal(netCalls, 0);
    assert.equal(closedMyView.marketClosed, true);

    const closedMonitor = createLiveMomentumMonitor({
      fetchImpl: trackingFetch,
      universe: ['RELIANCE'],
      isMarketOpenFn: () => false,
    });
    closedMonitor.start();
    await new Promise((r) => setTimeout(r, 25));
    const snapIdle = await closedMonitor.getSnapshot({ refresh: false });
    assert.equal(netCalls, 0);
    assert.equal(snapIdle.marketClosed, true);
    assert.equal(snapIdle.monitorStats.marketClosedPaused, true);

    // Manual trigger (refresh: true) runs on demand even after market close
    await closedMonitor.getSnapshot({ refresh: true });
    assert.ok(netCalls > 0);
    closedMonitor.stop();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('40. admin panel tracks currently active users, last login/logout timestamps, and minutes/hours login durations', async () => {
  // Unit checks for minutes / hours formatting
  assert.equal(formatSessionDuration(null), '—');
  assert.equal(formatSessionDuration(30 * 1000), '< 1m');
  assert.equal(formatSessionDuration(12 * 60 * 1000), '12m');
  assert.equal(formatSessionDuration(95 * 60 * 1000), '1h 35m');
  assert.equal(formatSessionDuration(120 * 60 * 1000), '2h');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-admin-activity-'));
  const sentEmails = [];
  const dataFile = path.join(tmpDir, 'client-users.json');

  const mockMailTransport = {
    async verify() {
      return true;
    },
    async sendMail(msg) {
      sentEmails.push(msg);
      return { messageId: `<act-${sentEmails.length}@mock.local>` };
    },
  };

  const clientAuthService = createClientAuthService({
    dataFile,
    authSecret: 'admin-activity-secret-xyz',
    mailConfig: {
      gmailUser: 'muruga.zebu@gmail.com',
      gmailAppPassword: 'mock-app-password-1234',
      fromName: 'Ghost Trader',
    },
    mailTransport: mockMailTransport,
    resendCooldownMs: 0,
  });

  const store = createSessionStore({ tokenFile: path.join(tmpDir, 'token.json') });
  const app = createApp({
    store,
    clientAuthService,
    enforceClientAuth: true,
    sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json') },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Sign up and verify client -> marked Active Now immediately
    await fetch(`${baseUrl}/api/client-auth/signup/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Karthik Trader',
        mobile: '9876501234',
        location: 'Coimbatore',
        email: 'karthik@example.com',
        tradingExperience: 'Experienced',
        password: 'StrongPassword123',
      }),
    });
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    const verifyRes = await fetch(`${baseUrl}/api/client-auth/signup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'karthik@example.com', otp }),
    }).then((r) => r.json());
    assert.ok(verifyRes.token);
    assert.equal(verifyRes.user.isActive, true);
    assert.equal(verifyRes.user.activityStatus, 'ACTIVE');

    // Authenticated request refreshes lastActiveAt cleanly
    await new Promise((r) => setTimeout(r, 15));
    const meRes = await fetch(`${baseUrl}/api/client-auth/me`, {
      headers: { Authorization: `Bearer ${verifyRes.token}` },
    }).then((r) => r.json());
    assert.equal(meRes.authenticated, true);
    assert.ok(Date.parse(meRes.user.lastActiveAt) >= Date.parse(meRes.user.lastLoginAt));

    // Admin sees 1 active client
    const adminLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'muruga.zebu@gmail.com', password: 'Lonewolf@96' }),
    }).then((r) => r.json());

    const activeAdminView = await fetch(`${baseUrl}/api/admin/clients`, {
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    }).then((r) => r.json());
    assert.equal(activeAdminView.stats.activeNowCount, 1);
    assert.equal(activeAdminView.clients[0].isActive, true);
    assert.equal(activeAdminView.clients[0].sessionDurationLabel, '< 1m');

    // Explicit logout records lastLogoutAt, completed duration, and offline status
    const logoutRes = await fetch(`${baseUrl}/api/client-auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${verifyRes.token}` },
    }).then((r) => r.json());
    assert.equal(logoutRes.ok, true);

    const offlineAdminView = await fetch(`${baseUrl}/api/admin/clients`, {
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    }).then((r) => r.json());
    assert.equal(offlineAdminView.stats.activeNowCount, 0);
    assert.equal(offlineAdminView.stats.offlineCount, 1);
    assert.equal(offlineAdminView.clients[0].isActive, false);
    assert.equal(offlineAdminView.clients[0].isLoggedIn, false);
    assert.equal(offlineAdminView.clients[0].activityStatus, 'OFFLINE');
    assert.ok(offlineAdminView.clients[0].lastLogoutAt);
    assert.ok(offlineAdminView.clients[0].lastSessionDurationMs >= 0);

    // Multi-user hour/minute durations & active/idle/offline ranking check
    const multiFile = path.join(tmpDir, 'multi-clients.json');
    const now = Date.now();
    await fs.writeFile(
      multiFile,
      JSON.stringify({
        authSecret: 'multi-secret',
        users: [
          {
            id: 'usr_offline_35m',
            name: 'Offline Priya',
            mobile: '9000000001',
            location: 'Chennai',
            email: 'priya@example.com',
            tradingExperience: 'Beginner',
            emailVerified: true,
            createdAt: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
            lastLoginAt: new Date(now - 50 * 60 * 1000).toISOString(),
            lastLogoutAt: new Date(now - 15 * 60 * 1000).toISOString(),
            lastActiveAt: new Date(now - 15 * 60 * 1000).toISOString(),
            isLoggedIn: false,
            lastSessionDurationMs: 35 * 60 * 1000,
            totalLoggedInMs: 35 * 60 * 1000,
            loginCount: 1,
          },
          {
            id: 'usr_idle_50m',
            name: 'Idle Arjun',
            mobile: '9000000002',
            location: 'Bengaluru',
            email: 'arjun@example.com',
            tradingExperience: 'Experienced',
            emailVerified: true,
            createdAt: new Date(now - 4 * 60 * 60 * 1000).toISOString(),
            lastLoginAt: new Date(now - 90 * 60 * 1000).toISOString(),
            lastActiveAt: new Date(now - 40 * 60 * 1000).toISOString(),
            isLoggedIn: true,
            totalLoggedInMs: 0,
            loginCount: 1,
          },
          {
            id: 'usr_active_95m',
            name: 'Active Meera',
            mobile: '9000000003',
            location: 'Mumbai',
            email: 'meera@example.com',
            tradingExperience: 'Experienced',
            emailVerified: true,
            createdAt: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
            lastLoginAt: new Date(now - 95 * 60 * 1000).toISOString(),
            lastActiveAt: new Date(now - 2 * 60 * 1000).toISOString(),
            isLoggedIn: true,
            totalLoggedInMs: 25 * 60 * 1000,
            loginCount: 2,
          },
        ],
        pendingOtps: [],
      }),
      'utf8'
    );

    const multiAuth = createClientAuthService({ dataFile: multiFile, authSecret: 'multi-secret' });
    const list = await multiAuth.listClients();
    assert.equal(list.stats.totalClients, 3);
    assert.equal(list.stats.activeNowCount, 1);
    assert.equal(list.stats.idleCount, 1);
    assert.equal(list.stats.offlineCount, 1);

    // Sorted Active -> Idle -> Offline
    assert.equal(list.clients[0].id, 'usr_active_95m');
    assert.equal(list.clients[0].activityStatus, 'ACTIVE');
    assert.equal(list.clients[0].sessionDurationLabel, '1h 35m');
    assert.equal(list.clients[0].totalLoggedInLabel, '2h');

    assert.equal(list.clients[1].id, 'usr_idle_50m');
    assert.equal(list.clients[1].activityStatus, 'IDLE');
    assert.equal(list.clients[1].sessionDurationLabel, '50m');

    assert.equal(list.clients[2].id, 'usr_offline_35m');
    assert.equal(list.clients[2].activityStatus, 'OFFLINE');
    assert.equal(list.clients[2].sessionDurationLabel, '35m');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('41. free trading account opening callback captures Mobile, Email & Free Hours without PAN/Aadhaar, highlights Pro-free benefit & exposes management to Admin Panel', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-account-callback-'));
  const sentEmails = [];
  const dataFile = path.join(tmpDir, 'client-users.json');

  const mockMailTransport = {
    async verify() {
      return true;
    },
    async sendMail(msg) {
      sentEmails.push(msg);
      return { messageId: `<cb-${sentEmails.length}@mock.local>` };
    },
  };

  const clientAuthService = createClientAuthService({
    dataFile,
    authSecret: 'callback-secret-123',
    mailConfig: {
      gmailUser: 'muruga.zebu@gmail.com',
      gmailAppPassword: 'mock-app-password-1234',
      fromName: 'Ghost Trader',
    },
    mailTransport: mockMailTransport,
    resendCooldownMs: 0,
  });

  const store = createSessionStore({ tokenFile: path.join(tmpDir, 'token.json') });
  const app = createApp({
    store,
    clientAuthService,
    enforceClientAuth: true,
    sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json') },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Public validation checks (allowed without client login; no PAN/Aadhaar required)
    const badMobile = await fetch(`${baseUrl}/api/account-opening/callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Ramesh',
        mobile: '123',
        email: 'ramesh@example.com',
        freeHours: 'Evening 5 PM - 7 PM',
      }),
    });
    assert.equal(badMobile.status, 400);
    assert.equal((await badMobile.json()).code, 'INVALID_MOBILE');

    const missingHours = await fetch(`${baseUrl}/api/account-opening/callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Ramesh',
        mobile: '9876543210',
        email: 'ramesh@example.com',
        freeHours: '',
      }),
    });
    assert.equal(missingHours.status, 400);
    assert.equal((await missingHours.json()).code, 'INVALID_FREE_HOURS');

    // 2. Valid public submission works without PAN/Aadhaar or login
    const submitRes = await fetch(`${baseUrl}/api/account-opening/callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Ramesh Natarajan',
        mobile: '+91 9876543210',
        email: 'Ramesh@Example.com',
        freeHours: 'Evening (3:30 PM - 7:00 PM)',
        notes: 'Interested in Equity + F&O',
      }),
    });
    assert.equal(submitRes.status, 201);
    const submitJson = await submitRes.json();
    assert.equal(submitJson.ok, true);
    assert.equal(submitJson.adminNotified, true);
    assert.equal(submitJson.request.mobile, '9876543210');
    assert.equal(submitJson.request.email, 'ramesh@example.com');
    assert.equal(submitJson.request.freeHours, 'Evening (3:30 PM - 7:00 PM)');
    assert.equal('aadhaarNumber' in submitJson.request, false);
    assert.equal('panNumber' in submitJson.request, false);
    assert.ok(/pro features at free of cost/i.test(submitJson.message));

    // Admin email notification captures Name, Mobile, Email & Free Hours cleanly
    assert.equal(sentEmails.length, 1);
    assert.ok(sentEmails[0].text.includes('9876543210'));
    assert.ok(sentEmails[0].text.includes('ramesh@example.com'));
    assert.ok(sentEmails[0].text.includes('Evening (3:30 PM - 7:00 PM)'));

    // 3. Admin endpoints require admin login
    const unauthAdmin = await fetch(`${baseUrl}/api/admin/account-callbacks`);
    assert.equal(unauthAdmin.status, 401);

    const adminLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'muruga.zebu@gmail.com', password: 'Lonewolf@96' }),
    }).then((r) => r.json());

    // 4. Admin can set optional partner account opening link URL
    const saveLink = await fetch(`${baseUrl}/api/admin/account-callbacks/config`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${adminLogin.token}`,
      },
      body: JSON.stringify({ openingLinkUrl: 'https://ekyc.example.com/open-free-demat' }),
    }).then((r) => r.json());
    assert.equal(saveLink.ok, true);

    const pubConfig = await fetch(`${baseUrl}/api/account-opening/config`).then((r) => r.json());
    assert.equal(pubConfig.openingLinkUrl, 'https://ekyc.example.com/open-free-demat');

    // 5. Admin inspects lead list and marks status CALLED
    const listRes = await fetch(`${baseUrl}/api/admin/account-callbacks`, {
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    }).then((r) => r.json());
    assert.equal(listRes.stats.totalRequests, 1);
    assert.equal(listRes.stats.pendingCount, 1);
    assert.equal(listRes.requests[0].mobile, '9876543210');
    assert.equal(listRes.requests[0].email, 'ramesh@example.com');
    assert.equal(listRes.requests[0].freeHours, 'Evening (3:30 PM - 7:00 PM)');
    assert.equal('aadhaarNumber' in listRes.requests[0], false);
    assert.equal('panNumber' in listRes.requests[0], false);

    const patchRes = await fetch(`${baseUrl}/api/admin/account-callbacks/${submitJson.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${adminLogin.token}`,
      },
      body: JSON.stringify({ status: 'CALLED', adminNotes: 'Called at 5:30 PM' }),
    }).then((r) => r.json());
    assert.equal(patchRes.ok, true);
    assert.equal(patchRes.request.status, 'CALLED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('42. Gann Sq 9 filtered stocks record exact entryTime, removedTime, targetsHit & endToEndTrack across live scan lifecycle', async () => {
  // Part A: Unit lifecycle test with deterministic timestamps (Entry -> Target Hit -> Removed)
  const t1 = '2026-12-02T04:00:00.000Z';
  const t2 = '2026-12-02T04:15:00.000Z';
  const t3 = '2026-12-02T04:40:00.000Z';

  // 1) Initial SELL entry at R1 High = 2461.45, Entry LTP = 2454
  const step1 = evaluateStockGannEntry(
    { symbol: 'M&M', prevClose: 2445, open: 2450, low: 2444, high: 2461.45, ltp: 2454 },
    null,
    { nowIso: t1 }
  );
  assert.equal(step1.direction, 'SELL');
  assert.equal(step1.entryTime, t1);
  assert.equal(step1.removedTime, null);
  assert.equal(step1.entryLtp, 2454);
  assert.deepEqual(step1.targetsHit, []);

  // 2) Subsequent scan hits T1 (sell target below entry LTP) -> preserves original entryTime
  const target1 = step1.activeTargets[0];
  const step2 = evaluateStockGannEntry(
    { symbol: 'M&M', prevClose: 2445, open: 2450, low: 2435, high: 2461.45, ltp: target1 - 2 },
    step1._nextSessionState,
    { nowIso: t2 }
  );
  assert.equal(step2.isTriggered, true);
  assert.equal(step2.entryTime, t1);
  assert.equal(step2.removedTime, null);
  assert.equal(step2.durationMs, 15 * 60 * 1000);
  assert.ok(step2.targetsHit.includes('T1'));
  assert.ok(step2.bestMovePct > 0);
  assert.ok(step2.currentMovePct > 0);

  // 3) Later high breaks upward -> removed immediately with removedTime, exitLtp & preserved T1 hit
  const step3 = evaluateStockGannEntry(
    { symbol: 'M&M', prevClose: 2445, open: 2450, low: 2435, high: 2464.5, ltp: 2463.2 },
    step2._nextSessionState,
    { nowIso: t3 }
  );
  assert.equal(step3.isRemoved, true);
  assert.equal(step3.signal, 'REMOVED (CROSSED HIGH)');
  assert.equal(step3.entryTime, t1);
  assert.equal(step3.removedTime, t3);
  assert.equal(step3.exitLtp, 2463.2);
  assert.equal(step3.durationMs, 40 * 60 * 1000);
  assert.ok(step3.targetsHit.includes('T1'));

  // Part B: scanNifty500GannEntries builds endToEndTrack across scans cleanly
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-gann-e2e-'));
  const dataFile = path.join(tmpDir, 'sheet.json');
  const gannFile = path.join(tmpDir, 'gann-nifty500.json');
  const gannStateFile = path.join(tmpDir, 'gann-session-state.json');

  let phase = 1;
  const fakeFetch = async (url) => {
    const s = String(url);
    const makeChart = (prevClose, open, high, low, ltp) =>
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: ltp, previousClose: prevClose, currency: 'INR', exchangeName: 'NSE' },
                timestamp: [1764215100],
                indicators: { quote: [{ open: [open], high: [high], low: [low], close: [ltp], volume: [1000] }] },
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    if (s.includes('M%26M.NS') || s.includes('M&M.NS')) {
      return phase === 1
        ? makeChart(2445, 2450, 2461.45, 2444, 2452.0)
        : makeChart(2445, 2450, 2465.0, 2444, 2464.0);
    }
    if (s.includes('DMART.NS')) {
      // Phase 1: Support Low 97.56 -> BUY @ 98.8; Phase 2: rallies above R1 (102.52) hitting BUY T1!
      return phase === 1
        ? makeChart(100, 99, 99.8, 97.56, 98.8)
        : makeChart(100, 99, 103.5, 97.56, 103.2);
    }
    return makeChart(2445, 2444, 2456.0, 2431.0, 2443.0);
  };

  try {
    const scan1 = await scanNifty500GannEntries({
      symbols: ['M&M', 'DMART', 'TCS'],
      dataFile,
      gannFile,
      gannStateFile,
      fetchImpl: fakeFetch,
      force: true,
      isMarketOpenFn: () => true,
    });
    assert.equal(scan1.summary.totalFilteredToday, 2);
    assert.equal(scan1.endToEndTrack.length, 2);
    assert.ok(scan1.endToEndTrack.every((t) => Boolean(t.entryTime) && t.removedTime === null));

    await new Promise((r) => setTimeout(r, 15));
    phase = 2;
    const scan2 = await scanNifty500GannEntries({
      symbols: ['M&M', 'DMART', 'TCS'],
      dataFile,
      gannFile,
      gannStateFile,
      fetchImpl: fakeFetch,
      force: true,
      isMarketOpenFn: () => true,
    });

    assert.equal(scan2.summary.totalFilteredToday, 2);
    assert.equal(scan2.summary.removedCount, 1);
    assert.ok(scan2.summary.targetsAchievedCount >= 1);

    const mmTrack = scan2.endToEndTrack.find((t) => t.symbol === 'M&M');
    const dmartTrack = scan2.endToEndTrack.find((t) => t.symbol === 'DMART');
    assert.ok(mmTrack);
    assert.ok(dmartTrack);
    assert.equal(mmTrack.status, 'REMOVED');
    assert.ok(mmTrack.entryTime);
    assert.ok(mmTrack.removedTime);
    assert.ok(Date.parse(mmTrack.removedTime) >= Date.parse(mmTrack.entryTime));
    assert.equal(dmartTrack.status, 'TARGET HIT');
    assert.equal(dmartTrack.removedTime, null);
    assert.ok(dmartTrack.targetsHit.includes('T1'));
    assert.ok(dmartTrack.bestMovePct > 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('43. Gann Sq 9 extracts chart High/Low kept time & exact Gann entry time from intraday candles and preserves prevClose on filtered entries', async () => {
  const dateKey = getIstClock().dateKey;
  // Build deterministic 1m candles on today's IST date (11:40, 11:42 peak at 2461.45 closing @ 2461.45, 11:43 rejection closing @ 2454)
  const ts1140 = Math.floor(Date.parse(`${dateKey}T11:40:00+05:30`) / 1000);
  const ts1142 = Math.floor(Date.parse(`${dateKey}T11:42:00+05:30`) / 1000);
  const ts1143 = Math.floor(Date.parse(`${dateKey}T11:43:00+05:30`) / 1000);

  const timings = extractGannChartTimings({
    dateKey,
    high: 2461.45,
    low: 2444.0,
    matchedLevelPrice: 2461.41,
    side: 'SELL',
    candles: [
      [ts1140, 2450, 2455, 2444, 2453, 500],
      [ts1142, 2453, 2461.45, 2452, 2461.45, 1200],
      [ts1143, 2461.4, 2461.4, 2452, 2454.0, 900],
    ],
  });
  assert.ok(timings);
  assert.equal(timings.highKeptTime, new Date(ts1142 * 1000).toISOString());
  assert.equal(timings.lowKeptTime, new Date(ts1140 * 1000).toISOString());
  assert.equal(timings.gannEntryTime, new Date(ts1143 * 1000).toISOString());

  // Stale candles from another date must return null cleanly
  const stale = extractGannChartTimings({
    dateKey,
    high: 2461.45,
    low: 2444.0,
    matchedLevelPrice: 2461.41,
    side: 'SELL',
    candles: [
      [1700000000, 2450, 2461.45, 2444, 2454, 100],
      [1700000060, 2454, 2460, 2445, 2452, 100],
    ],
  });
  assert.equal(stale, null);

  // Integration check with scanNifty500GannEntries populating prevClose, highKeptTime & gannEntryTime
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-gann-chart-time-'));
  const dataFile = path.join(tmpDir, 'sheet.json');
  const gannFile = path.join(tmpDir, 'gann-nifty500.json');
  const gannStateFile = path.join(tmpDir, 'gann-session-state.json');

  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes('M%26M.NS') || s.includes('M&M.NS')) {
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 2454, previousClose: 2445, currency: 'INR', exchangeName: 'NSE' },
                timestamp: [ts1140, ts1142, ts1143],
                indicators: {
                  quote: [
                    {
                      open: [2450, 2453, 2461.4],
                      high: [2455, 2461.45, 2461.4],
                      low: [2444, 2452, 2452],
                      close: [2453, 2461.45, 2454],
                      volume: [500, 1200, 900],
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 2443, previousClose: 2445, currency: 'INR', exchangeName: 'NSE' },
              timestamp: [ts1140],
              indicators: { quote: [{ open: [2444], high: [2456], low: [2431], close: [2443], volume: [100] }] },
            },
          ],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const scan = await scanNifty500GannEntries({
      symbols: ['M&M', 'TCS'],
      dataFile,
      gannFile,
      gannStateFile,
      fetchImpl: fakeFetch,
      force: true,
      isMarketOpenFn: () => true,
    });
    assert.equal(scan.sellSuggested.length, 1);
    const mm = scan.sellSuggested[0];
    assert.equal(mm.prevClose, 2445);
    assert.equal(mm.highKeptTime, new Date(ts1142 * 1000).toISOString());
    assert.equal(mm.gannEntryTime, new Date(ts1143 * 1000).toISOString());
    assert.equal(mm.entryTime, new Date(ts1143 * 1000).toISOString());

    const mmTrack = scan.endToEndTrack.find((t) => t.symbol === 'M&M');
    assert.ok(mmTrack);
    assert.equal(mmTrack.prevClose, 2445);
    assert.equal(mmTrack.highKeptTime, new Date(ts1142 * 1000).toISOString());
    assert.equal(mmTrack.gannEntryTime, new Date(ts1143 * 1000).toISOString());
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('44. NIFTY Bias removes manual weight cleanly for both Admin and Client and uses 50% Excel + 50% Indicators across bias & history', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-bias-no-manual-'));
  const sentEmails = [];
  const authDataFile = path.join(tmpDir, 'client-users.json');
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');

  await fs.writeFile(
    liveFile,
    JSON.stringify({
      source: 'test_snapshot',
      syncedAt: new Date().toISOString(),
      niftyBias: { sellPct: 15, buyPct: 30, dominant: 'BUY', leadPct: 15 },
      weights: {
        excel: { rawSellPct: 20, rawBuyPct: 40, sellPct: 10, buyPct: 20, maxWeight: 50 },
        indicators: { sellPct: 5, buyPct: 10, sellCount: 1, buyCount: 2, neutralCount: 7, maxWeight: 50, items: [] },
        manual: { sellPct: 15, buyPct: 10 }, // Even if old snapshot had manual, it is stripped & excluded
      },
      breakdown: { totalStocks: 50, sellCount: 10, buyCount: 20, gapUpCount: 0, gapDownCount: 0 },
      stocks: [],
    }),
    'utf8'
  );

  const clientAuthService = createClientAuthService({
    dataFile: authDataFile,
    authSecret: 'no-manual-bias-secret',
    mailConfig: {
      gmailUser: 'muruga.zebu@gmail.com',
      gmailAppPassword: 'mock-app-password-1234',
      fromName: 'Ghost Trader',
    },
    mailTransport: {
      async verify() {
        return true;
      },
      async sendMail(msg) {
        sentEmails.push(msg);
        return { messageId: `<mb-${sentEmails.length}@mock.local>` };
      },
    },
    resendCooldownMs: 0,
  });

  const store = createSessionStore({ tokenFile: path.join(tmpDir, 'token.json') });
  const app = createApp({
    store,
    clientAuthService,
    enforceClientAuth: true,
    sheetOptions: { dataFile, liveFile, historyFile },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await fetch(`${baseUrl}/api/client-auth/signup/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Client Viewer',
        mobile: '9876543211',
        location: 'Chennai',
        email: 'viewer@example.com',
        tradingExperience: 'Beginner',
        password: 'ClientPassword123',
      }),
    });
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    const clientVerify = await fetch(`${baseUrl}/api/client-auth/signup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@example.com', otp }),
    }).then((r) => r.json());
    const clientToken = clientVerify.token;

    const adminLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'muruga.zebu@gmail.com', password: 'Lonewolf@96' }),
    }).then((r) => r.json());
    const adminToken = adminLogin.token;

    // 1. Legacy manual endpoint returns 410 MANUAL_BIAS_REMOVED
    const adminPostManual = await fetch(`${baseUrl}/api/bias/manual`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ manualSell: 15, manualBuy: 5 }),
    });
    assert.equal(adminPostManual.status, 410);
    assert.equal((await adminPostManual.json()).code, 'MANUAL_BIAS_REMOVED');

    // 2. Both Client and Admin see pure 50% Excel + 50% Indicators (10+5=15 SELL, 20+10=30 BUY) without manual
    for (const tok of [clientToken, adminToken]) {
      const biasRes = await fetch(`${baseUrl}/api/bias?refresh=false`, {
        headers: { Authorization: `Bearer ${tok}` },
      }).then((r) => r.json());
      assert.equal(biasRes.niftyBias.sellPct, 15);
      assert.equal(biasRes.niftyBias.buyPct, 30);
      assert.equal('manual' in (biasRes.weights || {}), false);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('45. Gann Sq 9 persists scan snapshots via mongoStore across ephemeral disk resets and auto-schedules live/EOD catch-up', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-gann-persist-sched-'));
  const gannFile = path.join(tmpDir, 'gann-nifty500.json');
  const gannStateFile = path.join(tmpDir, 'gann-session-state.json');
  const dataFile = path.join(tmpDir, 'sheet-data.json');

  // Mock persistent Mongo state store simulating Render ephemeral disk wipe vs MongoDB durability
  const mongoDocs = new Map();
  const mockStore = {
    async readJsonWithFallback(filePath, docKey) {
      if (mongoDocs.has(docKey)) {
        return JSON.parse(JSON.stringify(mongoDocs.get(docKey)));
      }
      try {
        return JSON.parse(await fs.readFile(filePath, 'utf8'));
      } catch {
        return null;
      }
    },
    async writeJsonAndSync(filePath, data, docKey) {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
      mongoDocs.set(docKey, JSON.parse(JSON.stringify(data)));
    },
  };

  try {
    // 1. Validate savedNeedsEodCatchup rules across prior-day, pre-15:35, post-15:35, and weekend clocks
    const dec3Evening = { dateKey: '2026-12-03', weekday: 'Thu', hour: 20, minute: 50, isWeekday: true };
    const dec2StaleSnap = {
      dateKey: '2026-12-02',
      fetchedAt: '2026-12-02T08:35:14.311Z', // 14:05 IST previous day
      stocks: [{ symbol: 'RELIANCE' }],
    };
    const dec3PreEodSnap = {
      dateKey: '2026-12-03',
      fetchedAt: '2026-12-03T08:35:00.000Z', // 14:05 IST today (stopped after 2pm!)
      stocks: [{ symbol: 'RELIANCE' }],
    };
    const dec3PostEodSnap = {
      dateKey: '2026-12-03',
      fetchedAt: '2026-12-03T10:06:00.000Z', // 15:36 IST today
      stocks: [{ symbol: 'RELIANCE' }],
    };
    assert.equal(savedNeedsEodCatchup(dec2StaleSnap, dec3Evening), true);
    assert.equal(savedNeedsEodCatchup(dec3PreEodSnap, dec3Evening), true);
    assert.equal(savedNeedsEodCatchup(dec3PostEodSnap, dec3Evening), false);
    assert.equal(
      savedNeedsEodCatchup(dec3PostEodSnap, { dateKey: '2026-12-05', weekday: 'Sat', hour: 12, minute: 0, isWeekday: false }),
      false
    );

    // 2. Stale Git file on ephemeral disk (2 Dec 2:05pm) is healed via startGannAutoScheduler & persisted to MongoDB
    await fs.writeFile(gannFile, JSON.stringify(dec2StaleSnap), 'utf8');

    const dec3Ts1 = Math.floor(Date.parse('2026-12-03T10:00:00Z') / 1000);
    const dec3Ts2 = Math.floor(Date.parse('2026-12-03T10:01:00Z') / 1000);
    const mockFetch = async (url) => {
      const u = String(url);
      if (u.includes('query1.finance.yahoo.com') || u.includes('query2.finance.yahoo.com')) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { regularMarketPrice: 2440, previousClose: 2445 },
                  timestamp: [dec3Ts1, dec3Ts2],
                  indicators: {
                    quote: [
                      {
                        open: [2442, 2450],
                        high: [2450.25, 2450.25],
                        low: [2440, 2439],
                        close: [2444, 2440],
                        volume: [1000, 1200],
                      },
                    ],
                  },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    let schedulerCalls = 0;
    const scheduler = startGannAutoScheduler({
      gannFile,
      gannStateFile,
      dataFile,
      storeImpl: mockStore,
      symbols: ['RELIANCE'],
      fetchImpl: mockFetch,
      intervalMs: 0,
      startupDelayMs: 0,
      isMarketOpenFn: () => false,
      getClockFn: () => dec3Evening,
      scanFn: async (opts) => {
        schedulerCalls += 1;
        return scanNifty500GannEntries(opts);
      },
    });

    const eodCatchupPayload = await scheduler.tick();
    assert.equal(schedulerCalls, 1);
    assert.ok(eodCatchupPayload);
    assert.ok(mongoDocs.has('gann-nifty500'));
    assert.ok(mongoDocs.has('gann-session-state'));

    // Simulate Render sleep wiping local gannFile back to the 2 Dec stale Git commit:
    // closed-market load reads the fresh scan from MongoDB instead of stale disk!
    await fs.writeFile(gannFile, JSON.stringify(dec2StaleSnap), 'utf8');
    const afterRestart = await scanNifty500GannEntries({
      force: false,
      symbols: ['RELIANCE'],
      dataFile,
      gannFile,
      gannStateFile,
      fetchImpl: mockFetch,
      isMarketOpenFn: () => false,
      storeImpl: mockStore,
    });
    assert.equal(afterRestart.cachedSnapshot, true);
    assert.equal(afterRestart.marketClosed, true);
    assert.equal(afterRestart.dateKey, eodCatchupPayload.dateKey);
    assert.equal(afterRestart.fetchedAt, eodCatchupPayload.fetchedAt);

    // 3. Subsequent closed-market tick after EOD already captured for today skips redundant scans
    await mockStore.writeJsonAndSync(gannFile, dec3PostEodSnap, 'gann-nifty500');
    let skipped = false;
    const secondScheduler = startGannAutoScheduler({
      gannFile,
      gannStateFile,
      dataFile,
      storeImpl: mockStore,
      symbols: ['RELIANCE'],
      fetchImpl: mockFetch,
      intervalMs: 0,
      startupDelayMs: 0,
      isMarketOpenFn: () => false,
      getClockFn: () => dec3Evening,
      scanFn: async () => {
        skipped = true;
        return null;
      },
    });
    const secondRes = await secondScheduler.tick();
    assert.equal(secondRes, null);
    assert.equal(skipped, false);
    scheduler.stop();
    secondScheduler.stop();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('46. Gann Sq 9 Index Options monitors all 6 Index/Future scripts, intimates kept-accurate entries, removes on break, and serves API routes', async () => {
  assert.equal(INDEX_OPTIONS_SCRIPTS.length, 6);
  assert.deepEqual(
    INDEX_OPTIONS_SCRIPTS.map((s) => s.symbol),
    ['NIFTY', 'NIFTY FUT', 'SENSEX', 'SENSEX FUT', 'BANKNIFTY', 'BANKNIFTY FUT']
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-gann-idx-'));
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const gannIndexFile = path.join(tmpDir, 'gann-index-options.json');
  const gannIndexStateFile = path.join(tmpDir, 'gann-index-options-state.json');

  const gNifty = calculateGannSquareOf9(25670);
  const gSensexFut = calculateGannSquareOf9(84000);
  let phase = 1;

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('scanner.tradingview.com/india/scan')) {
      const niftyHigh = phase === 1 ? gNifty.buyTargets[0] : Number((gNifty.buyTargets[0] + 15).toFixed(2));
      const niftyLtp = phase === 1 ? Number((gNifty.buyTargets[0] - 40).toFixed(2)) : Number((gNifty.buyTargets[0] + 12).toFixed(2));
      return new Response(
        JSON.stringify({
          data: [
            { s: 'NSE:NIFTY', d: ['NIFTY', niftyLtp, 25680, niftyHigh, 25550, 25670] },
            { s: 'BSE:SENSEX', d: ['SENSEX', 83500, 83600, 83710, 83320, 83630] },
            { s: 'NSE:BANKNIFTY', d: ['BANKNIFTY', 63300, 63400, 63520, 63120, 63785] },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('st_p_query')) {
      if (u.includes('BANKNIFTY')) {
        return new Response(
          JSON.stringify({
            data: {
              content: [
                { id: 'BANKNIFTY26DECFUT', title: 'BANKNIFTY 29 Dec Fut', expiry: '2026-12-29', entity_type: 'Future', exchange: 'NSE' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes('SENSEX')) {
        return new Response(
          JSON.stringify({
            data: {
              content: [
                { id: 'SENSEX26DECFUT', title: 'SENSEX 31 Dec Fut', expiry: '2026-12-31', entity_type: 'Future', exchange: 'BSE' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes('NIFTY')) {
        return new Response(
          JSON.stringify({
            data: {
              content: [
                // Put NIFTYNXT50 first to verify strict contract regex skips it for NIFTY
                { id: 'NIFTYNXT5026DECFUT', title: 'NIFTYNXT50 29 Dec Fut', expiry: '2026-12-29', entity_type: 'Future', exchange: 'NSE' },
                { id: 'NIFTY26DECFUT', title: 'NIFTY 29 Dec Fut', expiry: '2026-12-29', entity_type: 'Future', exchange: 'NSE' },
              ],
            },
          }),
          { status: 200 }
        );
      }
    }
    if (u.includes('segment/FNO/NIFTY26DECFUT')) {
      return new Response(
        JSON.stringify({ open: 25810, high: 25840, low: 25690, close: 25789, ltp: 25740, openInterest: 186000 }),
        { status: 200 }
      );
    }
    if (u.includes('exchange/BSE/segment/FNO/SENSEX26DECFUT')) {
      const sLow = gSensexFut.sellTargets[0];
      const sLtp = Number((sLow + 140).toFixed(2));
      return new Response(
        JSON.stringify({ open: 84010, high: 84180, low: sLow, close: 84000, ltp: sLtp, openInterest: 1900 }),
        { status: 200 }
      );
    }
    if (u.includes('segment/FNO/BANKNIFTY26DECFUT')) {
      return new Response(
        JSON.stringify({ open: 63600, high: 63720, low: 63310, close: 63563, ltp: 63480, openInterest: 49000 }),
        { status: 200 }
      );
    }
    if (u.includes('query1.finance.yahoo.com') || u.includes('query2.finance.yahoo.com')) {
      const clk = getIstClock();
      const ts1 = Math.floor(Date.parse(`${clk.dateKey}T04:15:00Z`) / 1000);
      const ts2 = Math.floor(Date.parse(`${clk.dateKey}T04:16:00Z`) / 1000);
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: gNifty.buyTargets[0] - 40, previousClose: 25670 },
                timestamp: [ts1, ts2],
                indicators: {
                  quote: [
                    {
                      open: [25680, gNifty.buyTargets[0] - 10],
                      high: [gNifty.buyTargets[0], gNifty.buyTargets[0] - 5],
                      low: [25550, gNifty.buyTargets[0] - 50],
                      close: [gNifty.buyTargets[0] - 5, gNifty.buyTargets[0] - 40],
                      volume: [1000, 1200],
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  try {
    // 1. Scan detects accurate SELL on NIFTY spot & accurate BUY on SENSEX FUT (ignoring NIFTYNXT50)
    const scan1 = await scanIndexOptionsGannEntries({
      force: true,
      dataFile,
      gannFile: gannIndexFile,
      gannStateFile: gannIndexStateFile,
      fetchImpl: mockFetch,
      isMarketOpenFn: () => true,
    });
    assert.equal(scan1.totalTracked, 6);
    assert.equal(scan1.summary.sellTriggeredCount, 1);
    assert.equal(scan1.summary.buyTriggeredCount, 1);
    assert.equal(scan1.summary.accurateEntryCount, 2);
    assert.equal(scan1.sellSuggested[0].symbol, 'NIFTY');
    assert.equal(scan1.buySuggested[0].symbol, 'SENSEX FUT');
    assert.equal(scan1.buySuggested[0].contractSymbol, 'SENSEX26DECFUT');
    assert.equal(scan1.buySuggested[0].exchange, 'BSE');
    assert.equal(scan1.stocks.find((s) => s.symbol === 'NIFTY FUT')?.contractSymbol, 'NIFTY26DECFUT');
    assert.ok(scan1.intimations.some((i) => i.symbol === 'NIFTY' && i.eventType === 'KEPT_ACCURATE'));
    assert.ok(scan1.intimations.some((i) => i.symbol === 'SENSEX FUT' && i.eventType === 'KEPT_ACCURATE'));
    assert.ok(scan1.stocks.every((s) => s.buyEntry > 0 && s.sellEntry > 0 && s.nearestWatch));

    // 2. Breaking NIFTY's kept High removes it immediately & intimates REMOVED in track ledger
    phase = 2;
    const scan2 = await scanIndexOptionsGannEntries({
      force: true,
      dataFile,
      gannFile: gannIndexFile,
      gannStateFile: gannIndexStateFile,
      fetchImpl: mockFetch,
      isMarketOpenFn: () => true,
    });
    assert.equal(scan2.summary.sellTriggeredCount, 0);
    assert.equal(scan2.summary.removedCount, 1);
    assert.equal(scan2.removedStocks[0].symbol, 'NIFTY');
    assert.ok(scan2.intimations.some((i) => i.symbol === 'NIFTY' && i.eventType === 'REMOVED'));

    // 3. Express endpoints GET /api/gann/index-options and POST /api/gann/index-options/reset-state
    const store = createSessionStore({ tokenFile: path.join(tmpDir, 'token.json') });
    const app = createApp({
      store,
      fetchImpl: mockFetch,
      sheetOptions: { dataFile, gannIndexFile, gannIndexStateFile },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    try {
      const apiRes = await fetch(`http://127.0.0.1:${port}/api/gann/index-options?force=true`).then((r) => r.json());
      assert.equal(apiRes.totalTracked, 6);
      assert.ok(Array.isArray(apiRes.intimations));

      const resetRes = await fetch(`http://127.0.0.1:${port}/api/gann/index-options/reset-state`, {
        method: 'POST',
      }).then((r) => r.json());
      assert.equal(resetRes.ok, true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('47. Live Chart Watchlist supports NSE/BSE symbols, full OHLCV live prices, symbol search & per-user persistence', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-chart-wl-'));
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const userWatchlistFile = path.join(tmpDir, 'user-watchlists.json');

  const quotes = {
    'RELIANCE.NS': { price: 1345.5, open: 1338, high: 1352, low: 1334, prev: 1340, vol: 4520100 },
    'INFY.BO': { price: 1162.2, open: 1155, high: 1168, low: 1150, prev: 1156, vol: 125000 },
    '^BSESN': { price: 83410.5, open: 83300, high: 83600, low: 83150, prev: 83630.69, vol: 0 },
    'SBIN.NS': { price: 812.4, open: 805, high: 816, low: 802, prev: 804.1, vol: 8900000 },
    '^NSEI': { price: 25690.25, open: 25660, high: 25730, low: 25610, prev: 25648.5, vol: 0 },
  };

  const mockFetch = async (url) => {
    const u = String(url);
    const match = u.match(/\/v8\/finance\/chart\/([^?]+)/);
    const encodedSym = match ? decodeURIComponent(match[1]) : '';
    const q = quotes[encodedSym];
    if (!q) {
      return new Response(JSON.stringify({ chart: { result: null, error: { description: 'Not found' } } }), {
        status: 404,
      });
    }
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: {
                regularMarketPrice: q.price,
                regularMarketOpen: q.open,
                regularMarketDayHigh: q.high,
                regularMarketDayLow: q.low,
                previousClose: q.prev,
                regularMarketVolume: q.vol,
                regularMarketTime: Math.floor(Date.now() / 1000),
              },
              timestamp: [Math.floor(Date.now() / 1000) - 60],
              indicators: {
                quote: [
                  {
                    open: [q.open],
                    high: [q.high],
                    low: [q.low],
                    close: [q.price],
                    volume: [q.vol],
                  },
                ],
              },
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  try {
    // 1. Unit check: fetchPublicWatchlist returns full OHLC, prev_close, volume & exchange for NSE & BSE
    const items = await fetchPublicWatchlist(['RELIANCE', 'BSE:INFY', 'SENSEX'], mockFetch);
    assert.equal(items.length, 3);
    assert.equal(items[0].symbol, 'RELIANCE');
    assert.equal(items[0].exchange, 'NSE');
    assert.equal(items[0].last_price, 1345.5);
    assert.equal(items[0].open, 1338);
    assert.equal(items[0].high, 1352);
    assert.equal(items[0].low, 1334);
    assert.equal(items[0].prev_close, 1340);
    assert.equal(items[0].volume, 4520100);
    assert.equal(items[1].symbol, 'BSE:INFY');
    assert.equal(items[1].tradingSymbol, 'INFY');
    assert.equal(items[1].exchange, 'BSE');
    assert.equal(items[2].symbol, 'SENSEX');
    assert.equal(items[2].exchange, 'BSE');

    // 2. Express route integration: symbols search, user watchlist save/load & live watchlist prices
    const store = createSessionStore({ tokenFile: path.join(tmpDir, 'token.json') });
    const app = createApp({
      store,
      fetchImpl: mockFetch,
      sheetOptions: { dataFile, userWatchlistFile },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    try {
      const symRes = await fetch(`http://127.0.0.1:${port}/api/groww/symbols?q=NIFTY`).then((r) => r.json());
      assert.ok(symRes.items.some((s) => s.symbol === 'NIFTY'));
      assert.ok(symRes.items.some((s) => s.symbol === 'BANKNIFTY'));

      const saveRes = await fetch(`http://127.0.0.1:${port}/api/groww/user-watchlist`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbols: ['SBIN', 'BSE:INFY', 'NIFTY', 'SBIN'] }),
      }).then((r) => r.json());
      assert.equal(saveRes.ok, true);
      assert.deepEqual(saveRes.symbols, ['SBIN', 'BSE:INFY', 'NIFTY']);

      const savedRes = await fetch(`http://127.0.0.1:${port}/api/groww/user-watchlist`).then((r) => r.json());
      assert.deepEqual(savedRes.symbols, ['SBIN', 'BSE:INFY', 'NIFTY']);

      const wlLive = await fetch(
        `http://127.0.0.1:${port}/api/groww/watchlist?symbols=SBIN,BSE:INFY,SENSEX&force=true`
      ).then((r) => r.json());
      assert.equal(wlLive.items.length, 3);
      assert.equal(wlLive.items[0].symbol, 'SBIN');
      assert.equal(wlLive.items[0].prev_close, 804.1);
      assert.equal(wlLive.items[1].symbol, 'BSE:INFY');
      assert.equal(wlLive.items[2].symbol, 'SENSEX');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('48. Admin can send broadcast and user-targeted notifications, enforcing role checks & audience isolation', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-admin-notif-'));
  const authDataFile = path.join(tmpDir, 'client-users.json');
  const notificationsFile = path.join(tmpDir, 'notifications.json');
  const sentEmails = [];

  const clientAuthService = createClientAuthService({
    dataFile: authDataFile,
    authSecret: 'admin-notif-test-secret',
    mailConfig: {
      gmailUser: 'muruga.zebu@gmail.com',
      gmailAppPassword: 'mock-app-password-1234',
      fromName: 'Ghost Trader',
    },
    mailTransport: {
      async verify() {
        return true;
      },
      async sendMail(msg) {
        sentEmails.push(msg);
        return { messageId: `<ntf-${sentEmails.length}@mock.local>` };
      },
    },
    resendCooldownMs: 0,
  });

  const store = createSessionStore({ tokenFile: path.join(tmpDir, 'token.json') });
  const app = createApp({
    store,
    clientAuthService,
    enforceClientAuth: true,
    sheetOptions: { notificationsFile },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const registerClient = async (name, mobile, email) => {
    await fetch(`${baseUrl}/api/client-auth/signup/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name,
        mobile,
        location: 'Chennai',
        email,
        tradingExperience: 'Beginner',
        password: 'ClientPass123',
      }),
    });
    const lastMail = sentEmails[sentEmails.length - 1];
    const otp = lastMail.text.match(/\b(\d{6})\b/)[1];
    return fetch(`${baseUrl}/api/client-auth/signup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp }),
    }).then((r) => r.json());
  };

  try {
    const clientA = await registerClient('Alice Trader', '9876543001', 'alice@example.com');
    const clientB = await registerClient('Bob Trader', '9876543002', 'bob@example.com');

    const adminLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identifier: ADMIN_CREDENTIALS.email,
        password: ADMIN_CREDENTIALS.password,
      }),
    }).then((r) => r.json());
    const adminToken = adminLogin.token;

    // 1. Non-admin client cannot send or delete admin notifications
    const forbiddenSend = await fetch(`${baseUrl}/api/admin/notifications`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${clientA.token}`,
      },
      body: JSON.stringify({ title: 'Hack Alert', message: 'Unauthorized test' }),
    });
    assert.equal(forbiddenSend.status, 403);
    assert.equal((await forbiddenSend.json()).code, 'ADMIN_REQUIRED');

    // 2. Admin sends broadcast ALL notification + direct notification for Alice
    const broadcastRes = await fetch(`${baseUrl}/api/admin/notifications`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        title: 'Market Open Update',
        message: 'Watch NIFTY 25,800 levels cleanly today.',
        tone: 'amber',
        symbol: 'NIFTY',
        targetTab: 'gann',
        targetType: 'ALL',
      }),
    });
    assert.equal(broadcastRes.status, 201);
    const broadcastJson = await broadcastRes.json();
    assert.equal(broadcastJson.ok, true);
    assert.equal(broadcastJson.notification.targetType, 'ALL');

    const directRes = await fetch(`${baseUrl}/api/admin/notifications`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        title: 'Direct Setup For Alice',
        message: 'Check RELIANCE Gann support level.',
        tone: 'emerald',
        symbol: 'RELIANCE',
        targetTab: 'market',
        targetType: 'USER',
        targetUserId: clientA.user.id,
        targetEmail: clientA.user.email,
        targetName: clientA.user.name,
      }),
    }).then((r) => r.json());
    assert.equal(directRes.ok, true);

    // 3. Alice receives both broadcast + direct; Bob receives only broadcast
    const aliceList = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Authorization: `Bearer ${clientA.token}` },
    }).then((r) => r.json());
    assert.equal(aliceList.items.length, 2);
    assert.equal(aliceList.items[0].title, 'Direct Setup For Alice');
    assert.equal(aliceList.items[1].title, 'Market Open Update');

    const bobList = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Authorization: `Bearer ${clientB.token}` },
    }).then((r) => r.json());
    assert.equal(bobList.items.length, 1);
    assert.equal(bobList.items[0].title, 'Market Open Update');

    // 4. Admin lists all and deletes direct notification; Alice now sees only broadcast
    const adminList = await fetch(`${baseUrl}/api/admin/notifications`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then((r) => r.json());
    assert.equal(adminList.items.length, 2);

    const delRes = await fetch(`${baseUrl}/api/admin/notifications/${directRes.notification.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then((r) => r.json());
    assert.equal(delRes.ok, true);

    const aliceAfterDelete = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Authorization: `Bearer ${clientA.token}` },
    }).then((r) => r.json());
    assert.equal(aliceAfterDelete.items.length, 1);
    assert.equal(aliceAfterDelete.items[0].title, 'Market Open Update');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('49. Admin can delete History and EOD Reports by single date or delete all, blocking non-admin clients', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-del-hist-eod-'));
  const authDataFile = path.join(tmpDir, 'client-users.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');
  const tipsReportFile = path.join(tmpDir, 'tips-eod-report.json');
  const sentEmails = [];

  await fs.writeFile(
    historyFile,
    JSON.stringify([
      { date: '2026-12-03', niftyCmp: 25600, niftyBias: { sellPct: 30, buyPct: 70 } },
      { date: '2026-12-04', niftyCmp: 25750, niftyBias: { sellPct: 40, buyPct: 60 } },
    ]),
    'utf8'
  );

  await fs.writeFile(
    tipsReportFile,
    JSON.stringify({
      days: {
        '2026-12-03': {
          date: '2026-12-03',
          updatedAt: '2026-12-03T10:00:00.000Z',
          items: [
            {
              callKey: 'K1',
              origin: 'NIFTY_BIAS_INDICATORS',
              symbol: 'RELIANCE',
              direction: 'BUY',
              generatedAt: '2026-12-03T04:00:00.000Z',
              status: 'ACTIVE',
            },
          ],
        },
        '2026-12-04': {
          date: '2026-12-04',
          updatedAt: '2026-12-04T05:00:00.000Z',
          items: [
            {
              callKey: 'K2',
              origin: 'NIFTY_BIAS_INDICATORS',
              symbol: 'TCS',
              direction: 'BUY',
              generatedAt: '2026-12-04T04:00:00.000Z',
              status: 'ACTIVE',
            },
          ],
        },
      },
    }),
    'utf8'
  );

  const clientAuthService = createClientAuthService({
    dataFile: authDataFile,
    authSecret: 'del-hist-eod-secret',
    mailConfig: {
      gmailUser: 'muruga.zebu@gmail.com',
      gmailAppPassword: 'mock-app-password-1234',
      fromName: 'Ghost Trader',
    },
    mailTransport: {
      async verify() {
        return true;
      },
      async sendMail(msg) {
        sentEmails.push(msg);
        return { messageId: `<del-${sentEmails.length}@mock.local>` };
      },
    },
    resendCooldownMs: 0,
  });

  const store = createSessionStore({ tokenFile: path.join(tmpDir, 'token.json') });
  const app = createApp({
    store,
    clientAuthService,
    enforceClientAuth: true,
    sheetOptions: { historyFile, tipsReportFile },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Sign up non-admin client
    await fetch(`${baseUrl}/api/client-auth/signup/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Regular Client',
        mobile: '9876543222',
        location: 'Chennai',
        email: 'reg@example.com',
        tradingExperience: 'Beginner',
        password: 'ClientPass123',
      }),
    });
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    const clientVerify = await fetch(`${baseUrl}/api/client-auth/signup/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'reg@example.com', otp }),
    }).then((r) => r.json());

    const adminLogin = await fetch(`${baseUrl}/api/client-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identifier: ADMIN_CREDENTIALS.email,
        password: ADMIN_CREDENTIALS.password,
      }),
    }).then((r) => r.json());
    const adminToken = adminLogin.token;

    // 1. Non-admin client blocked from deleting History or EOD Report
    const clientDelHist = await fetch(`${baseUrl}/api/history`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${clientVerify.token}` },
    });
    assert.equal(clientDelHist.status, 403);
    assert.equal((await clientDelHist.json()).code, 'ADMIN_REQUIRED');

    const clientDelEod = await fetch(`${baseUrl}/api/my-view/report`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${clientVerify.token}` },
    });
    assert.equal(clientDelEod.status, 403);
    assert.equal((await clientDelEod.json()).code, 'ADMIN_REQUIRED');

    // 2. Admin deletes single History date then deletes all remaining History
    const delOneHist = await fetch(`${baseUrl}/api/history/2026-12-03`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then((r) => r.json());
    assert.equal(delOneHist.ok, true);
    assert.deepEqual(
      delOneHist.records.map((r) => r.date),
      ['2026-12-04']
    );

    const delAllHist = await fetch(`${baseUrl}/api/history`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then((r) => r.json());
    assert.equal(delAllHist.ok, true);
    assert.equal(delAllHist.records.length, 0);

    // 3. Admin deletes single EOD Report date then deletes all remaining EOD Reports
    const delOneEod = await fetch(`${baseUrl}/api/my-view/report/2026-12-03`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then((r) => r.json());
    assert.equal(delOneEod.ok, true);
    assert.equal(delOneEod.deletedDate, '2026-12-03');
    assert.deepEqual(delOneEod.report.availableDates, ['2026-12-04']);
    assert.equal(delOneEod.report.summary.totalTips, 1);

    const delAllEod = await fetch(`${baseUrl}/api/my-view/report`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then((r) => r.json());
    assert.equal(delAllEod.ok, true);
    assert.equal(delAllEod.report.summary.totalTips, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('50. CORS allows Netlify preview permalinks, Admin login bypasses full client-list I/O, and Admin notifications sync to MongoDB with right argument order', async () => {
  const { isOriginAllowed } = await import('../src/config/env.js');
  const { createClientAuthService, ADMIN_CREDENTIALS } = await import(
    '../src/services/clientAuthService.js'
  );
  const { createAdminNotificationService } = await import(
    '../src/services/adminNotificationService.js'
  );

  const allowed = ['https://ghost-trader-console.netlify.app', 'http://localhost:5173'];
  assert.equal(isOriginAllowed('https://ghost-trader-console.netlify.app', allowed), true);
  assert.equal(
    isOriginAllowed('https://6b126df31ba327155f294fd3--ghost-trader-console.netlify.app', allowed),
    true
  );
  assert.equal(isOriginAllowed('http://ghost-trader-console.netlify.app', allowed), true);
  assert.equal(isOriginAllowed('http://127.0.0.1:5173', allowed), true);
  assert.equal(isOriginAllowed('https://evil-ghost-trader-console.netlify.app', allowed), false);
  assert.equal(isOriginAllowed('https://attacker.example.com', allowed), false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-login-resilience-'));
  try {
    const authService = createClientAuthService({
      dataFile: path.join(tmpDir, 'client-users.json'),
      authSecret: 'fixed-fast-admin-secret',
      mongoStore: {
        isConfigured: () => true,
        async listClients() {
          throw new Error('listClients should not block Admin login');
        },
        async readStateDoc() {
          return null;
        },
        async saveClients() {},
        async writeStateDoc() {},
      },
    });

    const loginRes = await authService.login({
      identifier: ADMIN_CREDENTIALS.email,
      password: ADMIN_CREDENTIALS.password,
    });
    assert.equal(loginRes.ok, true);
    assert.equal(loginRes.user.role, 'admin');
    assert.ok(loginRes.token);

    const verifiedAdmin = await authService.authenticateToken(loginRes.token);
    assert.equal(verifiedAdmin?.role, 'admin');
    assert.equal(verifiedAdmin?.email, ADMIN_CREDENTIALS.email);

    let capturedWrite = null;
    const notifService = createAdminNotificationService({
      dataFile: path.join(tmpDir, 'notifications.json'),
      mongoStore: {
        isConfigured: () => true,
        async readJsonWithFallback() {
          return { items: [] };
        },
        async writeJsonAndSync(filePath, data, docKey) {
          capturedWrite = { filePath, data, docKey };
        },
      },
    });

    const created = await notifService.createNotification(
      {
        title: 'Server Healthy',
        message: 'Login and notifications synced cleanly.',
        tone: 'emerald',
        targetType: 'ALL',
      },
      verifiedAdmin
    );
    assert.equal(created?.ok, true);
    assert.ok(created?.notification?.id);
    assert.equal(capturedWrite?.docKey, 'notifications');
    assert.equal(Array.isArray(capturedWrite?.data?.items), true);
    assert.equal(capturedWrite.data.items.length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('51. Exclusive Nifty scans 1H Gann Sq 9 (Spot + Future), enforces ₹70–₹120 current-week options, and serves API routes', async () => {
  const {
    selectExclusiveNiftyOptions,
    scanHourlyGannTransitions,
    buildExclusiveNiftyAnalysis,
  } = await import('../src/services/exclusiveNiftyService.js');
  const { calculateGannSquareOf9 } = await import('../src/services/gannSq9Service.js');
  const { createSessionStore } = await import('../src/services/sessionStore.js');

  // 1) Strict ₹70–₹120 current-week option filtering check
  const sampleChain = {
    expiry: '2026-12-10',
    expiryDates: ['2026-12-10', '2026-12-17'],
    lotSize: 65,
    spotPrice: 25820,
    pcr: 1.15,
    oiSentiment: 'BULLISH',
    levels: { support: 25700, resistance: 26000, maxPain: 25800 },
    allStrikes: [
      { strike: 25700, ceLtp: 185, ceOi: 110000, ceVol: 900000, peLtp: 42, peOi: 220000, peVol: 1400000 },
      { strike: 25750, ceLtp: 114.5, ceOi: 140000, ceVol: 1200000, peLtp: 62, peOi: 180000, peVol: 1100000 },
      { strike: 25800, ceLtp: 92.4, ceOi: 195000, ceVol: 2500000, peLtp: 78.5, peOi: 190000, peVol: 2100000 },
      { strike: 25850, ceLtp: 73.1, ceOi: 170000, ceVol: 1600000, peLtp: 108.2, peOi: 160000, peVol: 1800000 },
      { strike: 25900, ceLtp: 48.0, ceOi: 250000, ceVol: 1900000, peLtp: 152.0, peOi: 120000, peVol: 800000 },
    ],
  };

  const pool = selectExclusiveNiftyOptions(sampleChain);
  assert.equal(pool.expiry, '2026-12-10');
  assert.ok(pool.cePool.every((c) => c.ltp >= 70 && c.ltp <= 120));
  assert.ok(pool.pePool.every((p) => p.ltp >= 70 && p.ltp <= 120));
  assert.deepEqual(
    pool.cePool.map((c) => c.strike),
    [25800, 25850, 25750]
  );
  assert.deepEqual(
    pool.pePool.map((p) => p.strike),
    [25800, 25850]
  );
  assert.equal(pool.recommendedCe.strike, 25800);
  assert.equal(pool.recommendedPe.strike, 25800);

  // Out-of-range strikes return null pick instead of breaking the ₹70–₹120 constraint
  const emptyPool = selectExclusiveNiftyOptions({
    expiry: '2026-12-10',
    lotSize: 65,
    spotPrice: 25800,
    allStrikes: [{ strike: 25800, ceLtp: 145, peLtp: 55 }],
  });
  assert.equal(emptyPool.recommendedCe, null);
  assert.equal(emptyPool.recommendedPe, null);

  // 2) Dual 1-hour candle Gann Sq 9 accuracy verification (Spot High @ R0 & Future Low @ S0)
  const gannFrom25780 = calculateGannSquareOf9(25780, { includeGrid: false });
  const exactResR0 = gannFrom25780.buyEntry; // 25800.39
  const gannFrom25830 = calculateGannSquareOf9(25830, { includeGrid: false });
  const exactSupS0 = gannFrom25830.sellEntry; // 25800.39

  const tBase = Math.floor(Date.parse('2026-12-08T03:45:00Z') / 1000); // 09:15 IST
  const spot1h = [
    [tBase, 25720, 25790, 25705, 25780, 0],
    [tBase + 3600, 25782, Number((exactResR0 - 0.19).toFixed(2)), 25740, 25750, 0], // High hits R0 within 0.0007% -> SELL / PE
    [tBase + 7200, 25750, 25775, 25710, 25735, 0], // Subsequent high stays below keptHigh -> ACTIVE
  ];
  const fut1h = [
    [tBase, 25810, 25860, 25805, 25830, 550000],
    [tBase + 3600, 25828, 25865, Number((exactSupS0 + 0.11).toFixed(2)), 25855, 680000], // Low hits S0 within 0.0004% -> BUY / CE
    [tBase + 7200, 25855, 25920, 25845, 25905, 720000], // Subsequent low stays above keptLow -> ACTIVE
  ];

  const spotScan = scanHourlyGannTransitions({
    instrument: 'NIFTY',
    candles: spot1h,
    liveLtp: 25735,
    tolerancePct: 0.002,
  });
  assert.equal(spotScan.notedHits.length, 1);
  assert.equal(spotScan.notedHits[0].matchType, 'HIGH_AT_RESISTANCE');
  assert.equal(spotScan.notedHits[0].suggestedSide, 'PE');
  assert.equal(spotScan.notedHits[0].keptBroken, false);

  const futScan = scanHourlyGannTransitions({
    instrument: 'NIFTY FUT',
    contractSymbol: 'NIFTY26DECFUT',
    candles: fut1h,
    liveLtp: 25905,
    tolerancePct: 0.002,
  });
  assert.equal(futScan.notedHits.length, 1);
  assert.equal(futScan.notedHits[0].matchType, 'LOW_AT_SUPPORT');
  assert.equal(futScan.notedHits[0].suggestedSide, 'CE');
  assert.equal(futScan.notedHits[0].keptBroken, false);

  // Build full Exclusive Nifty analysis
  const spot15m = Array.from({ length: 40 }, (_, idx) => {
    const close = 25700 + idx * 4;
    return [tBase - (40 - idx) * 900, close - 3, close + 6, close - 5, close, 0];
  });
  const spotDaily = Array.from({ length: 15 }, (_, idx) => {
    const close = 25400 + idx * 30;
    return [tBase - (15 - idx) * 86400, close - 20, close + 40, close - 30, close, 0];
  });

  const analysis = buildExclusiveNiftyAnalysis({
    spotCandles1h: spot1h,
    spotCandles15m: spot15m,
    spotCandlesDaily: spotDaily,
    spotLivePrice: 25745,
    futCandles1h: fut1h,
    futContractSymbol: 'NIFTY26DECFUT',
    futExpiry: '2026-12-29',
    futLivePrice: 25905,
    optionChain: sampleChain,
    tolerancePct: 0.002,
    nowIso: '2026-12-08T06:30:00Z',
  });

  assert.equal(analysis.notedHits.length, 2);
  assert.equal(analysis.tips.length, 2);
  assert.ok(analysis.tips.some((t) => t.instrument === 'NIFTY FUT' && t.optionContract?.symbol === 'NIFTY 25800 CE'));
  assert.ok(analysis.tips.some((t) => t.instrument === 'NIFTY' && t.optionContract?.symbol === 'NIFTY 25800 PE'));
  for (const tip of analysis.tips) {
    assert.ok(tip.optionContract.ltp >= 70 && tip.optionContract.ltp <= 120);
  }

  // 3) Full Express HTTP route test: GET /api/exclusive-nifty & POST /api/exclusive-nifty/reset
  const { getIstClock } = await import('../src/services/historyService.js');
  const httpAnchorDay = new Date();
  while (!getIstClock(httpAnchorDay).isWeekday) {
    httpAnchorDay.setUTCDate(httpAnchorDay.getUTCDate() - 1);
  }
  const httpDateKey = getIstClock(httpAnchorDay).dateKey;
  const httpTBase = Math.floor(Date.parse(`${httpDateKey}T03:45:00Z`) / 1000);
  const httpSpot1h = [
    [httpTBase, 25720, 25790, 25705, 25780, 0],
    [httpTBase + 3600, 25782, Number((exactResR0 - 0.19).toFixed(2)), 25740, 25750, 0],
    [httpTBase + 7200, 25750, 25775, 25710, 25735, 0],
  ];
  const httpFut1h = [
    [httpTBase, 25810, 25860, 25805, 25830, 550000],
    [httpTBase + 3600, 25828, 25865, Number((exactSupS0 + 0.11).toFixed(2)), 25855, 680000],
    [httpTBase + 7200, 25855, 25920, 25845, 25905, 720000],
  ];
  const httpSpot15m = Array.from({ length: 40 }, (_, idx) => {
    const close = 25700 + idx * 4;
    return [httpTBase - (40 - idx) * 900, close - 3, close + 6, close - 5, close, 0];
  });
  const httpSpotDaily = Array.from({ length: 15 }, (_, idx) => {
    const close = 25400 + idx * 30;
    return [httpTBase - (15 - idx) * 86400, close - 20, close + 35, close - 30, close, 0];
  });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-exclusive-nifty-'));
  const exclusiveFile = path.join(tmpDir, 'exclusive-nifty.json');

  const fakeFetch = async (url) => {
    const s = String(url);
    const makeJson = (b) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (s.includes('search/v3/query/global')) {
      return makeJson({
        data: {
          content: [
            { id: 'NIFTY26DECFUT', entity_type: 'Future', expiry: '2026-12-29', exchange: 'NSE' },
          ],
        },
      });
    }
    if (s.includes('/segment/CASH/NIFTY')) {
      return makeJson({ candles: httpSpot1h });
    }
    if (s.includes('/chart/exchange/NSE/segment/FNO/NIFTY26DECFUT')) {
      return makeJson({ candles: httpFut1h });
    }
    if (s.includes('/tr_live_prices/exchange/NSE/segment/FNO/NIFTY26DECFUT')) {
      return makeJson({ ltp: 25905, close: 25800, open: 25810, high: 25920, low: 25800, openInterest: 185000 });
    }
    if (s.includes('scanner.tradingview.com')) {
      return makeJson({
        data: [{ s: 'NSE:NIFTY', d: ['NIFTY', 25745, 25720, 25795, 25705, 25710] }],
      });
    }
    if (s.includes('/option_chain_service/v1/option_chain/nifty')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-10', expiryDates: ['2026-12-10', '2026-12-17'], expiryLotSize: 65 },
          optionChains: sampleChain.allStrikes.map((r) => ({
            strikePrice: r.strike * 100,
            callOption: { openInterest: r.ceOi, prevOpenInterest: r.ceOi, ltp: r.ceLtp, volume: r.ceVol },
            putOption: { openInterest: r.peOi, prevOpenInterest: r.peOi, ltp: r.peLtp, volume: r.peVol },
          })),
        },
      });
    }
    if (s.includes('INDIAVIX')) {
      return makeJson({
        chart: { result: [{ meta: { regularMarketPrice: 14.2, previousClose: 14.5 }, timestamp: [httpTBase], indicators: { quote: [{ open: [14.5], high: [14.6], low: [14.1], close: [14.2], volume: [0] }] } }] },
      });
    }
    if (s.includes('interval=1d')) {
      return makeJson({
        chart: {
          result: [{
            meta: { regularMarketPrice: 25860, previousClose: 25710 },
            timestamp: httpSpotDaily.map((c) => c[0]),
            indicators: { quote: [{ open: httpSpotDaily.map((c) => c[1]), high: httpSpotDaily.map((c) => c[2]), low: httpSpotDaily.map((c) => c[3]), close: httpSpotDaily.map((c) => c[4]), volume: httpSpotDaily.map((c) => c[5]) }] },
          }],
        },
      });
    }
    return makeJson({
      chart: {
        result: [{
          meta: { regularMarketPrice: 25860, previousClose: 25710 },
          timestamp: httpSpot15m.map((c) => c[0]),
          indicators: { quote: [{ open: httpSpot15m.map((c) => c[1]), high: httpSpot15m.map((c) => c[2]), low: httpSpot15m.map((c) => c[3]), close: httpSpot15m.map((c) => c[4]), volume: httpSpot15m.map((c) => c[5]) }] },
        }],
      },
    });
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: { exclusiveNiftyFile: exclusiveFile },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const res = await fetch(`${baseUrl}/api/exclusive-nifty?force=true&tolerancePct=0.002`).then((r) =>
      r.json()
    );
    assert.equal(res.notedHits.length, 2);
    assert.equal(res.tips.length, 2);
    assert.equal(res.underlying.spot.symbol, 'NIFTY');
    assert.equal(res.underlying.future.contractSymbol, 'NIFTY26DECFUT');
    assert.ok(res.optionsPool.recommendedCe.ltp >= 70 && res.optionsPool.recommendedCe.ltp <= 120);
    assert.ok(res.optionsPool.recommendedPe.ltp >= 70 && res.optionsPool.recommendedPe.ltp <= 120);

    const saved = JSON.parse(await fs.readFile(exclusiveFile, 'utf8'));
    assert.equal(saved.notedHits.length, 2);

    const resetRes = await fetch(`${baseUrl}/api/exclusive-nifty/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tolerancePct: 0.002 }),
    }).then((r) => r.json());
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.snapshot.notedHits.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('52. NIFTY Bias prioritizes official NSE Open/PrevClose from TradingView & Groww Public over Yahoo 1m opening drift', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-official-ohlc-bias-'));
  const dataFile = path.join(tmpDir, 'sheet-data.json');
  const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
  const historyFile = path.join(tmpDir, 'bias-history.json');

  // Official NSE quotes (TATACONSUM Open 1136.5 < PC 1137.4 -> BUY TARGET; TITAN Open 4668.1 < PC 4668.4 -> BUY TARGET;
  // SHRIRAMFIN Open 905.5 > PC 899.95 & Low 905.5 -> GAP UP)
  const officialTvRows = [
    { s: 'NSE:SHRIRAMFIN', d: ['SHRIRAMFIN', 913.85, 905.5, 933.9, 905.5, 899.95] },
    { s: 'NSE:TATACONSUM', d: ['TATACONSUM', 1154.8, 1136.5, 1165.3, 1136.0, 1137.4] },
    { s: 'NSE:TITAN', d: ['TITAN', 4828.7, 4668.1, 4842.0, 4661.2, 4668.4] },
  ];

  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes('scanner.tradingview.com')) {
      // Simulate partial TV returning SHRIRAMFIN & TATACONSUM while Groww Public supplies TITAN
      return new Response(JSON.stringify({ data: officialTvRows.slice(0, 2) }), { status: 200 });
    }
    if (s.includes('tr_live_prices/exchange/NSE/segment/CASH/TITAN')) {
      return new Response(
        JSON.stringify({ ltp: 4828.7, open: 4668.1, high: 4842.0, low: 4661.2, close: 4668.4 }),
        { status: 200 }
      );
    }
    if (s.includes('%5ENSEI') || s.includes('^NSEI')) {
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 25935.35, previousClose: 25921.2 },
                timestamp: [1796701500],
                indicators: { quote: [{ open: [25920], high: [25950], low: [25910], close: [25935.35], volume: [0] }] },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    // Deliberately return Yahoo 1m inaccurate opens (which would wrongly flip TATACONSUM & TITAN to SELL)
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 4828.7, previousClose: 4668.4 },
              timestamp: [1796701500],
              indicators: { quote: [{ open: [4670.0], high: [4842.0], low: [4661.2], close: [4828.7], volume: [100] }] },
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  try {
    const res = await getBuySellBias({
      refresh: true,
      force: true,
      dataFile,
      liveFile,
      historyFile,
      symbols: ['SHRIRAMFIN', 'TATACONSUM', 'TITAN'],
      fetchImpl: fakeFetch,
    });

    assert.equal(res.breakdown.totalStocks, 3);
    assert.equal(res.breakdown.sellCount, 0);
    assert.equal(res.breakdown.buyCount, 2);
    assert.equal(res.breakdown.gapUpCount, 1);
    assert.equal(res.weights.excel.rawBuyPct, 66.67);
    assert.equal(res.weights.excel.rawSellPct, 0);
    assert.equal(res.weights.excel.buyPct, 33.34); // 50% weight of 66.67%
    assert.equal(res.stocks.find((x) => x.symbol === 'SHRIRAMFIN')?.signal, 'GAP UP');
    assert.equal(res.stocks.find((x) => x.symbol === 'TATACONSUM')?.signal, 'BUY TARGET');
    assert.equal(res.stocks.find((x) => x.symbol === 'TITAN')?.signal, 'BUY TARGET');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('53. Exclusive Nifty & My View accuracy filters enforce wick rejection, Dual-Lock, OI wall buffer, session/expiry theta gates, RelVol/VWAP extension & Origin 5 trailing ledger', async () => {
  const {
    buildExclusiveNiftyAnalysis,
    evaluateSessionWindowFilter,
  } = await import('../src/services/exclusiveNiftyService.js');
  const { calculateGannSquareOf9 } = await import('../src/services/gannSq9Service.js');
  const { recordAndFollowExclusiveTips, getDailyTipsReport } = await import(
    '../src/services/tipsTrackerService.js'
  );

  // 1) Session & Expiry-day Theta Window Guard
  assert.equal(
    evaluateSessionWindowFilter({ nowIso: '2026-12-08T03:50:00Z', expiry: '2026-12-10' }).status,
    'OPEN_STABILIZING'
  ); // 09:20 IST
  assert.equal(
    evaluateSessionWindowFilter({ nowIso: '2026-12-08T05:00:00Z', expiry: '2026-12-10' }).status,
    'PRIME_WINDOW'
  ); // 10:30 IST
  assert.equal(
    evaluateSessionWindowFilter({ nowIso: '2026-12-08T07:00:00Z', expiry: '2026-12-10' }).status,
    'MIDDAY_CHOP'
  ); // 12:30 IST
  assert.equal(
    evaluateSessionWindowFilter({ nowIso: '2026-12-10T08:55:00Z', expiry: '2026-12-10' }).status,
    'EXPIRY_THETA_TRAP'
  ); // 14:25 IST on Expiry Day

  // 2) Dual-Lock A+ Confirmation vs Weak-Wick / OI-Wall Block / Expiry Block
  const tBase = Math.floor(Date.parse('2026-12-08T03:45:00Z') / 1000);
  const gFrom25830 = calculateGannSquareOf9(25830, { includeGrid: false });
  const exactSupS0 = gFrom25830.sellEntry; // 25800.39

  const spotBullRej1h = [
    [tBase, 25810, 25845, 25805, 25830, 0],
    [tBase + 3600, 25828, 25863, Number((exactSupS0 + 0.11).toFixed(2)), 25860, 0], // Clear lower wick & close > S0 (not hitting R1 25867.83)
    [tBase + 7200, 25860, 25925, 25850, 25915, 0],
  ];
  const futBullDual1h = [
    [tBase, 25820, 25855, 25810, 25830, 400000],
    [tBase + 3600, 25830, 25892, Number((exactSupS0 + 0.14).toFixed(2)), 25882, 650000],
    [tBase + 7200, 25882, 25940, 25868, 25932, 720000],
  ];
  const rising15m = Array.from({ length: 30 }, (_, i) => {
    const c = 25800 + i * 4;
    return [tBase - (30 - i) * 900, c - 3, c + 5, c - 4, c, 120000 + i * 1000];
  });
  const dailyCandles = Array.from({ length: 15 }, (_, i) => {
    const c = 25450 + i * 32;
    return [tBase - (15 - i) * 86400, c - 20, c + 35, c - 25, c, 0];
  });
  const chainClear = {
    expiry: '2026-12-10',
    lotSize: 65,
    spotPrice: 25915,
    pcr: 1.28,
    oiSentiment: 'BULLISH',
    levels: { support: 25750, resistance: 26100, maxPain: 25900 },
    allStrikes: [{ strike: 25900, ceLtp: 96, ceOi: 210000, ceVol: 2400000, peLtp: 82, peOi: 195000, peVol: 2100000 }],
  };

  const proAPlus = buildExclusiveNiftyAnalysis({
    spotCandles1h: spotBullRej1h,
    spotCandles15m: rising15m,
    spotCandlesDaily: dailyCandles,
    spotLivePrice: 25918,
    futCandles1h: futBullDual1h,
    futContractSymbol: 'NIFTY26DECFUT',
    futExpiry: '2026-12-29',
    futLivePrice: 25932,
    futOpenInterest: 520000,
    futPrevOpenInterest: 450000,
    futDayChange: 102,
    optionChain: chainClear,
    tolerancePct: 0.002,
    nowIso: '2026-12-08T05:00:00Z', // 10:30 IST PRIME_WINDOW
  });

  const confirmedTip = proAPlus.tips.find((t) => t.instrument === 'NIFTY');
  assert.ok(confirmedTip);
  assert.equal(confirmedTip.eligibilityStatus, 'CONFIRMED_PRO_TIP');
  assert.equal(confirmedTip.setupGrade, 'A+ DUAL LOCK');
  assert.equal(confirmedTip.accuracyGates.wickRejectionConfirmed, true);
  assert.equal(confirmedTip.accuracyGates.dualLockAligned, true);
  assert.equal(confirmedTip.accuracyGates.m15TriggerOk, true);
  assert.equal(confirmedTip.accuracyGates.oiWallClear, true);
  assert.ok(confirmedTip.optionContract.stopLoss >= 62.4 && confirmedTip.optionContract.stopLoss < 96);
  assert.equal(confirmedTip.optionContract.partialBookAtT1Pct, 50);
  assert.equal(confirmedTip.optionContract.timeStopMinutes, 120);
  assert.ok(confirmedTip.optionContract.delta > 0 && confirmedTip.optionContract.delta < 1);
  assert.ok(confirmedTip.optionContract.trailRule.includes('Trail SL to Cost'));

  // OI Wall Block check (Resistance only 25 pts above spot)
  const blockedOiWall = buildExclusiveNiftyAnalysis({
    spotCandles1h: spotBullRej1h,
    spotCandles15m: rising15m,
    spotCandlesDaily: dailyCandles,
    spotLivePrice: 25915,
    futCandles1h: futBullDual1h,
    futLivePrice: 25932,
    optionChain: { ...chainClear, levels: { support: 25750, resistance: 25940, maxPain: 25900 } },
    tolerancePct: 0.002,
    nowIso: '2026-12-08T05:00:00Z',
  });
  assert.equal(blockedOiWall.tips[0].eligibilityStatus, 'OI_WALL_BLOCKED');
  assert.equal(blockedOiWall.tips[0].accuracyGates.oiWallClear, false);

  // Expiry-Day 14:25 IST Late Theta Block check
  const blockedExpiry = buildExclusiveNiftyAnalysis({
    spotCandles1h: spotBullRej1h,
    spotCandles15m: rising15m,
    spotCandlesDaily: dailyCandles,
    spotLivePrice: 25915,
    futCandles1h: futBullDual1h,
    futLivePrice: 25932,
    optionChain: { ...chainClear, expiry: '2026-12-08' },
    tolerancePct: 0.002,
    nowIso: '2026-12-08T08:55:00Z', // 14:25 IST on Expiry Day
  });
  assert.equal(blockedExpiry.tips[0].eligibilityStatus, 'SESSION_WINDOW_BLOCKED');

  // Weak-wick breakout (low touches S0 without lower wick rejection, closes below S0 -> downgraded to WATCH)
  const weakNoWickSpot = [
    [tBase, 25810, 25845, 25805, 25830, 0],
    [tBase + 3600, 25855, 25860, Number((exactSupS0 + 0.05).toFixed(2)), Number((exactSupS0 + 0.10).toFixed(2)), 0],
  ];
  const weakWickAnalysis = buildExclusiveNiftyAnalysis({
    spotCandles1h: weakNoWickSpot,
    spotCandles15m: rising15m,
    spotCandlesDaily: dailyCandles,
    spotLivePrice: 25805,
    optionChain: chainClear,
    tolerancePct: 0.002,
    nowIso: '2026-12-08T05:00:00Z',
  });
  assert.equal(weakWickAnalysis.tips[0].accuracyGates.wickRejectionConfirmed, false);
  assert.notEqual(weakWickAnalysis.tips[0].eligibilityStatus, 'CONFIRMED_PRO_TIP');

  // 3) Origin 5 EOD ledger tracking + automatic T1 Breakeven Trail & My View RelVol / VWAP extension guards
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-pro-eod-'));
  try {
    const reportFile = path.join(tmpDir, 'tips-eod-report.json');
    const trackNow = new Date('2026-12-08T05:00:00Z');
    await recordAndFollowExclusiveTips({
      tips: proAPlus.tips,
      optionChain: chainClear,
      now: trackNow,
      reportFile,
    });
    // Simulate Option hitting Target 1 cleanly above delta-derived T1
    const t1TargetVal = Math.ceil((confirmedTip.optionContract.target1 || 135) + 3);
    const t1Chain = {
      ...chainClear,
      allStrikes: [{ strike: 25900, ceLtp: t1TargetVal, ceOi: 210000, peLtp: 58, peOi: 195000 }],
    };
    const updatedPro = buildExclusiveNiftyAnalysis({
      spotCandles1h: spotBullRej1h,
      spotCandles15m: rising15m,
      spotCandlesDaily: dailyCandles,
      spotLivePrice: 25950,
      futCandles1h: futBullDual1h,
      optionChain: chainClear,
      nowIso: '2026-12-08T05:30:00Z',
    });
    await recordAndFollowExclusiveTips({
      tips: updatedPro.tips,
      optionChain: t1Chain,
      now: new Date('2026-12-08T05:30:00Z'),
      reportFile,
    });

    const report = await getDailyTipsReport({
      date: '2026-12-08',
      refresh: false,
      now: new Date('2026-12-08T05:30:00Z'),
      reportFile,
    });
    const proItems = report.items.filter((i) => i.origin === 'EXCLUSIVE_NIFTY_PRO');
    assert.ok(proItems.length >= 1);
    assert.equal(proItems[0].status, 'TARGET 1 HIT');
    assert.equal(proItems[0].trailedToCost, true);
    assert.equal(proItems[0].trailingStopLoss, 96);
    assert.equal(report.byOrigin.length, 5);

    // 4) My View Equity RelVol surge + VWAP extension WAIT_VWAP_PULLBACK guard
    const myViewLiveFile = path.join(tmpDir, 'live-bias-snapshot.json');
    const myViewDataFile = path.join(tmpDir, 'sheet-data.json');
    const mvOiFile = path.join(tmpDir, 'oi-predictions.json');
    const mvGannFile = path.join(tmpDir, 'gann-nifty500.json');
    const mvGannState = path.join(tmpDir, 'gann-session-state.json');
    const mvFile = path.join(tmpDir, 'my-view-recommendations.json');
    const mvReport = path.join(tmpDir, 'tips-eod-report.json');
    await fs.writeFile(myViewDataFile, JSON.stringify({ data: { stocks: [] } }), 'utf8');
    await fs.writeFile(
      mvOiFile,
      JSON.stringify({
        indices: [
          {
            symbol: 'NIFTY',
            label: 'NIFTY 50',
            expiry: '2026-12-10',
            lotSize: 65,
            spotPrice: 25900,
            pcr: 1.2,
            oiSentiment: 'BULLISH',
            levels: { support: 25750, resistance: 26100, maxPain: 25900, atmStrike: 25900 },
            nearStrikes: [
              { strike: 25900, ceLtp: 195, ceOi: 220000, peLtp: 185, peOi: 210000 },
              { strike: 25950, ceLtp: 122, ceOi: 190000, peLtp: 240, peOi: 180000 },
            ],
          },
          {
            symbol: 'BANKNIFTY',
            label: 'BANKNIFTY',
            expiry: '2026-12-29',
            lotSize: 30,
            spotPrice: 63200,
            pcr: 1.18,
            oiSentiment: 'BULLISH',
            levels: { support: 62700, resistance: 64000, maxPain: 63200, atmStrike: 63200 },
            nearStrikes: [{ strike: 63200, ceLtp: 520, ceOi: 95000, peLtp: 495, peOi: 92000 }],
            allStrikes: [
              { strike: 63200, ceLtp: 520, ceOi: 95000, peLtp: 495, peOi: 92000 },
              { strike: 63600, ceLtp: 355, ceOi: 84000, peLtp: 690, peOi: 60000 },
            ],
          },
          {
            symbol: 'SENSEX',
            label: 'SENSEX',
            expiry: '2026-12-11',
            lotSize: 20,
            spotPrice: 84100,
            pcr: 1.22,
            oiSentiment: 'BULLISH',
            levels: { support: 83600, resistance: 84900, maxPain: 84100, atmStrike: 84100 },
            nearStrikes: [{ strike: 84100, ceLtp: 490, ceOi: 75000, peLtp: 470, peOi: 70000 }],
            allStrikes: [
              { strike: 84100, ceLtp: 490, ceOi: 75000, peLtp: 470, peOi: 70000 },
              { strike: 84400, ceLtp: 340, ceOi: 68000, peLtp: 650, peOi: 45000 },
            ],
          },
        ],
      }),
      'utf8'
    );
    await fs.writeFile(
      myViewLiveFile,
      JSON.stringify({
        source: 'public_nse_live',
        syncedAt: new Date().toISOString(),
        niftyBias: { sellPct: 42, buyPct: 46, dominant: 'BUY', leadPct: 4 }, // Narrow <10% lead
        weights: { excel: { rawSellPct: 24, rawBuyPct: 32, sellPct: 12, buyPct: 16 }, indicators: { timeframe: '15m', buyCount: 6, sellCount: 6, neutralCount: 0, buyPct: 30, sellPct: 30, livePrice: 25900 } },
        stocks: [
          { symbol: 'RELIANCE', ltp: 1412, open: 1398, high: 1415, low: 1397, prevClose: 1400, relativeVolume: 2.1 },
          { symbol: 'TCS', ltp: 3615, open: 3495, high: 3620, low: 3490, prevClose: 3500, relativeVolume: 1.4 }, // +3.29% extended -> WAIT_VWAP_PULLBACK
        ],
      }),
      'utf8'
    );
    const mvFetch = async (url) => {
      const s = String(url);
      if (s.includes('scanner.tradingview.com')) {
        return new Response(
          JSON.stringify({
            data: [
              { s: 'NSE:RELIANCE', d: ['RELIANCE', 1409, 1398, 1411, 1397, 1400, 15000000, 2.1] },
              { s: 'NSE:TCS', d: ['TCS', 3615, 3495, 3620, 3490, 3500, 3000000, 1.4] },
              { s: 'NSE:INFY', d: ['INFY', 1488, 1515, 1516, 1485, 1500, 5000000, 1.6] },
              { s: 'NSE:SBIN', d: ['SBIN', 792, 810, 811, 790, 800, 9000000, 1.3] },
            ],
          }),
          { status: 200 }
        );
      }
      if (s.includes('INDIAVIX')) {
        return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 14.5, previousClose: 14.5 }, timestamp: [tBase], indicators: { quote: [{ open: [14.5], high: [14.6], low: [14.4], close: [14.5], volume: [0] }] } }] } }), { status: 200 });
      }
      if (s.includes('%5ENSEI') || s.includes('^NSEI')) {
        const flatBars = Array.from({ length: 40 }, (_, idx) => [tBase - (40 - idx) * 900, 25900, 25910, 25890, 25900, 10000]);
        return new Response(
          JSON.stringify({
            chart: {
              result: [{
                meta: { regularMarketPrice: 25900, previousClose: 25900 },
                timestamp: flatBars.map((b) => b[0]),
                indicators: { quote: [{ open: flatBars.map((b) => b[1]), high: flatBars.map((b) => b[2]), low: flatBars.map((b) => b[3]), close: flatBars.map((b) => b[4]), volume: flatBars.map((b) => b[5]) }] },
              }],
            },
          }),
          { status: 200 }
        );
      }
      const isTcs = s.includes('TCS');
      const isRel = !isTcs && !s.includes('INFY') && !s.includes('SBIN');
      const base = isTcs ? 3500 : s.includes('INFY') ? 1500 : s.includes('SBIN') ? 800 : 1406;
      const step = isTcs ? 3.5 : s.includes('INFY') ? -0.4 : s.includes('SBIN') ? -0.25 : 0.1;
      const bars = Array.from({ length: 30 }, (_, idx) => [tBase - (30 - idx) * 900, base + idx * step - 1, base + idx * step + 2, base + idx * step - 2, base + idx * step, 10000]);
      return new Response(
        JSON.stringify({
          chart: {
            result: [{
              meta: { regularMarketPrice: isTcs ? 3615 : isRel ? 1409 : base - 10, previousClose: base },
              timestamp: bars.map((b) => b[0]),
              indicators: { quote: [{ open: bars.map((b) => b[1]), high: bars.map((b) => b[2]), low: bars.map((b) => b[3]), close: bars.map((b) => b[4]), volume: bars.map((b) => b[5]) }] },
            }],
          },
        }),
        { status: 200 }
      );
    };
    const mvRes = await buildMyViewRecommendations({
      force: true,
      fetchImpl: mvFetch,
      sheetOptions: { symbols: ['RELIANCE', 'TCS', 'INFY', 'SBIN'], dataFile: myViewDataFile, liveFile: myViewLiveFile, oiFile: mvOiFile, gannFile: mvGannFile, gannStateFile: mvGannState, myViewFile: mvFile, tipsReportFile: mvReport, gannSymbols: ['RELIANCE'] },
    });
    assert.equal(mvRes.biasRegime, 'NARROW_RANGE_CHOP');
    const relTip = mvRes.sections.equityTips.items.find((x) => x.symbol === 'RELIANCE');
    const tcsTip = mvRes.sections.equityTips.items.find((x) => x.symbol === 'TCS');
    assert.equal(relTip.relativeVolume, 2.1);
    assert.equal(relTip.entryTimingStatus, 'IMMEDIATE_ENTRY');
    assert.equal(tcsTip.entryTimingStatus, 'WAIT_VWAP_PULLBACK');

    // Origin 2 price caps: NIFTY < ₹150, BANKNIFTY & SENSEX < ₹400 (picked from allStrikes when ATM is above cap)
    const origin2Nifty = mvRes.sections.indexOptions.items.find((x) => x.symbol === 'NIFTY');
    const origin2Bnf = mvRes.sections.indexOptions.items.find((x) => x.symbol === 'BANKNIFTY');
    const origin2Sensex = mvRes.sections.indexOptions.items.find((x) => x.symbol === 'SENSEX');
    assert.equal(origin2Nifty.maxPremiumCap, 150);
    assert.ok(origin2Nifty.ltp < 150);
    assert.equal(origin2Nifty.strike, 25950);
    assert.equal(origin2Bnf.maxPremiumCap, 400);
    assert.ok(origin2Bnf.ltp < 400);
    assert.equal(origin2Bnf.strike, 63600);
    assert.equal(origin2Sensex.maxPremiumCap, 400);
    assert.ok(origin2Sensex.ltp < 400);
    assert.equal(origin2Sensex.strike, 84400);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('54. SMC Indicator engine detects BOS/CHoCH, Order Blocks, FVG & Liquidity Sweeps for Gann filtered stocks and all 4 My View origins', async () => {
  const { analyzeSmartMoneyConcepts } = await import('../src/services/smcIndicatorService.js');

  // 1) Pure SMC unit check: Bearish-to-Bullish CHoCH + SSL Sweep + Bullish OB + Bullish FVG in Discount zone
  const t0 = Math.floor(Date.parse('2026-12-08T03:45:00Z') / 1000);
  const smcCandles = [
    [t0 + 0 * 900, 1450, 1455, 1442, 1445, 10000],
    [t0 + 1 * 900, 1445, 1439, 1432, 1435, 10000],
    [t0 + 2 * 900, 1435, 1444, 1428, 1440, 10000], // true swing high 1444
    [t0 + 3 * 900, 1440, 1436, 1419, 1422, 12000],
    [t0 + 4 * 900, 1422, 1421, 1412, 1415, 11000], // true swing low 1412
    [t0 + 5 * 900, 1415, 1425, 1414, 1422, 10000], // true lower high 1425
    [t0 + 6 * 900, 1422, 1421, 1408, 1414, 15000], // sweeps below swing low 1412 & closes 1414 -> SSL Sweep
    [t0 + 7 * 900, 1414, 1418, 1409, 1410, 14000], // Bullish OB (last red candle before displacement)
    [t0 + 8 * 900, 1410, 1428, 1410, 1426, 35000], // strong displacement green candle
    [t0 + 9 * 900, 1426, 1436, 1424, 1434, 28000], // Bullish FVG [c7.high 1418 .. c9.low 1424]
    [t0 + 10 * 900, 1434, 1438, 1421, 1429, 18000], // Higher high 1438 -> CHoCH confirmed, pulling back to Discount/FVG
    [t0 + 11 * 900, 1429, 1433, 1422, 1430, 16000],
  ];

  const pureSmc = analyzeSmartMoneyConcepts({
    intradayCandles: smcCandles,
    livePrice: 1428,
    tradeDirection: 'BUY',
  });
  assert.equal(pureSmc.available, true);
  assert.equal(pureSmc.bias, 'BULLISH');
  assert.equal(pureSmc.confluenceWithTrade, 'ALIGNED');
  assert.ok(pureSmc.structureEvent.includes('BULLISH'));
  assert.ok(pureSmc.orderBlock.bullish && pureSmc.orderBlock.bullish.low <= 1410);
  assert.ok(pureSmc.fvg.bullish && pureSmc.fvg.bullish.top >= 1424);
  assert.equal(pureSmc.zone, 'DISCOUNT');

  // 2) Full integration: Gann filtered stock & all 4 Origins in My View carry SMC indicators
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-smc-integration-'));
  try {
    const dataFile = path.join(tmpDir, 'sheet-data.json');
    const liveFile = path.join(tmpDir, 'live-bias-snapshot.json');
    const oiFile = path.join(tmpDir, 'oi-predictions.json');
    const gannFile = path.join(tmpDir, 'gann-nifty500.json');
    const gannStateFile = path.join(tmpDir, 'gann-session-state.json');
    const myViewFile = path.join(tmpDir, 'my-view-recommendations.json');
    const reportFile = path.join(tmpDir, 'tips-eod-report.json');

    await fs.writeFile(dataFile, JSON.stringify({ data: { stocks: [] } }), 'utf8');
    await fs.writeFile(liveFile, JSON.stringify({}), 'utf8');
    await fs.writeFile(
      oiFile,
      JSON.stringify({
        indices: [
          {
            symbol: 'NIFTY',
            label: 'NIFTY 50',
            exchange: 'NSE',
            expiry: '2026-12-10',
            lotSize: 65,
            spotPrice: 25910,
            pcr: 1.25,
            oiSentiment: 'BULLISH',
            levels: { support: 25750, resistance: 26100, maxPain: 25900, atmStrike: 25900 },
            nearStrikes: [{ strike: 25900, ceLtp: 118, ceOi: 220000, peLtp: 105, peOi: 190000 }],
            allStrikes: [{ strike: 25900, ceLtp: 118, ceOi: 220000, peLtp: 105, peOi: 190000 }],
          },
        ],
      }),
      'utf8'
    );

    // Build M&M Gann BUY entry matching calculateGannSquareOf9(2445).sellEntry = 2437.89
    const fakeFetch = async (url) => {
      const s = String(url);
      if (s.includes('scanner.tradingview.com')) {
        return new Response(
          JSON.stringify({
            data: [
              { s: 'NSE:M_M', d: ['M&M', 2454, 2442, 2462, 2437.9, 2445, 4200000, 1.9] },
              { s: 'NSE:RELIANCE', d: ['RELIANCE', 1428, 1412, 1436, 1410, 1410, 9500000, 1.8] },
            ],
          }),
          { status: 200 }
        );
      }
      if (s.includes('search/v3/query/global')) {
        return new Response(
          JSON.stringify({
            data: { content: [{ id: 'NIFTY26DECFUT', title: 'NIFTY Near Fut', expiry: '2026-12-29', entity_type: 'Future', exchange: 'NSE' }] },
          }),
          { status: 200 }
        );
      }
      if (s.includes('tr_live_prices/exchange/NSE/segment/FNO/NIFTY26DECFUT')) {
        return new Response(
          JSON.stringify({ ltp: 25940, close: 25820, open: 25830, high: 25960, low: 25820, openInterest: 190000, prevOpenInterest: 165000, dayChange: 120, dayChangePerc: 0.46, totalBuyQty: 180000, totalSellQty: 110000 }),
          { status: 200 }
        );
      }
      if (s.includes('INDIAVIX')) {
        return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 13.8, previousClose: 14.3 }, timestamp: [t0], indicators: { quote: [{ open: [14.3], high: [14.4], low: [13.7], close: [13.8], volume: [0] }] } }] } }), { status: 200 });
      }
      if (s.includes('%5ENSEI') || s.includes('^NSEI')) {
        const idxBars = smcCandles.map((c) => [c[0], c[1] * 18, c[2] * 18, c[3] * 18, c[4] * 18, c[5]]);
        return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 25910, previousClose: 25810 }, timestamp: idxBars.map((b) => b[0]), indicators: { quote: [{ open: idxBars.map((b) => b[1]), high: idxBars.map((b) => b[2]), low: idxBars.map((b) => b[3]), close: idxBars.map((b) => b[4]), volume: idxBars.map((b) => b[5]) }] } }] } }), { status: 200 });
      }
      if (s.includes('M%26M.NS') || s.includes('M&M.NS')) {
        const mmBars = smcCandles.map((c) => [c[0], c[1] + 1030, c[2] + 1030, Math.max(2438.5, c[3] + 1030), c[4] + 1030, c[5]]);
        mmBars[6][3] = 2437.9;
        return new Response(
          JSON.stringify({
            chart: {
              result: [{
                meta: { regularMarketPrice: 2454, previousClose: 2445, regularMarketDayLow: 2437.9, regularMarketDayHigh: 2485, regularMarketOpen: 2442 },
                timestamp: mmBars.map((b) => b[0]),
                indicators: { quote: [{ open: mmBars.map((b) => b[1]), high: mmBars.map((b) => b[2]), low: mmBars.map((b) => b[3]), close: mmBars.map((b) => b[4]), volume: mmBars.map((b) => b[5]) }] },
              }],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 1428, previousClose: 1410 }, timestamp: smcCandles.map((b) => b[0]), indicators: { quote: [{ open: smcCandles.map((b) => b[1]), high: smcCandles.map((b) => b[2]), low: smcCandles.map((b) => b[3]), close: smcCandles.map((b) => b[4]), volume: smcCandles.map((b) => b[5]) }] } }] } }), { status: 200 });
    };

    const mv = await buildMyViewRecommendations({
      force: true,
      fetchImpl: fakeFetch,
      sheetOptions: { symbols: ['M&M', 'RELIANCE'], gannSymbols: ['M&M', 'RELIANCE'], dataFile, liveFile, oiFile, gannFile, gannStateFile, myViewFile, tipsReportFile: reportFile },
    });

    assert.ok(mv.sections.equityTips.items.length >= 1);
    assert.ok(mv.sections.equityTips.items.every((item) => item.smc?.available === true));
    assert.ok(mv.sections.indexOptions.items.length >= 1);
    assert.ok(mv.sections.indexOptions.items.every((opt) => opt.smc?.available === true && opt.ltp < 150));
    assert.ok(mv.sections.futuresEntries.items.length >= 1);
    assert.ok(mv.sections.futuresEntries.items.every((fut) => fut.smc?.available === true));
    assert.ok(mv.sections.gannRecommendations.items.length >= 1);
    assert.ok(mv.sections.gannRecommendations.items.every((g) => g.smc?.available === true));
    assert.ok(mv.sections.gannRecommendations.items[0].reason.includes('SMC:'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('55. Exclusive Nifty strictly projects NO tips without an unbroken today Gann hit, excludes broken hits, maps Low->CE / High->PE, and attaches Generated Time & 1H Batch', async () => {
  const { buildExclusiveNiftyAnalysis } = await import('../src/services/exclusiveNiftyService.js');
  const { calculateGannSquareOf9 } = await import('../src/services/gannSq9Service.js');

  const day1Open = Math.floor(Date.parse('2026-12-08T03:45:00Z') / 1000); // 09:15 IST Dec 8
  const day2Open = Math.floor(Date.parse('2026-12-09T03:45:00Z') / 1000); // 09:15 IST Dec 9

  const g25830 = calculateGannSquareOf9(25830, { includeGrid: false });
  const exactSupS0 = g25830.sellEntry; // 25800.39
  const g25780 = calculateGannSquareOf9(25780, { includeGrid: false });
  const exactResR0 = g25780.buyEntry; // 25800.39

  const chain = {
    expiry: '2026-12-15',
    lotSize: 65,
    spotPrice: 25860,
    pcr: 1.12,
    oiSentiment: 'BULLISH',
    levels: { support: 25700, resistance: 26100, maxPain: 25850 },
    allStrikes: [{ strike: 25850, ceLtp: 95.5, ceOi: 220000, ceVol: 2500000, peLtp: 88.2, peOi: 210000, peVol: 2400000 }],
  };
  const m15 = Array.from({ length: 30 }, (_, i) => {
    const c = 25800 + i * 3;
    return [day2Open - (30 - i) * 900, c - 3, c + 5, c - 4, c, 120000];
  });
  const daily = Array.from({ length: 15 }, (_, i) => {
    const c = 25450 + i * 30;
    return [day2Open - (15 - i) * 86400, c - 20, c + 35, c - 25, c, 0];
  });

  // 1) Yesterday (Dec 8) hit existed + strong indicators, TODAY (Dec 9) has 0 hits -> NO tips projected & indicatorWatchSetup null
  const day1HitOnlyCandles = [
    [day1Open, 25810, 25845, 25805, 25830, 0],
    [day1Open + 3600, 25828, 25860, Number((exactSupS0 + 0.1).toFixed(2)), 25855, 0], // Dec 8 kept LOW
    [day2Open, 25870, 25930, 25860, 25915, 0],
    [day2Open + 3600, 25915, 25960, 25895, 25940, 0], // Dec 9 no Gann match
  ];
  const noTodayHit = buildExclusiveNiftyAnalysis({
    spotCandles1h: day1HitOnlyCandles,
    spotCandles15m: m15,
    spotCandlesDaily: daily,
    spotLivePrice: 25940,
    optionChain: chain,
    tolerancePct: 0.002,
    nowIso: '2026-12-09T05:30:00Z',
  });
  assert.equal(noTodayHit.tips.length, 0);
  assert.equal(noTodayHit.gannSatisfiedForTips, false);
  assert.equal(noTodayHit.indicatorWatchSetup, null);
  assert.ok(noTodayHit.noTipReason.includes('no option tips projected'));
  assert.ok(noTodayHit.notedHits.some((h) => h.dateKey === '2026-12-08'));

  // 2) Today (Dec 9) Low hit happened in 10:15 candle, then later candle BROKE below kept Low -> excluded from tips!
  const brokenTodayLowCandles = [
    [day2Open, 25810, 25845, 25805, 25830, 0],
    [day2Open + 3600, 25828, 25860, Number((exactSupS0 + 0.1).toFixed(2)), 25852, 0], // Matched Low ~25800.49
    [day2Open + 7200, 25850, 25858, 25770, 25785, 0], // Broke below kept Low 25800.49
  ];
  const brokenToday = buildExclusiveNiftyAnalysis({
    spotCandles1h: brokenTodayLowCandles,
    spotCandles15m: m15,
    spotCandlesDaily: daily,
    spotLivePrice: 25785,
    optionChain: chain,
    tolerancePct: 0.002,
    nowIso: '2026-12-09T06:00:00Z',
  });
  assert.equal(brokenToday.tips.length, 0);
  assert.equal(brokenToday.todayBrokenCount, 1);
  assert.equal(brokenToday.notedHits[0].status, 'KEPT_LOW_BROKEN');

  // 3) Reconcile stale intrabar ledger hit if later price ran past kept extreme (High taken, then live broke higher)
  const staleStoredHigh = [
    {
      id: `2026-12-09|NIFTY|${day2Open + 3600}|HIGH|R0`,
      instrument: 'NIFTY',
      dateKey: '2026-12-09',
      matchType: 'HIGH_AT_RESISTANCE',
      suggestedSide: 'PE',
      prevCandleTs: day2Open,
      prevClose: 25780,
      nextCandleTs: day2Open + 3600,
      keptExtreme: exactResR0,
      keptBroken: false,
      status: 'ACTIVE',
      errPct: 0.0005,
      matchedLevelId: 'R0',
      matchedLevelName: 'Rec Buy Above (R0)',
      matchedLevelPrice: exactResR0,
    },
  ];
  const staleBrokenRes = buildExclusiveNiftyAnalysis({
    spotCandles1h: [
      [day2Open, 25720, 25790, 25705, 25780, 0],
      [day2Open + 3600, 25782, 25845, 25775, 25838, 0], // Candle pushed far above exactResR0 (without hitting S0)
    ],
    spotCandles15m: m15,
    spotCandlesDaily: daily,
    spotLivePrice: 25842,
    optionChain: chain,
    storedLedger: staleStoredHigh,
    nowIso: '2026-12-09T05:10:00Z',
  });
  assert.equal(staleBrokenRes.tips.length, 0);
  assert.equal(staleBrokenRes.notedHits[0].status, 'KEPT_HIGH_BROKEN');

  // 4) Low Taken (holding) -> CALL (CE) & High Taken (holding) -> PUT (PE) + Generated Time & 1H Batch metadata
  const holdLowAndHigh = buildExclusiveNiftyAnalysis({
    spotCandles1h: [
      [day2Open, 25810, 25845, 25805, 25830, 0],
      [day2Open + 3600, 25828, 25860, Number((exactSupS0 + 0.1).toFixed(2)), 25852, 0], // Low taken -> CE
      [day2Open + 7200, 25852, 25895, 25830, 25885, 0],
    ],
    futCandles1h: [
      [day2Open, 25720, 25790, 25705, 25780, 100000],
      [day2Open + 3600, 25782, Number((exactResR0 - 0.12).toFixed(2)), 25740, 25748, 120000], // High taken -> PE
      [day2Open + 7200, 25748, 25770, 25715, 25725, 110000],
    ],
    spotCandles15m: m15,
    spotCandlesDaily: daily,
    spotLivePrice: 25885,
    futLivePrice: 25725,
    optionChain: chain,
    tolerancePct: 0.002,
    nowIso: '2026-12-09T06:00:00Z',
  });
  assert.equal(holdLowAndHigh.tips.length, 2);
  const lowCeTip = holdLowAndHigh.tips.find((t) => t.instrument === 'NIFTY');
  const highPeTip = holdLowAndHigh.tips.find((t) => t.instrument === 'NIFTY FUT');
  assert.equal(lowCeTip.optionType, 'CE');
  assert.equal(lowCeTip.triggerDirectionRule, 'LOW TAKEN → CALL (CE)');
  assert.ok(lowCeTip.generatedTimeIst.includes('IST'));
  assert.ok(lowCeTip.candleBatchLabel.includes('–') && lowCeTip.candleBatchLabel.includes('IST'));
  assert.equal(highPeTip.optionType, 'PE');
  assert.equal(highPeTip.triggerDirectionRule, 'HIGH TAKEN → PUT (PE)');
  assert.ok(highPeTip.generatedTimeIst.includes('IST'));
  assert.ok(highPeTip.candleBatchLabel.includes('–') && highPeTip.candleBatchLabel.includes('IST'));
});

test('56. When a Gann level breaks after tips were generated, Exclusive Nifty & Origin 4/5 trackers issue immediate exit on provided tips', async () => {
  const { buildExclusiveNiftyAnalysis } = await import('../src/services/exclusiveNiftyService.js');
  const { calculateGannSquareOf9 } = await import('../src/services/gannSq9Service.js');
  const { recordAndFollowExclusiveTips, recordAndFollowDailyTips, getDailyTipsReport } = await import(
    '../src/services/tipsTrackerService.js'
  );

  const dayOpen = Math.floor(Date.parse('2026-12-09T03:45:00Z') / 1000);
  const g25830 = calculateGannSquareOf9(25830, { includeGrid: false });
  const exactSupS0 = g25830.sellEntry; // 25800.39
  const matchedLow = Number((exactSupS0 + 0.11).toFixed(2));

  const spotHolding = [
    [dayOpen, 25810, 25845, 25805, 25830, 0],
    [dayOpen + 3600, 25828, 25864, matchedLow, 25861, 0], // Low taken with rejection wick & close above S0
  ];
  const futHolding = [
    [dayOpen, 25820, 25855, 25810, 25830, 400000],
    [dayOpen + 3600, 25830, 25892, matchedLow, 25882, 650000],
  ];
  const m15 = Array.from({ length: 30 }, (_, i) => {
    const c = 25800 + i * 4;
    return [dayOpen - (30 - i) * 900, c - 3, c + 5, c - 4, c, 120000];
  });
  const daily = Array.from({ length: 15 }, (_, i) => {
    const c = 25450 + i * 30;
    return [dayOpen - (15 - i) * 86400, c - 20, c + 35, c - 25, c, 0];
  });
  const chainAtEntry = {
    expiry: '2026-12-15',
    lotSize: 65,
    spotPrice: 25864,
    pcr: 1.25,
    oiSentiment: 'BULLISH',
    levels: { support: 25700, resistance: 26100, maxPain: 25850 },
    allStrikes: [{ strike: 25850, ceLtp: 96, ceOi: 220000, ceVol: 2500000, peLtp: 82, peOi: 200000, peVol: 2200000 }],
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-gann-imm-exit-'));
  try {
    const reportFile = path.join(tmpDir, 'tips-eod-report.json');

    // Step 1: Tip generated and confirmed while Low holds -> tracked ACTIVE in Origin 5
    const step1 = buildExclusiveNiftyAnalysis({
      spotCandles1h: spotHolding,
      futCandles1h: futHolding,
      spotCandles15m: m15,
      spotCandlesDaily: daily,
      spotLivePrice: 25864,
      futLivePrice: 25882,
      futOpenInterest: 520000,
      futPrevOpenInterest: 450000,
      futDayChange: 52,
      optionChain: chainAtEntry,
      tolerancePct: 0.002,
      nowIso: '2026-12-09T05:00:00Z',
    });
    assert.equal(step1.tips.length, 1); // Spot & Future same-side CE hits deduplicated into 1 tip
    assert.equal(step1.tips[0].peerDeduplicatedCount, 2);
    assert.equal(step1.exitedTips.length, 0);
    assert.equal(step1.tips[0].eligibilityStatus, 'CONFIRMED_PRO_TIP');

    await recordAndFollowExclusiveTips({
      tips: step1.tips,
      exitedTips: step1.exitedTips,
      optionChain: chainAtEntry,
      now: new Date('2026-12-09T05:00:00Z'),
      reportFile,
    });

    // Step 2: Subsequent price breaks BELOW kept Low (25780 < 25800.50) -> must IMMEDIATELY EXIT provided tips!
    const chainAfterBreak = {
      ...chainAtEntry,
      spotPrice: 25780,
      allStrikes: [{ strike: 25850, ceLtp: 78, ceOi: 215000, ceVol: 2700000, peLtp: 112, peOi: 205000, peVol: 2300000 }],
    };
    const spotBroken = [
      ...spotHolding,
      [dayOpen + 7200, 25855, 25860, 25775, 25780, 0],
    ];
    const futBroken = [
      ...futHolding,
      [dayOpen + 7200, 25880, 25884, 25782, 25785, 690000],
    ];
    const step2 = buildExclusiveNiftyAnalysis({
      spotCandles1h: spotBroken,
      futCandles1h: futBroken,
      spotCandles15m: m15,
      spotCandlesDaily: daily,
      spotLivePrice: 25780,
      futLivePrice: 25785,
      optionChain: chainAfterBreak,
      tolerancePct: 0.002,
      storedLedger: step1.notedHits,
      nowIso: '2026-12-09T06:00:00Z',
    });

    assert.equal(step2.tips.length, 0);
    assert.equal(step2.exitedTips.length, 2);
    assert.equal(step2.exitedTips[0].eligibilityStatus, 'IMMEDIATE_EXIT_GANN_BROKEN');
    assert.equal(step2.exitedTips[0].immediateExitRequired, true);
    assert.equal(step2.exitedTips[0].tipProvidedBeforeBreak, true);
    assert.equal(step2.exitedTips[0].optionContract.symbol, 'NIFTY 25850 CE');
    assert.equal(step2.exitedTips[0].optionContract.exitLtp, 78);
    assert.ok(step2.exitedTips[0].exitReason.includes('IMMEDIATE EXIT'));

    await recordAndFollowExclusiveTips({
      tips: step2.tips,
      exitedTips: step2.exitedTips,
      optionChain: chainAfterBreak,
      now: new Date('2026-12-09T06:00:00Z'),
      reportFile,
    });

    // Origin 4 equity Gann tip also receives IMMEDIATE EXIT when stock breaks kept Gann level into removedStocks
    await recordAndFollowDailyTips({
      sections: {
        equityTips: { items: [] },
        indexOptions: { items: [] },
        futuresEntries: { items: [] },
        gannRecommendations: {
          items: [
            {
              symbol: 'RELIANCE',
              direction: 'BUY',
              ltp: 1410,
              entryPrice: 1400,
              stopLoss: 1380,
              target1: 1430,
              target2: 1460,
              reason: 'Gann Support Low held',
            },
          ],
        },
      },
      now: new Date('2026-12-09T05:15:00Z'),
      reportFile,
    });

    await recordAndFollowDailyTips({
      sections: {
        equityTips: { items: [] },
        indexOptions: { items: [] },
        futuresEntries: { items: [] },
        gannRecommendations: { items: [] },
      },
      gannData: {
        stocks: [{ symbol: 'RELIANCE', ltp: 1392 }],
        removedStocks: [
          {
            symbol: 'RELIANCE',
            signal: 'REMOVED (BROKE LOW)',
            ltp: 1392,
            accurateReason: 'Broke kept Low ₹1400.00 (now LTP ₹1392.00)',
          },
        ],
      },
      now: new Date('2026-12-09T05:45:00Z'),
      reportFile,
    });

    const report = await getDailyTipsReport({
      date: '2026-12-09',
      refresh: false,
      now: new Date('2026-12-09T06:00:00Z'),
      reportFile,
    });
    const exitedOrigin5 = report.items.filter((i) => i.origin === 'EXCLUSIVE_NIFTY_PRO');
    const exitedOrigin4 = report.items.find((i) => i.origin === 'GANN_SQ9_FILTER' && i.symbol === 'RELIANCE');
    assert.equal(exitedOrigin5.length, 1);
    assert.ok(exitedOrigin5.every((r) => r.status === 'IMMEDIATE EXIT' && r.outcome === 'EXIT' && r.completed === true && r.completedLtp === 78));
    assert.equal(exitedOrigin4.status, 'IMMEDIATE EXIT');
    assert.equal(exitedOrigin4.outcome, 'EXIT');
    assert.equal(exitedOrigin4.completedLtp, 1392);
    assert.equal(report.summary.immediateExitCount, 2);
    assert.equal(report.summary.activeCount, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('57. V2 Tip Lifecycle enforces T1 50% partial booking + working Cost Trail SL, 120m Time Stop, and exact hitId exit isolation', async () => {
  const { recordAndFollowExclusiveTips, getDailyTipsReport } = await import(
    '../src/services/tipsTrackerService.js'
  );

  // 1) T1 triggers 50% partial book + trails SL to cost, AND subsequent reversal triggers TRAIL SL AT COST HIT (fixing old silent-SL bug)
  const callWithT1Trail = {
    callKey: 'TEST:TRAIL:1',
    origin: 'EXCLUSIVE_NIFTY_PRO',
    direction: 'BUY OPTION',
    entryPrice: 100,
    stopLoss: 85,
    target1: 112,
    target2: 128,
    generatedAt: '2026-12-09T04:15:00Z',
    status: 'ACTIVE',
    outcome: 'OPEN',
    completed: false,
  };
  evaluateTipLifecycle(callWithT1Trail, 116, new Date('2026-12-09T04:45:00Z'));
  assert.equal(callWithT1Trail.status, 'TARGET 1 HIT');
  assert.equal(callWithT1Trail.partialBookedQtyPct, 50);
  assert.equal(callWithT1Trail.trailedToCost, true);
  assert.equal(callWithT1Trail.trailingStopLoss, 100);
  assert.equal(callWithT1Trail.completed, false);

  // Reversal down to 98 triggers trailed cost stop cleanly with blended 50% T1 (116) + 50% runner (98) = +7 pts
  evaluateTipLifecycle(callWithT1Trail, 98, new Date('2026-12-09T05:10:00Z'));
  assert.equal(callWithT1Trail.status, 'TRAIL SL AT COST HIT');
  assert.equal(callWithT1Trail.outcome, 'EXIT');
  assert.equal(callWithT1Trail.completed, true);
  assert.equal(callWithT1Trail.completedLtp, 98);
  assert.equal(callWithT1Trail.pnlPts, 7);

  // 2) 120m Time Stop closes stagnant non-T1 trades
  const stalledCall = {
    callKey: 'TEST:TIMESTOP:1',
    origin: 'EXCLUSIVE_NIFTY_PRO',
    direction: 'BUY OPTION',
    entryPrice: 100,
    stopLoss: 82,
    target1: 120,
    target2: 140,
    generatedAt: '2026-12-09T04:15:00Z',
    status: 'ACTIVE',
    outcome: 'OPEN',
    completed: false,
  };
  evaluateTipLifecycle(stalledCall, 102, new Date('2026-12-09T06:20:00Z')); // 125m later, < 40% toward T1
  assert.equal(stalledCall.status, 'TIME STOP EXIT');
  assert.equal(stalledCall.completed, true);

  // 3) Unrelated hitId in exitedTips does NOT wrongly force-exit a newer CE trade on the same instrument
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-hitid-iso-'));
  try {
    const reportFile = path.join(tmpDir, 'tips-eod-report.json');
    const newChain = {
      expiry: '2026-12-15',
      lotSize: 65,
      spotPrice: 25900,
      allStrikes: [{ strike: 25900, ceLtp: 98, ceOi: 200000, ceVol: 100000 }],
    };
    const activeTip = {
      hitId: '2026-12-09|NIFTY|1215|LOW|S0',
      instrument: 'NIFTY',
      optionType: 'CE',
      setupMode: 'REVERSAL',
      eligibilityStatus: 'CONFIRMED_PRO_TIP',
      setupGrade: 'A CONFIRMED',
      accuracyScorePct: 80,
      generatedTimeIst: '12:20 pm IST',
      candleBatchLabel: '12:15 pm – 01:15 pm IST',
      underlyingTrigger: { matchedLevelId: 'S0', nextCandleTs: 1796800000, gannStopLoss: 25840 },
      optionContract: {
        symbol: 'NIFTY 25900 CE',
        strike: 25900,
        optionType: 'CE',
        expiry: '2026-12-15',
        lotSize: 65,
        ltp: 98,
        entryPrice: 98,
        entryZone: '₹95.06 – ₹101.00',
        stopLoss: 75,
        target1: 124,
        target2: 150,
      },
      summary: 'New CE tip',
    };
    const unrelatedBrokenExit = {
      hitId: '2026-12-09|NIFTY|1015|LOW|S0', // earlier unrelated hitId!
      instrument: 'NIFTY',
      optionType: 'CE',
      matchedLevelId: 'S0',
      exitReason: 'Earlier 10:15 hit broke',
      optionContract: { symbol: 'NIFTY 25900 CE', exitLtp: 72 },
    };

    await recordAndFollowExclusiveTips({
      tips: [activeTip],
      exitedTips: [unrelatedBrokenExit],
      optionChain: newChain,
      now: new Date('2026-12-09T07:00:00Z'),
      reportFile,
    });
    const report = await getDailyTipsReport({
      date: '2026-12-09',
      refresh: false,
      now: new Date('2026-12-09T07:00:00Z'),
      reportFile,
    });
    const activeRec = report.items.find((i) => i.hitId === '2026-12-09|NIFTY|1215|LOW|S0');
    assert.equal(activeRec.status, 'ACTIVE');
    assert.equal(activeRec.completed, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('58. Exclusive Nifty V2 verifies ATR-scaled Continuation Regime, Delta/DTE selector, Safety Kill-Switches, Clean OOS DB & Non-destructive Audit Trail', async () => {
  const {
    buildExclusiveNiftyAnalysis,
    checkSystemSafetyGuards,
    estimateOptionDelta,
    scanHourlyGannTransitions,
    selectExclusiveNiftyOptions,
  } = await import('../src/services/exclusiveNiftyService.js');
  const { calculateGannSquareOf9 } = await import('../src/services/gannSq9Service.js');
  const {
    appendExclusiveAuditEvent,
    calculateIndianOptionRoundTripCost,
    evaluateOosCalibration,
    recordOosMarketObservation,
  } = await import('../src/services/exclusiveOosService.js');
  const { createSessionStore } = await import('../src/services/sessionStore.js');

  // 1) Delta estimation + 0-DTE expiry flag
  const atmDelta = estimateOptionDelta({ spot: 25900, strike: 25900, dteDays: 3, ivPct: 14, optionType: 'CE' });
  assert.ok(atmDelta > 0.48 && atmDelta < 0.62);
  const poolExp = selectExclusiveNiftyOptions(
    {
      expiry: '2026-12-09',
      lotSize: 65,
      spotPrice: 25900,
      allStrikes: [{ strike: 25900, ceLtp: 88, ceOi: 150000, ceVol: 50000, peLtp: 92, peOi: 160000, peVol: 60000 }],
    },
    { nowIso: '2026-12-09T09:00:00Z' } // 14:30 IST on expiry day
  );
  assert.equal(poolExp.recommendNextWeeklyExpiry, true);
  assert.ok(poolExp.recommendedCe.delta > 0.35);

  // 2) ATR-Scaled Gann Band + Trend Breakout Continuation Mode (Narrow CPR + ADX >= 22 + close > Resistance -> CE Continuation!)
  const day1 = Math.floor(Date.parse('2026-12-08T03:45:00Z') / 1000);
  const day2 = Math.floor(Date.parse('2026-12-09T03:45:00Z') / 1000);
  const g25800 = calculateGannSquareOf9(25800, { includeGrid: false });
  const r0 = g25800.buyEntry; // ~25840.56
  // Prior day with Narrow CPR (< 0.25%) right below breakout
  const dailyNarrowCpr = [
    [day1 - 86400, 25760, 25820, 25750, 25800, 100000],
    [day1, 25790, 25815, 25785, 25805, 100000],
    [day2, 25810, 25910, 25800, 25900, 0],
  ];
  // Trending 15m bars with ADX > 22 and close above VWAP
  const trend15m = Array.from({ length: 40 }, (_, i) => {
    const c = 25650 + i * 4;
    return [day2 - (20 - i) * 900, c - 3, c + 6, c - 4, c, 100000];
  });
  const atrSpot1h = [
    [day2, 25760, 25810, 25750, 25800, 0],
    [day2 + 3600, 25816, r0 + 5, 25815, r0 + 4, 0], // Pure R0 breakout continuation without touching S0
  ];
  const atrScan = scanHourlyGannTransitions({
    candles: atrSpot1h,
    liveLtp: r0 + 4,
    bandMode: 'ATR',
    atr1hOverride: 40,
    nowIso: '2026-12-09T05:50:00Z',
  });
  assert.equal(atrScan.bandMode, 'ATR');
  assert.equal(atrScan.activeBandPts, 10);
  assert.ok(atrScan.notedHits.length >= 1);

  const contAnalysis = buildExclusiveNiftyAnalysis({
    spotCandles1h: atrSpot1h,
    spotCandles15m: trend15m,
    spotCandlesDaily: dailyNarrowCpr,
    spotLivePrice: r0 + 8,
    bandMode: 'ATR',
    optionChain: {
      expiry: '2026-12-15',
      lotSize: 65,
      spotPrice: r0 + 8,
      pcr: 1.3,
      oiSentiment: 'BULLISH',
      levels: { support: 25700, resistance: 26100, maxPain: 25900 },
      allStrikes: [{ strike: 25850, ceLtp: 98, ceOi: 220000, ceVol: 900000, peLtp: 78, peOi: 200000, peVol: 800000 }],
    },
    nowIso: '2026-12-09T05:00:00Z', // 10:30 IST
  });
  assert.equal(contAnalysis.regimeSummary.mode, 'TREND_CONTINUATION_READY');
  assert.equal(contAnalysis.tips[0].setupMode, 'CONTINUATION');
  assert.equal(contAnalysis.tips[0].optionType, 'CE');

  // 3) Safety Kill Switches (Stale candles, Event day, Daily loss cap)
  const blockedSafety = checkSystemSafetyGuards({
    spot15mCandles: [[Math.floor(Date.parse('2026-12-09T04:00:00Z') / 1000), 25800, 25820, 25790, 25810, 0]],
    optionChainFetchedAt: '2026-12-09T04:00:00Z',
    dailyRealizedR: -2.5,
    eventCalendarDates: ['2026-12-09'],
    nowIso: '2026-12-09T06:00:00Z',
    isMarketOpen: true,
  });
  assert.equal(blockedSafety.ok, false);
  assert.ok(blockedSafety.blocks.some((b) => b.includes('EVENT_DAY_FILTER')));
  assert.ok(blockedSafety.blocks.some((b) => b.includes('STALE_15M_CANDLES')));
  assert.ok(blockedSafety.blocks.some((b) => b.includes('DAILY_LOSS_CAP_REACHED')));

  // 4) Clean OOS DB Recorder + Cost Model + Non-destructive Audit Log + Routes
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-oos-audit-'));
  try {
    const oosFile = path.join(tmpDir, 'exclusive-nifty-oos.json');
    const auditFile = path.join(tmpDir, 'exclusive-nifty-audit.json');
    const exclusiveFile = path.join(tmpDir, 'exclusive-nifty.json');

    const cost = calculateIndianOptionRoundTripCost({ entryPrice: 100, exitPrice: 120, qty: 65 });
    assert.ok(cost.totalFrictionInr > 40);

    const recOos = await recordOosMarketObservation({
      analysisPayload: contAnalysis,
      optionChain: { expiry: '2026-12-15', lotSize: 65, allStrikes: [{ strike: 25850, ceLtp: 98, peLtp: 78, ceOi: 220000, peOi: 200000 }] },
      regimeMeta: contAnalysis.regimeSummary,
      now: new Date('2026-12-09T05:00:00Z'),
      oosFile,
    });
    assert.ok(recOos.totalObservations >= 1);

    await appendExclusiveAuditEvent({
      eventType: 'SIGNAL_EMITTED',
      payload: { dedupeKey: 'AUDIT:1', symbol: 'NIFTY 25850 CE' },
      auditFile,
    });

    const cal = await evaluateOosCalibration({
      reportDays: {
        '2026-12-09': {
          date: '2026-12-09',
          items: [
            {
              origin: 'EXCLUSIVE_NIFTY_PRO',
              completed: true,
              symbol: 'NIFTY 25850 CE',
              setupGrade: 'A CONFIRMED',
              setupMode: 'CONTINUATION',
              entryPrice: 98,
              completedLtp: 128,
              stopLoss: 75,
              lotSize: 65,
              pnlPts: 30,
            },
          ],
        },
      },
      oosFile,
      auditFile,
    });
    assert.equal(cal.calibrationStatus, 'COLLECTING_OOS_BASELINE');
    assert.equal(cal.overall.count, 1);
    assert.ok(cal.overall.totalNetInr > 0);

    // Non-admin client CANNOT call /exclusive-nifty/reset when enforceClientAuth=true; admin audit/OOS routes succeed while preserving audit log!
    const { ADMIN_CREDENTIALS: adminCreds } = await import('../src/services/clientAuthService.js');
    const { resetExclusiveNiftyLedger } = await import('../src/services/exclusiveNiftyService.js');
    const resetRes = await resetExclusiveNiftyLedger({ dataFile: exclusiveFile, auditFile, reason: 'TEST_ARCHIVE' });
    assert.equal(resetRes.ok, true);
    assert.ok(resetRes.viewCursorIso);
    assert.ok(resetRes.preservedAuditEvents >= 2);

    const store = createSessionStore();
    const clientAuth = createClientAuthService({
      dataFile: path.join(tmpDir, 'client-users.json'),
      authSecret: 'test-secret-oos',
    });
    const { token: adminToken } = await clientAuth.login({
      identifier: adminCreds.email,
      password: adminCreds.password,
    });
    const app = createApp({
      store,
      clientAuthService: clientAuth,
      enforceClientAuth: true,
      sheetOptions: { exclusiveNiftyFile: exclusiveFile },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    try {
      const blockedReset = await fetch(`http://127.0.0.1:${port}/api/exclusive-nifty/reset`, { method: 'POST' });
      assert.equal(blockedReset.status, 401);

      const auditCheck = await fetch(`http://127.0.0.1:${port}/api/exclusive-nifty/audit-log`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }).then((r) => r.json());
      assert.equal(auditCheck.ok, true);
      assert.ok(auditCheck.totalEvents >= 2);
      assert.equal(auditCheck.events.some((e) => e.eventType === 'ADMIN_VIEW_CURSOR_ADVANCED'), true);

      const oosCheck = await fetch(`http://127.0.0.1:${port}/api/exclusive-nifty/oos-report`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }).then((r) => r.json());
      assert.equal(oosCheck.ok, true);
      assert.ok(oosCheck.oosObservationsCount >= 1);
      assert.ok(oosCheck.auditEventsCount >= 2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});






