import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { NSE_FNO_SYMBOLS, NSE_FNO_SYMBOL_SET } from '../src/config/nseFnoUniverse.js';
import { analyzeChatQuery, parseUserPrompt } from '../src/services/marketChatbotService.js';
import { toYahooSymbol } from '../src/services/publicMarketFeed.js';
import {
  computeRule3PopStats,
  computeScannerTradeLevels,
  evaluateSupertrendTouchRule3,
  run1d4hSupertrendScanner,
  run4h1hSupertrendScanner,
  runNifty50SupertrendScanner,
  updateScannerEntryLedger,
} from '../src/services/scannerService.js';
import { startExclusiveNiftyScheduler } from '../src/services/exclusiveNiftyService.js';
import { startGannAutoScheduler } from '../src/services/gannSq9Service.js';
import { createSessionStore } from '../src/services/sessionStore.js';
import { calcSupertrend, calcSupertrendSeries } from '../src/services/technicalIndicators.js';

function buildBullishTrendCandles({
  startSec = 1764000000,
  stepSec = 900,
  basePrice = 1000,
  touchEarlier = false,
  touchLatest = false,
  liveOffsetPct = 2.0,
}) {
  const candles = [];
  // 14 initial flat/slightly bearish bars to establish an upper band around ~1012
  for (let i = 0; i < 14; i += 1) {
    const t = startSec + i * stepSec;
    const c = Number((basePrice - i * 0.4).toFixed(2));
    candles.push([t, c + 1, c + 3, c - 3, c, 15000]);
  }
  // 20 rising bars so close decisively breaks into BUY regime and trails lowerBand support upward
  for (let i = 14; i < 34; i += 1) {
    const t = startSec + i * stepSec;
    const c = Number((basePrice - 5 + (i - 13) * 4.2).toFixed(2));
    candles.push([t, c - 2, c + 2.5, c - 2.5, c, 22000]);
  }

  // Compute baseline Supertrend series before crafting pullback wicks
  const st = calcSupertrendSeries(candles, 10, 3);
  assert.equal(st.trend, 1, 'Expected bullish regime in fixture');
  assert.ok(st.flipIndex < candles.length - 5, 'Expected at least several bars after BUY flip');

  if (touchEarlier) {
    const idx = candles.length - 3;
    // Reference prevSupport from bar idx-1 so widening bar idx range clamps lowerBand[idx] === prevSupport
    const prevSupport = st.series[idx - 1].supertrend;
    const prevClose = candles[idx - 1][4];
    candles[idx][1] = prevClose;
    candles[idx][2] = prevClose;
    candles[idx][3] = Number((prevSupport * 1.0005).toFixed(2));
    candles[idx][4] = Number((prevSupport * 1.015).toFixed(2));
    // Rebound on subsequent bars well above Support
    for (let j = idx + 1; j < candles.length; j += 1) {
      const c = Number((prevSupport * (1.022 + (j - idx) * 0.004)).toFixed(2));
      candles[j][1] = c - 1;
      candles[j][2] = c + 2;
      candles[j][3] = c - 1.5;
      candles[j][4] = c;
    }
  }

  if (touchLatest) {
    const lastIdx = candles.length - 1;
    const stAfter = calcSupertrendSeries(candles, 10, 3);
    const prevSupport = stAfter.series[lastIdx - 1].supertrend;
    const prevClose = candles[lastIdx - 1][4];
    candles[lastIdx][1] = prevClose;
    candles[lastIdx][2] = prevClose;
    candles[lastIdx][3] = Number((prevSupport * 1.0005).toFixed(2));
    candles[lastIdx][4] = Number((prevSupport * (1 + liveOffsetPct / 100)).toFixed(2));
  }

  const finalSt = calcSupertrendSeries(candles, 10, 3);
  assert.equal(finalSt.trend, 1, 'Fixture should remain in BUY regime after pullback touch');
  return { candles, st: finalSt };
}

function buildBearishTrendCandles({
  startSec = 1764000000,
  stepSec = 900,
  basePrice = 1000,
  touchEarlier = false,
  touchLatest = false,
  liveOffsetPct = 2.0,
}) {
  const candles = [];
  // 14 initial rising bars to establish a lower band around ~990
  for (let i = 0; i < 14; i += 1) {
    const t = startSec + i * stepSec;
    const c = Number((basePrice + i * 0.4).toFixed(2));
    candles.push([t, c - 1, c + 3, c - 3, c, 15000]);
  }
  // 20 falling bars so close decisively breaks into SELL regime and trails upperBand resistance downward
  for (let i = 14; i < 34; i += 1) {
    const t = startSec + i * stepSec;
    const c = Number((basePrice + 5 - (i - 13) * 4.2).toFixed(2));
    candles.push([t, c + 2, c + 2.5, c - 2.5, c, 22000]);
  }

  const st = calcSupertrendSeries(candles, 10, 3);
  assert.equal(st.trend, -1, 'Expected bearish regime in fixture');
  assert.ok(st.flipIndex < candles.length - 5, 'Expected at least several bars after SELL flip');

  if (touchEarlier) {
    const idx = candles.length - 3;
    const prevRes = st.series[idx - 1].supertrend;
    const prevClose = candles[idx - 1][4];
    candles[idx][1] = prevClose;
    candles[idx][3] = prevClose;
    candles[idx][2] = Number((prevRes * 0.9995).toFixed(2));
    candles[idx][4] = Number((prevRes * 0.985).toFixed(2));
    for (let j = idx + 1; j < candles.length; j += 1) {
      const c = Number((prevRes * (0.978 - (j - idx) * 0.004)).toFixed(2));
      candles[j][1] = c + 1;
      candles[j][2] = c + 1.5;
      candles[j][3] = c - 2;
      candles[j][4] = c;
    }
  }

  if (touchLatest) {
    const lastIdx = candles.length - 1;
    const stAfter = calcSupertrendSeries(candles, 10, 3);
    const prevRes = stAfter.series[lastIdx - 1].supertrend;
    const prevClose = candles[lastIdx - 1][4];
    candles[lastIdx][1] = prevClose;
    candles[lastIdx][3] = prevClose;
    candles[lastIdx][2] = Number((prevRes * 0.9995).toFixed(2));
    candles[lastIdx][4] = Number((prevRes * (1 - liveOffsetPct / 100)).toFixed(2));
  }

  const finalSt = calcSupertrendSeries(candles, 10, 3);
  assert.equal(finalSt.trend, -1, 'Fixture should remain in SELL regime after pullback touch');
  return { candles, st: finalSt };
}

function makeYahooChartResponse(candles, livePrice) {
  const quoteClose = candles[candles.length - 1][4];
  const ltp = Number(livePrice) > 0 ? Number(livePrice) : quoteClose;
  return new Response(
    JSON.stringify({
      chart: {
        result: [
          {
            meta: {
              regularMarketPrice: ltp,
              previousClose: candles[0][4],
              currency: 'INR',
              exchangeName: 'NSE',
            },
            timestamp: candles.map((c) => c[0]),
            indicators: {
              quote: [
                {
                  open: candles.map((c) => c[1]),
                  high: candles.map((c) => c[2]),
                  low: candles.map((c) => c[3]),
                  close: candles.map((c) => c[4]),
                  volume: candles.map((c) => c[5]),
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

test('calcSupertrendSeries computes BUY/SELL trends, flip index and delegates calcSupertrend cleanly', () => {
  const { candles: bullCandles, st: bullSeries } = buildBullishTrendCandles({});
  const bullSummary = calcSupertrend(bullCandles, 10, 3);
  assert.equal(bullSeries.trend, 1);
  assert.equal(bullSummary.trend, 1);
  assert.equal(bullSummary.value, bullSeries.value);
  assert.ok(Number.isInteger(bullSeries.flipIndex) && bullSeries.flipIndex >= 10);
  assert.equal(bullSeries.flipTimeSec, bullCandles[bullSeries.flipIndex][0]);
  assert.equal(bullSeries.barsInTrend, bullCandles.length - bullSeries.flipIndex);

  const { candles: bearCandles, st: bearSeries } = buildBearishTrendCandles({});
  assert.equal(bearSeries.trend, -1);
  assert.ok(bearSeries.value > bearCandles[bearCandles.length - 1][4]);
});

test('evaluateSupertrendTouchRule3 distinguishes touchedSinceFlip vs touchingNow, priorTouchCount, BUY vs SELL, and 0.10% tolerancePct', () => {
  // 1) Bullish earlier touch (touchedSinceFlip=true, touchingNow=false, priorTouchCount=1)
  const bullEarlier = buildBullishTrendCandles({ touchEarlier: true, touchLatest: false });
  const rBullEarlier = evaluateSupertrendTouchRule3({
    st15Series: bullEarlier.st,
    livePrice: bullEarlier.st.value * 1.03,
  });
  assert.equal(rBullEarlier.passed, true);
  assert.equal(rBullEarlier.touchedSinceFlip, true);
  assert.equal(rBullEarlier.touchingNow, false);
  assert.equal(rBullEarlier.touchCount, 1);
  assert.equal(rBullEarlier.priorTouchCount, 1);
  assert.equal(rBullEarlier.priorTouches.length, 1);

  // 2) Bullish active live touch on latest LTP + earlier touch -> priorTouchCount=1, touchCount=2
  const bullRepeatTouch = buildBullishTrendCandles({
    touchEarlier: true,
    touchLatest: true,
    liveOffsetPct: 0.08,
  });
  const rBullRepeat = evaluateSupertrendTouchRule3({
    st15Series: bullRepeatTouch.st,
    livePrice: bullRepeatTouch.candles[bullRepeatTouch.candles.length - 1][4],
  });
  assert.equal(rBullRepeat.passed, true);
  assert.equal(rBullRepeat.touchingNow, true);
  assert.equal(rBullRepeat.touchCount, 2);
  assert.equal(rBullRepeat.priorTouchCount, 1);

  // 3) Bullish fresh 1st touch on latest LTP (no earlier bar touch) -> priorTouchCount=0, touchCount=1
  const bullNoBarTouch = buildBullishTrendCandles({ touchEarlier: false, touchLatest: false });
  const rBullLiveTouch = evaluateSupertrendTouchRule3({
    st15Series: bullNoBarTouch.st,
    livePrice: bullNoBarTouch.st.value * 1.0008,
  });
  assert.equal(rBullLiveTouch.passed, true);
  assert.equal(rBullLiveTouch.touchingNow, true);
  assert.equal(rBullLiveTouch.touchedSinceFlip, true);
  assert.equal(rBullLiveTouch.touchCount, 1);
  assert.equal(rBullLiveTouch.priorTouchCount, 0);

  // 4) Strict 0.10% default rejects a 0.15% gap, but passes when tolerancePct raised to 0.25%
  const stNoTouch = bullNoBarTouch.st;
  const gapPrice = Number((stNoTouch.value * 1.0015).toFixed(2));
  const rFailDefaultTight = evaluateSupertrendTouchRule3({
    st15Series: stNoTouch,
    livePrice: gapPrice,
  });
  assert.equal(rFailDefaultTight.passed, false);

  const rPassWide = evaluateSupertrendTouchRule3({
    st15Series: stNoTouch,
    livePrice: gapPrice,
    tolerancePct: 0.25,
  });
  assert.equal(rPassWide.passed, true);
  assert.equal(rPassWide.touchingNow, true);

  // 5) Bearish active Resistance touch on latest bar within 0.10%
  const bearNow = buildBearishTrendCandles({ touchEarlier: false, touchLatest: true, liveOffsetPct: 0.08 });
  const rBearNow = evaluateSupertrendTouchRule3({
    st15Series: bearNow.st,
    livePrice: bearNow.candles[bearNow.candles.length - 1][4],
  });
  assert.equal(rBearNow.passed, true);
  assert.equal(rBearNow.touchingNow, true);
  assert.equal(rBearNow.touchedSinceFlip, true);
  assert.equal(rBearNow.priorTouchCount, 0);
});

test('runNifty50SupertrendScanner enforces Rules 1 -> 2 -> 3 sequentially and supports market-closed cached snapshot', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-scanner-unit-'));
  const scannerFile = path.join(tmpDir, 'scanner-nifty50.json');

  // 4 synthetic symbols to isolate publicMarketFeed lastGoodCache cleanly:
  // SCANBUY1:   1H BUY  + 15m BUY  + touched 15m Support on latest bar (Rule 1 + Rule 2 + Rule 3)
  // SCANSELL1:  1H SELL + 15m SELL + touched 15m Resistance earlier after flip (Rule 1 + Rule 2 + Rule 3)
  // SCANMIS1:   1H BUY  + 15m SELL -> fails Rule 2
  // SCANNOR3:   1H BUY  + 15m BUY  + never touched Support -> passes Rule 2, fails Rule 3
  const fixtures = {
    SCANBUY1: {
      h1: buildBullishTrendCandles({ stepSec: 3600 }),
      m15: buildBullishTrendCandles({ stepSec: 900, touchEarlier: true, touchLatest: true, liveOffsetPct: 0.08 }),
    },
    SCANSELL1: {
      h1: buildBearishTrendCandles({ stepSec: 3600 }),
      m15: buildBearishTrendCandles({ stepSec: 900, touchEarlier: true }),
    },
    SCANMIS1: {
      h1: buildBullishTrendCandles({ stepSec: 3600 }),
      m15: buildBearishTrendCandles({ stepSec: 900, touchLatest: true, liveOffsetPct: 0.08 }),
    },
    SCANNOR3: {
      h1: buildBullishTrendCandles({ stepSec: 3600 }),
      m15: buildBullishTrendCandles({ stepSec: 900, touchEarlier: false, touchLatest: false }),
    },
  };

  let fetchCalls = 0;
  const fakeFetch = async (url) => {
    fetchCalls += 1;
    const s = String(url);
    const sym = Object.keys(fixtures).find((k) => s.includes(`${k}.NS`));
    assert.ok(sym, `Unexpected symbol URL: ${s}`);
    const f = fixtures[sym];
    const is60m = s.includes('interval=60m');
    const is15m = s.includes('interval=15m');
    const chosen = is60m ? f.h1.candles : f.m15.candles;
    const ltp = f.m15.candles[f.m15.candles.length - 1][4];
    if (is15m || s.includes('interval=1m')) {
      return makeYahooChartResponse(is15m ? f.m15.candles : f.m15.candles.slice(-5), ltp);
    }
    return makeYahooChartResponse(chosen, ltp);
  };

  try {
    const res = await runNifty50SupertrendScanner({
      period: 10,
      multiplier: 3,
      force: true,
      fetchImpl: fakeFetch,
      symbols: Object.keys(fixtures),
      scannerFile,
      isMarketOpenFn: () => true,
      concurrency: 4,
    });

    assert.equal(res.universe, 'NIFTY 50');
    assert.equal(res.params.tolerancePct, 0.1);
    assert.equal(res.summary.universeCount, 4);
    assert.equal(res.summary.rule1Count, 4);
    assert.equal(res.summary.rule2Count, 3);
    assert.equal(res.summary.finalCount, 2);
    assert.equal(res.summary.touchingNowCount, 1);

    const finalSymbols = res.finalMatches.map((x) => x.symbol).sort();
    assert.deepEqual(finalSymbols, ['SCANBUY1', 'SCANSELL1']);

    const buyRow = res.finalMatches.find((x) => x.symbol === 'SCANBUY1');
    assert.equal(buyRow.signal, 'BUY');
    assert.equal(buyRow.signal1h, 'BUY');
    assert.equal(buyRow.signal15m, 'BUY');
    assert.equal(buyRow.touchingNow, true);
    assert.equal(buyRow.touchCount, 2);
    assert.equal(buyRow.priorTouchCount, 1);
    assert.equal(buyRow.priorTouches.length, 1);
    assert.equal(buyRow.supportOrResistanceType, 'MAX_SUPPORT');

    const sellRow = res.finalMatches.find((x) => x.symbol === 'SCANSELL1');
    assert.equal(sellRow.signal, 'SELL');
    assert.equal(sellRow.signal1h, 'SELL');
    assert.equal(sellRow.signal15m, 'SELL');
    assert.equal(sellRow.touchedSinceFlip, true);
    assert.equal(sellRow.touchingNow, false);
    assert.equal(sellRow.touchCount, 1);
    assert.equal(sellRow.priorTouchCount, 1);
    assert.equal(sellRow.supportOrResistanceType, 'MAX_RESISTANCE');

    assert.ok(res.rule2Matches.some((x) => x.symbol === 'SCANNOR3'));
    assert.ok(!res.rule2Matches.some((x) => x.symbol === 'SCANMIS1'));

    // Verify Rule 3 filtered stocks ONLY receive 0.5% SL, 1.0% Target, POP %, and 1H SMC
    assert.ok(buyRow.tradePlan && buyRow.tradePlan.slPct === 0.5 && buyRow.tradePlan.targetPct === 1.0);
    assert.equal(buyRow.tradePlan.stopLoss, Number((buyRow.ltp * 0.995).toFixed(2)));
    assert.equal(buyRow.tradePlan.target, Number((buyRow.ltp * 1.01).toFixed(2)));
    assert.ok(buyRow.smc && buyRow.smc.available === true && buyRow.smc.timeframe === '1H');
    assert.ok(buyRow.pop && buyRow.pop.slPct === 0.5 && buyRow.pop.targetPct === 1.0);

    const noRule3Row = res.rule2Matches.find((x) => x.symbol === 'SCANNOR3');
    assert.equal(noRule3Row.smc, undefined);
    assert.equal(noRule3Row.pop, undefined);
    assert.equal(noRule3Row.tradePlan, undefined);

    // When market is closed & force=false, saved snapshot is returned with 0 upstream fetches
    const prevCalls = fetchCalls;
    const closedRes = await runNifty50SupertrendScanner({
      period: 10,
      multiplier: 3,
      force: false,
      fetchImpl: fakeFetch,
      symbols: Object.keys(fixtures),
      scannerFile,
      isMarketOpenFn: () => false,
    });
    assert.equal(fetchCalls, prevCalls);
    assert.equal(closedRes.marketClosed, true);
    assert.equal(closedRes.cachedSnapshot, true);
    assert.equal(closedRes.finalMatches.length, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('GET /api/scanner serves 3-rule scan results and OK JAANU routes scanner queries to live scanner', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-scanner-http-'));
  const scannerFile = path.join(tmpDir, 'scanner-nifty50.json');

  const h1Bull = buildBullishTrendCandles({ stepSec: 3600 });
  const m15Bull = buildBullishTrendCandles({ stepSec: 900, touchEarlier: true, touchLatest: true, liveOffsetPct: 0.08 });
  const fakeFetch = async (url) => {
    const s = String(url);
    const ltp = m15Bull.candles[m15Bull.candles.length - 1][4];
    if (s.includes('interval=60m')) return makeYahooChartResponse(h1Bull.candles, ltp);
    return makeYahooChartResponse(m15Bull.candles, ltp);
  };

  const store = createSessionStore();
  const app = createApp({
    store,
    fetchImpl: fakeFetch,
    sheetOptions: {
      scannerFile,
      scannerSymbols: ['SCANHTTP1'],
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/scanner?force=true&period=10&multiplier=3`
    );
    assert.equal(response.status, 200);
    assert.ok(String(response.headers.get('cache-control')).includes('no-store'));

    const body = await response.json();
    assert.equal(body.universe, 'NIFTY 50');
    assert.equal(body.params.tolerancePct, 0.1);
    assert.equal(body.finalMatches.length, 1);
    assert.equal(body.finalMatches[0].symbol, 'SCANHTTP1');
    assert.equal(body.finalMatches[0].touchingNow, true);
    assert.equal(body.finalMatches[0].priorTouchCount, 1);
    assert.equal(body.finalMatches[0].touchCount, 2);

    assert.equal(parseUserPrompt('run supertrend scanner on nifty 50').mode, 'scanner');
    const chatRes = await analyzeChatQuery({
      message: 'run supertrend scanner',
      fetchImpl: fakeFetch,
      sheetOptions: {
        scannerFile,
        scannerSymbols: ['SCANHTTP1'],
      },
    });
    assert.equal(chatRes.structured.mode, 'scanner');
    assert.equal(chatRes.structured.scanner.finalMatches[0].symbol, 'SCANHTTP1');
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Scanner includes MCX commodities (benchmark + Groww INR LTP) and emits deduplicated Live Entering Notification Batches', async () => {
  assert.equal(toYahooSymbol('GC=F'), 'GC=F');
  assert.equal(toYahooSymbol('CL=F'), 'CL=F');

  // 1) Pure unit check of updateScannerEntryLedger batching + deduplication + retouch transition
  const t1 = new Date('2026-12-10T05:00:00Z');
  const b1 = updateScannerEntryLedger({
    prevDoc: null,
    dateKey: '2026-12-10',
    now: t1,
    finalMatches: [
      {
        symbol: 'RELIANCE',
        exchange: 'NSE',
        assetClass: 'NIFTY_50',
        signal: 'BUY',
        ltp: 1412,
        supertrend1h: 1390,
        supertrend15m: 1410.5,
        touchingNow: true,
        touchedSinceFlip: true,
        priorTouchCount: 1,
        touchCount: 2,
      },
      {
        symbol: 'CRUDEOIL',
        exchange: 'MCX',
        assetClass: 'MCX_COMMODITY',
        signal: 'SELL',
        ltp: 7138,
        supertrend1h: 7295,
        supertrend15m: 7190,
        priceCurrency: 'INR',
        touchingNow: false,
        touchedSinceFlip: true,
        priorTouchCount: 1,
        touchCount: 1,
      },
    ],
  });
  assert.equal(b1.newEntries.length, 2);
  assert.equal(b1.latestEntryBatch.batchNumber, 1);
  assert.equal(b1.latestEntryBatch.niftyCount, 1);
  assert.equal(b1.latestEntryBatch.mcxCount, 1);

  // Repeat scan with identical states creates 0 duplicate entries
  const b2 = updateScannerEntryLedger({
    prevDoc: { schemaVersion: 'mcx-inr-v3', entryLedger: b1.entryLedger },
    dateKey: '2026-12-10',
    now: new Date('2026-12-10T05:01:00Z'),
    finalMatches: [
      { symbol: 'RELIANCE', exchange: 'NSE', signal: 'BUY', ltp: 1412, touchingNow: true, priorTouchCount: 1, touchCount: 2 },
      { symbol: 'CRUDEOIL', exchange: 'MCX', signal: 'SELL', ltp: 7138, touchingNow: false, priorTouchCount: 1, touchCount: 1 },
    ],
  });
  assert.equal(b2.newEntries.length, 0);
  assert.equal(b2.notificationBatch.length, 2);
  assert.equal(b2.liveEntryBatches.length, 1);

  // New arrival + MCX CRUDEOIL transitioning touchingNow: false -> true emits Batch #2
  const b3 = updateScannerEntryLedger({
    prevDoc: { schemaVersion: 'mcx-inr-v3', entryLedger: b2.entryLedger },
    dateKey: '2026-12-10',
    now: new Date('2026-12-10T05:05:00Z'),
    finalMatches: [
      { symbol: 'RELIANCE', exchange: 'NSE', signal: 'BUY', touchingNow: true, priorTouchCount: 1, touchCount: 2 },
      { symbol: 'CRUDEOIL', exchange: 'MCX', signal: 'SELL', touchingNow: true, priorTouchCount: 1, touchCount: 2 },
      { symbol: 'GOLD', exchange: 'MCX', assetClass: 'MCX_COMMODITY', signal: 'BUY', ltp: 127825, touchingNow: true, priorTouchCount: 0, touchCount: 1 },
    ],
  });
  assert.equal(b3.newEntries.length, 2);
  assert.equal(b3.latestEntryBatch.batchNumber, 2);
  assert.equal(b3.notificationBatch.length, 4);
  assert.equal(b3.liveEntryBatches.length, 2);
  assert.ok(b3.newEntries.some((x) => x.symbol === 'CRUDEOIL' && x.eventType === 'RETOUCH_LIVE_ENTRY'));
  assert.ok(b3.newEntries.some((x) => x.symbol === 'GOLD' && x.eventType === 'LIVE_ENTERED'));

  // 2) Full MCX + NIFTY integration during MCX evening session (NSE closed, MCX open)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-scanner-mcx-'));
  const scannerFile = path.join(tmpDir, 'scanner-mcx.json');
  const eqH1 = buildBullishTrendCandles({ stepSec: 3600 });
  const eqM15 = buildBullishTrendCandles({ stepSec: 900, touchEarlier: true, touchLatest: true, liveOffsetPct: 0.08 });
  const mcxH1 = buildBearishTrendCandles({ stepSec: 3600 });
  const mcxM15 = buildBearishTrendCandles({ stepSec: 900, touchEarlier: true, touchLatest: true, liveOffsetPct: 0.08 });

  const fakeMcxFetch = async (url) => {
    const s = String(url);
    if (s.includes('groww.in/commodities/mcx_testcrude')) {
      const nextData = {
        props: {
          pageProps: {
            staticData: {
              commodityContractDetails: { symbol: 'CRUDEOIL' },
              livePriceDetails: { ltp: 7138, close: 7210 },
            },
          },
        },
      };
      return new Response(
        `<html><head><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></head></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    if (s.includes('XCRUDE%3DF') || s.includes('XCRUDE=F')) {
      const ltp = mcxM15.candles[mcxM15.candles.length - 1][4];
      return makeYahooChartResponse(s.includes('interval=60m') ? mcxH1.candles : mcxM15.candles, ltp);
    }
    const ltp = eqM15.candles[eqM15.candles.length - 1][4];
    return makeYahooChartResponse(s.includes('interval=60m') ? eqH1.candles : eqM15.candles, ltp);
  };

  try {
    const scanRes = await runNifty50SupertrendScanner({
      symbols: ['SCANMIXEQ'],
      includeMcx: true,
      mcxSymbols: [
        {
          symbol: 'TESTCRUDE',
          label: 'Crude Oil Test (MCX)',
          sector: 'MCX · Energy',
          benchmarkSymbol: 'XCRUDE=F',
          searchId: 'mcx_testcrude',
        },
      ],
      scannerFile,
      fetchImpl: fakeMcxFetch,
      isMarketOpenFn: () => false,
      isMcxOpenFn: () => true,
      concurrency: 2,
    });

    assert.equal(scanRes.universe, 'NIFTY 50 + MCX');
    assert.equal(scanRes.schemaVersion, 'mcx-inr-v3');
    assert.equal(scanRes.nseMarketOpen, false);
    assert.equal(scanRes.mcxMarketOpen, true);
    assert.equal(scanRes.marketOpen, true);
    assert.equal(scanRes.summary.niftyCount, 1);
    assert.equal(scanRes.summary.mcxCount, 1);
    assert.equal(scanRes.summary.finalNiftyCount, 1);
    assert.equal(scanRes.summary.finalMcxCount, 1);
    assert.equal(scanRes.summary.liveNotificationCount, 2);
    assert.equal(scanRes.latestEntryBatch.count, 2);

    const mcxRow = scanRes.finalMatches.find((x) => x.symbol === 'TESTCRUDE');
    assert.ok(mcxRow);
    assert.equal(mcxRow.exchange, 'MCX');
    assert.equal(mcxRow.ltp, 7138);
    assert.equal(mcxRow.priceCurrency, 'INR');
    assert.ok(mcxRow.supertrend1h > 5000 && mcxRow.supertrend1h < 10000);
    assert.ok(mcxRow.supertrend15m > 5000 && mcxRow.supertrend15m < 10000);
    assert.ok(mcxRow.lastTouch && mcxRow.lastTouch.touchPrice > 5000);
    assert.equal(mcxRow.signal, 'SELL');
    assert.equal(mcxRow.priorTouchCount, 1);
    assert.equal(mcxRow.touchCount, 2);

    // Stale pre-v2 USD snapshot is rejected even when force=false & both markets closed
    await fs.writeFile(
      scannerFile,
      JSON.stringify({
        params: { period: 10, multiplier: 3, tolerancePct: 0.1 },
        summary: { universeCount: 2 },
        rule1Matches: [{ symbol: 'TESTCRUDE', exchange: 'MCX', priceCurrency: 'USD', ltp: 77 }],
        finalMatches: [{ symbol: 'TESTCRUDE', exchange: 'MCX', priceCurrency: 'USD', ltp: 77 }],
      }),
      'utf8'
    );
    const refreshed = await runNifty50SupertrendScanner({
      symbols: ['SCANMIXEQ'],
      includeMcx: true,
      mcxSymbols: [
        {
          symbol: 'TESTCRUDE',
          label: 'Crude Oil Test (MCX)',
          sector: 'MCX · Energy',
          benchmarkSymbol: 'XCRUDE=F',
          searchId: 'mcx_testcrude',
        },
      ],
      force: false,
      scannerFile,
      fetchImpl: fakeMcxFetch,
      isMarketOpenFn: () => false,
      isMcxOpenFn: () => false,
      concurrency: 2,
    });
    assert.equal(refreshed.schemaVersion, 'mcx-inr-v3');
    assert.ok(!refreshed.cachedSnapshot);
    const refreshedMcx = refreshed.finalMatches.find((x) => x.symbol === 'TESTCRUDE');
    assert.equal(refreshedMcx.priceCurrency, 'INR');
    assert.equal(refreshedMcx.ltp, 7138);
    assert.ok(refreshedMcx.supertrend15m > 5000);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Scanner computes 0.5% SL / 1.0% Target, Rule 3 POP %, and monitors & locks TARGET_HIT and SL_HIT alerts', () => {
  const buyLvls = computeScannerTradeLevels(1000, 'BUY', 0.5, 1.0);
  assert.deepEqual(buyLvls, {
    entryPrice: 1000,
    stopLoss: 995,
    target: 1010,
    slPct: 0.5,
    targetPct: 1.0,
    riskRewardRatio: 2,
  });

  const sellLvls = computeScannerTradeLevels(1000, 'SELL', 0.5, 1.0);
  assert.deepEqual(sellLvls, {
    entryPrice: 1000,
    stopLoss: 1005,
    target: 990,
    slPct: 0.5,
    targetPct: 1.0,
    riskRewardRatio: 2,
  });

  // Walk-forward POP % over aligned 1H + 15m data with 0.5% SL / 1.0% Target
  // Start 1H fixture earlier so 1H is already in BUY regime across the entire 15m window
  const h1 = buildBullishTrendCandles({ startSec: 1764000000 - 20 * 3600, stepSec: 3600 });
  const m15 = buildBullishTrendCandles({ startSec: 1764000000, stepSec: 900, touchEarlier: true, touchLatest: false });
  // Extend m15 by 2 bars clearly reaching > +1.0% after the earlier touch bar
  const touchIdx = m15.candles.length - 3;
  const simEntry = m15.candles[touchIdx][4];
  m15.candles[m15.candles.length - 2][2] = Number((simEntry * 1.015).toFixed(2));
  const m15UpdatedSt = calcSupertrendSeries(m15.candles, 10, 3);
  const pop = computeRule3PopStats({
    candles1h: h1.candles,
    candles15m: m15.candles,
    st1h: h1.st,
    st15: m15UpdatedSt,
    tolerancePct: 0.1,
    slPct: 0.5,
    targetPct: 1.0,
  });
  assert.ok(pop.sampleSize >= 1);
  assert.equal(pop.wins, 1);
  assert.equal(pop.losses, 0);
  assert.equal(pop.popPct, 100);

  // Hit monitor lifecycle: Entry -> Target Hit (locked) & Sell Entry -> SL Hit (locked) even after leaving finalMatches
  const tStart = new Date('2026-12-14T04:00:00Z');
  const s1 = updateScannerEntryLedger({
    prevDoc: null,
    dateKey: '2026-12-14',
    now: tStart,
    finalMatches: [
      { symbol: 'WIN_EQ', exchange: 'NSE', signal: 'BUY', ltp: 1000, touchingNow: true, priorTouchCount: 0, touchCount: 1 },
      { symbol: 'LOSS_EQ', exchange: 'NSE', signal: 'SELL', ltp: 2000, touchingNow: true, priorTouchCount: 0, touchCount: 1 },
    ],
    latestByKey: {
      'NSE:WIN_EQ': { ltp: 1000, candles15m: [] },
      'NSE:LOSS_EQ': { ltp: 2000, candles15m: [] },
    },
  });
  assert.equal(s1.tradeSummary.activeCount, 2);
  assert.equal(s1.tradeSummary.targetHitCount, 0);
  assert.equal(s1.tradeSummary.slHitCount, 0);

  // Move prices: WIN_EQ hits +1.1% target (>= 1010) & LOSS_EQ hits +0.6% stop loss (>= 2010), even with empty finalMatches
  const tLater = new Date('2026-12-14T04:30:00Z');
  const s2 = updateScannerEntryLedger({
    prevDoc: { schemaVersion: 'mcx-inr-v3', entryLedger: s1.entryLedger },
    dateKey: '2026-12-14',
    now: tLater,
    finalMatches: [],
    latestByKey: {
      'NSE:WIN_EQ': { ltp: 1011, candles15m: [[Math.floor(tLater.getTime() / 1000), 1004, 1011, 1003, 1011, 10000]] },
      'NSE:LOSS_EQ': { ltp: 2012, candles15m: [[Math.floor(tLater.getTime() / 1000), 2002, 2012, 2001, 2012, 10000]] },
    },
  });

  assert.equal(s2.tradeSummary.activeCount, 0);
  assert.equal(s2.tradeSummary.targetHitCount, 1);
  assert.equal(s2.tradeSummary.slHitCount, 1);
  assert.equal(s2.tradeSummary.winRatePct, 50);
  assert.ok(s2.newEntries.some((e) => e.symbol === 'WIN_EQ' && e.eventType === 'TARGET_HIT'));
  assert.ok(s2.newEntries.some((e) => e.symbol === 'LOSS_EQ' && e.eventType === 'SL_HIT'));

  // Subsequent price reversal keeps terminal TARGET_HIT / SL_HIT permanently locked with 0 duplicate hit notifications
  const s3 = updateScannerEntryLedger({
    prevDoc: { schemaVersion: 'mcx-inr-v3', entryLedger: s2.entryLedger },
    dateKey: '2026-12-14',
    now: new Date('2026-12-14T05:00:00Z'),
    finalMatches: [],
    latestByKey: {
      'NSE:WIN_EQ': { ltp: 980, candles15m: [] },
      'NSE:LOSS_EQ': { ltp: 1960, candles15m: [] },
    },
  });
  assert.equal(s3.newEntries.length, 0);
  assert.equal(s3.monitoredTrades.find((m) => m.symbol === 'WIN_EQ').status, 'TARGET_HIT');
  assert.equal(s3.monitoredTrades.find((m) => m.symbol === 'LOSS_EQ').status, 'SL_HIT');
});

test('Second scanner preset (4H -> 1H) evaluates Rule 1=4H, Rule 2=1H, Rule 3=1H S/R touch with 0.5% SL / 1.0% Target, POP%, and 1H SMC', async () => {
  const bull4h = buildBullishTrendCandles({ startSec: 1763600000, stepSec: 14400, basePrice: 1200 });
  const bull1hTouch = buildBullishTrendCandles({ startSec: 1764000000, stepSec: 3600, basePrice: 1200, touchEarlier: true });
  const bull1hNoTouch = buildBullishTrendCandles({ startSec: 1764000000, stepSec: 3600, basePrice: 1200, touchEarlier: false });
  const bear1h = buildBearishTrendCandles({ startSec: 1764000000, stepSec: 3600, basePrice: 1200 });

  const toYahoo = (candles, ltp) => ({
    chart: {
      result: [
        {
          meta: { regularMarketPrice: ltp, previousClose: candles[candles.length - 2][4] },
          timestamp: candles.map((c) => c[0]),
          indicators: {
            quote: [
              {
                open: candles.map((c) => c[1]),
                high: candles.map((c) => c[2]),
                low: candles.map((c) => c[3]),
                close: candles.map((c) => c[4]),
                volume: candles.map((c) => c[5]),
              },
            ],
          },
        },
      ],
    },
  });

  const mockFetch = async (url) => {
    const str = String(url);
    const is4h = str.includes('interval=4h');
    if (str.includes('RULE3_4H_1H')) {
      const candles = is4h ? bull4h.candles : bull1hTouch.candles;
      return new Response(JSON.stringify(toYahoo(candles, candles[candles.length - 1][4])), { status: 200 });
    }
    if (str.includes('RULE2_ONLY_4H_1H')) {
      const candles = is4h ? bull4h.candles : bull1hNoTouch.candles;
      return new Response(JSON.stringify(toYahoo(candles, candles[candles.length - 1][4])), { status: 200 });
    }
    if (str.includes('RULE1_ONLY_4H_1H')) {
      const candles = is4h ? bull4h.candles : bear1h.candles;
      return new Response(JSON.stringify(toYahoo(candles, candles[candles.length - 1][4])), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-scanner-4h1h-'));
  try {
    const scanner4hFile = path.join(tmpDir, 'scanner-nifty50-4h-1h.json');
    const result = await run4h1hSupertrendScanner({
      force: true,
      includeMcx: false,
      symbols: ['RULE3_4H_1H', 'RULE2_ONLY_4H_1H', 'RULE1_ONLY_4H_1H'],
      fetchImpl: mockFetch,
      scannerFile: scanner4hFile,
      isMarketOpenFn: () => true,
      concurrency: 3,
    });

    assert.equal(result.preset, '4h_1h');
    assert.equal(result.rule1Timeframe, '4H');
    assert.equal(result.rule2Timeframe, '1H');
    assert.equal(result.summary.rule1Count, 3);
    assert.equal(result.summary.rule2Count, 2);
    assert.equal(result.summary.finalCount, 1);

    const hit = result.finalMatches[0];
    assert.equal(hit.symbol, 'RULE3_4H_1H');
    assert.equal(hit.rule1Timeframe, '4H');
    assert.equal(hit.rule2Timeframe, '1H');
    assert.equal(hit.signalRule1, 'BUY');
    assert.equal(hit.signalRule2, 'BUY');
    assert.equal(hit.supportOrResistanceLabel, '1H Supertrend Support');
    assert.equal(hit.tradePlan.slPct, 0.5);
    assert.equal(hit.tradePlan.targetPct, 1.0);
    assert.ok(hit.pop && ['1H+4H', '4H (3M)'].includes(hit.pop.timeframe));
    assert.ok(hit.smc && hit.smc.timeframe === '1H');

    // Non-Rule-3 items must NEVER receive POP or SMC
    const nonRule3 = result.rule2Matches.find((m) => m.symbol === 'RULE2_ONLY_4H_1H');
    assert.ok(nonRule3);
    assert.equal(nonRule3.pop, undefined);
    assert.equal(nonRule3.smc, undefined);

    // Notification batch tags preset cleanly
    assert.equal(result.notificationBatch[0].preset, '4h_1h');
    assert.equal(result.notificationBatch[0].rule1Timeframe, '4H');
    assert.equal(result.notificationBatch[0].rule2Timeframe, '1H');

    // Route test: GET /api/scanner?preset=4h_1h & GET /api/scanner/4h-1h
    const store = createSessionStore();
    const app = createApp({
      store,
      enforceClientAuth: false,
      fetchImpl: mockFetch,
      sheetOptions: {
        scannerSymbols: ['RULE3_4H_1H', 'RULE2_ONLY_4H_1H', 'RULE1_ONLY_4H_1H'],
        scanner4h1hFile: path.join(tmpDir, 'route-4h-1h.json'),
      },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    try {
      const r1 = await fetch(`http://127.0.0.1:${port}/api/scanner?preset=4h_1h&force=true&includeMcx=false`).then((r) => r.json());
      assert.equal(r1.preset, '4h_1h');
      assert.equal(r1.finalMatches[0].symbol, 'RULE3_4H_1H');

      const r2 = await fetch(`http://127.0.0.1:${port}/api/scanner/4h-1h?force=true&includeMcx=false`).then((r) => r.json());
      assert.equal(r2.preset, '4h_1h');
      assert.equal(r2.finalMatches[0].symbol, 'RULE3_4H_1H');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Scanner 1 & 2 identify touchedToday accurately vs yesterday touches and pin today stocks first', async () => {
  const istFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const step15m = 900;
  const todayStartSec = nowSec - 33 * step15m;
  const oldStartSec = nowSec - 3 * 86_400 - 33 * step15m;

  const bullToday15m = buildBullishTrendCandles({
    startSec: todayStartSec,
    stepSec: step15m,
    basePrice: 1200,
    touchLatest: true,
    liveOffsetPct: 0.4,
  });
  // Touched 3 days ago and rebounded well above Supertrend so live quote is NOT touching today
  const bullYesterday15m = buildBullishTrendCandles({
    startSec: oldStartSec,
    stepSec: step15m,
    basePrice: 1200,
    touchEarlier: true,
    touchLatest: false,
  });
  const bullYesterdayLatestTouch = buildBullishTrendCandles({
    startSec: oldStartSec,
    stepSec: step15m,
    basePrice: 1200,
    touchLatest: true,
    liveOffsetPct: 0.02,
  });

  const bull1hToday = buildBullishTrendCandles({
    startSec: nowSec - 33 * 3600,
    stepSec: 3600,
    basePrice: 1200,
    touchLatest: true,
    liveOffsetPct: 0.4,
  });
  const bull1hOld = buildBullishTrendCandles({
    startSec: nowSec - 3 * 86_400 - 33 * 3600,
    stepSec: 3600,
    basePrice: 1200,
    touchEarlier: true,
    touchLatest: false,
  });
  const bull4h = buildBullishTrendCandles({
    startSec: nowSec - 33 * 14_400,
    stepSec: 14_400,
    basePrice: 1200,
  });

  const todayDateKey = istFmt.format(new Date(bullToday15m.candles[bullToday15m.candles.length - 1][0] * 1000));

  // Direct unit check: yesterday lastBarTouched with isLiveSessionToday=false (pre-open) must NOT mark touchedToday=true
  const preOpenOldTouch = evaluateSupertrendTouchRule3({
    st15Series: bullYesterdayLatestTouch.st,
    livePrice: bullYesterdayLatestTouch.st.value,
    tolerancePct: 0.1,
    dateKey: todayDateKey,
    isLiveSessionToday: false,
    nowSec,
  });
  assert.equal(preOpenOldTouch.passed, true);
  assert.equal(preOpenOldTouch.touchingNow, true);
  assert.equal(preOpenOldTouch.touchedToday, false);
  assert.equal(preOpenOldTouch.touchCountToday, 0);

  // Direct unit check: live quote touch during active today session sets touchedToday=true immediately
  const liveOpenTodayTouch = evaluateSupertrendTouchRule3({
    st15Series: bullYesterdayLatestTouch.st,
    livePrice: bullYesterdayLatestTouch.st.value,
    tolerancePct: 0.1,
    dateKey: todayDateKey,
    isLiveSessionToday: true,
    nowSec,
  });
  assert.equal(liveOpenTodayTouch.touchedToday, true);
  assert.equal(liveOpenTodayTouch.touchCountToday, 1);
  assert.ok(liveOpenTodayTouch.touchedTodayTimeIst.includes('(Live)'));

  const mockFetch = async (url) => {
    const str = String(url);
    const is4h = str.includes('interval=4h');
    const is1h = str.includes('interval=60m') || str.includes('interval=1h');
    if (str.includes('TODAY_EQ')) {
      const c = is4h ? bull4h.candles : is1h ? bull1hToday.candles : bullToday15m.candles;
      const ltp = c[c.length - 1][4];
      return makeYahooChartResponse(c, ltp);
    }
    if (str.includes('OLD_EQ')) {
      const c = is4h ? bull4h.candles : is1h ? bull1hOld.candles : bullYesterday15m.candles;
      const ltp = c[c.length - 1][4];
      return makeYahooChartResponse(c, ltp);
    }
    return new Response('{}', { status: 404 });
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-scanner-today-'));
  try {
    // Verify BOTH Scanner 1 (1h_15m) & Scanner 2 (4h_1h) pin TODAY_EQ before OLD_EQ and clear stale dates
    for (const preset of ['1h_15m', '4h_1h']) {
      const file = path.join(tmpDir, `scanner-${preset}.json`);
      const res = await runNifty50SupertrendScanner({
        preset,
        force: true,
        includeMcx: false,
        symbols: ['OLD_EQ', 'TODAY_EQ'],
        fetchImpl: mockFetch,
        scannerFile: file,
        isMarketOpenFn: () => true,
      });

      assert.equal(res.finalMatches.length, 2, `${preset} should return both Rule 3 matches`);
      assert.equal(res.summary.touchedTodayCount, 1, `${preset} summary.touchedTodayCount`);
      assert.equal(res.finalMatches[0].symbol, 'TODAY_EQ', `${preset} must sort TODAY_EQ first`);
      assert.equal(res.finalMatches[0].touchedToday, true);
      assert.ok(res.finalMatches[0].touchCountToday >= 1);
      assert.equal(res.finalMatches[1].symbol, 'OLD_EQ');
      assert.equal(res.finalMatches[1].touchedToday, false);
      assert.equal(res.finalMatches[1].touchCountToday, 0);

      // Simulate a stale saved snapshot from a previous day when served while market is closed
      const staleSaved = JSON.parse(await fs.readFile(file, 'utf8'));
      staleSaved.dateKey = '2020-01-01';
      await fs.writeFile(file, JSON.stringify(staleSaved), 'utf8');

      const closedRes = await runNifty50SupertrendScanner({
        preset,
        force: false,
        includeMcx: false,
        symbols: ['OLD_EQ', 'TODAY_EQ'],
        fetchImpl: mockFetch,
        scannerFile: file,
        isMarketOpenFn: () => false,
      });
      const oldFromClosed = closedRes.finalMatches.find((m) => m.symbol === 'OLD_EQ');
      assert.equal(oldFromClosed.touchedToday, false);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Scanner 1 & 2 exclude MCX by default and Gann 500 + Exclusive Nifty respect temporary pause flags', async () => {
  const eq1h = buildBullishTrendCandles({ startSec: 1764000000, stepSec: 3600, basePrice: 1100 });
  const eq15m = buildBullishTrendCandles({
    startSec: 1764080000,
    stepSec: 900,
    basePrice: 1100,
    touchLatest: true,
  });
  const eq4h = buildBullishTrendCandles({ startSec: 1763600000, stepSec: 14400, basePrice: 1100 });

  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls += 1;
    const str = String(url);
    if (str.includes('interval=4h')) {
      return makeYahooChartResponse(eq4h.candles, eq4h.candles.at(-1)[4]);
    }
    if (str.includes('interval=60m') || str.includes('interval=1h')) {
      return makeYahooChartResponse(eq1h.candles, eq1h.candles.at(-1)[4]);
    }
    return makeYahooChartResponse(eq15m.candles, eq15m.candles.at(-1)[4]);
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-pause-no-mcx-'));
  try {
    // 1) Stale MCX snapshot is replaced with pure NIFTY 50 equities in Scanner 1 & 2
    const scan1File = path.join(tmpDir, 'scanner-1h.json');
    await fs.writeFile(
      scan1File,
      JSON.stringify({
        schemaVersion: 'mcx-inr-v3',
        preset: '1h_15m',
        params: { period: 10, multiplier: 3, tolerancePct: 0.1, includeMcx: true },
        summary: { universeCount: 56, mcxCount: 6 },
        rule1Matches: [{ symbol: 'GOLD', exchange: 'MCX', priceCurrency: 'INR' }],
        finalMatches: [{ symbol: 'GOLD', exchange: 'MCX', priceCurrency: 'INR' }],
      }),
      'utf8'
    );

    const noMcxRes = await runNifty50SupertrendScanner({
      preset: '1h_15m',
      force: false,
      symbols: ['PUREEQ'],
      scannerFile: scan1File,
      fetchImpl: mockFetch,
      isMarketOpenFn: () => false,
    });
    assert.equal(noMcxRes.universe, 'NIFTY 50');
    assert.equal(noMcxRes.summary.mcxCount, 0);
    assert.equal(noMcxRes.summary.finalMcxCount, 0);
    assert.equal(noMcxRes.params.includeMcx, false);
    assert.ok(noMcxRes.finalMatches.every((m) => m.exchange !== 'MCX'));

    // 2) startGannAutoScheduler pauses stocks scan while keeping indexScanFn active
    let stockScans = 0;
    let indexScans = 0;
    const gannSched = startGannAutoScheduler({
      stocksScanPaused: true,
      startupDelayMs: 0,
      intervalMs: 0,
      isMarketOpenFn: () => true,
      scanFn: async () => {
        stockScans += 1;
        return { stocks: [] };
      },
      indexScanFn: async () => {
        indexScans += 1;
        return { stocks: [], fetchedAt: new Date().toISOString() };
      },
    });
    await gannSched.tick();
    assert.equal(stockScans, 0);
    assert.equal(indexScans, 1);
    const gannStatus = await gannSched.getStatus();
    assert.equal(gannStatus.stocksScanPaused, true);
    gannSched.stop();

    // 3) startExclusiveNiftyScheduler paused mode performs zero scans
    const exclSched = startExclusiveNiftyScheduler({
      paused: true,
      startupDelayMs: 0,
      intervalMs: 0,
      isMarketOpenFn: () => true,
      dataFile: path.join(tmpDir, 'exclusive.json'),
      fetchImpl: mockFetch,
    });
    assert.equal(await exclSched.tick(), null);
    exclSched.stop();

    // 4) Express routes honor pause flags cleanly & Scanner routes ignore MCX even if query passes includeMcx=true
    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'pause_cron_secret_1';
    const app = createApp({
      store: createSessionStore(),
      enforceClientAuth: false,
      fetchImpl: mockFetch,
      gannNifty500Paused: true,
      exclusiveNiftyPaused: true,
      scannerIncludeMcx: false,
      sheetOptions: {
        scannerSymbols: ['PUREEQ'],
        scannerFile: scan1File,
        scanner4h1hFile: path.join(tmpDir, 'scanner-4h.json'),
      },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    try {
      const beforeFetchCalls = fetchCalls;
      const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
      assert.deepEqual(health.pausedFeatures, {
        gannNifty500: true,
        exclusiveNifty: true,
        scannerMcxRemoved: true,
      });

      const g500 = await fetch(`http://127.0.0.1:${port}/api/gann/nifty500?force=true`).then((r) => r.json());
      assert.equal(g500.paused, true);
      assert.deepEqual(g500.stocks, []);

      const excl = await fetch(`http://127.0.0.1:${port}/api/exclusive-nifty?force=true`).then((r) => r.json());
      assert.equal(excl.paused, true);
      assert.deepEqual(excl.tips, []);

      // Zero outbound market fetches were made by paused Gann 500 or Exclusive Nifty endpoints
      assert.equal(fetchCalls, beforeFetchCalls);

      // Scanner routes strip MCX even when ?includeMcx=true is sent
      const s1Http = await fetch(`http://127.0.0.1:${port}/api/scanner?preset=1h_15m&includeMcx=true&force=true`).then((r) =>
        r.json()
      );
      assert.equal(s1Http.summary.mcxCount, 0);
      assert.equal(s1Http.params.includeMcx, false);

      const s2Http = await fetch(`http://127.0.0.1:${port}/api/scanner/4h-1h?includeMcx=true&force=true`).then((r) =>
        r.json()
      );
      assert.equal(s2Http.summary.mcxCount, 0);
      assert.equal(s2Http.params.includeMcx, false);

      const cronRes = await fetch(`http://127.0.0.1:${port}/api/cron/tick?force=true`, {
        headers: { Authorization: 'Bearer pause_cron_secret_1' },
      }).then((r) => r.json());
      assert.equal(cronRes.tasks.gannNifty500, 'paused');
      assert.equal(cronRes.tasks.exclusiveNifty, 'paused');
      assert.notEqual(cronRes.tasks.scanner1_1h_15m, 'rejected');
      assert.notEqual(cronRes.tasks.scanner2_4h_1h_excel, 'rejected');
      assert.notEqual(cronRes.tasks.scanner3_1d_4h_fno_excel, 'rejected');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Scanner 3 preset (1D -> 4H) scans all 218 NSE F&O universe, enforces Rule 1=1D, Rule 2=4H, Rule 3=4H S/R touch, POP%, SMC, and Excel', async () => {
  assert.equal(NSE_FNO_SYMBOLS.length, 218);
  assert.equal(NSE_FNO_SYMBOL_SET.size, 218);
  assert.ok(NSE_FNO_SYMBOL_SET.has('360ONE'));
  assert.ok(NSE_FNO_SYMBOL_SET.has('RELIANCE'));
  assert.ok(NSE_FNO_SYMBOL_SET.has('TMPV'));

  const bull1d = buildBullishTrendCandles({ startSec: 1735000000, stepSec: 86400, basePrice: 1500 });
  const bull4hTouch = buildBullishTrendCandles({
    startSec: 1762000000,
    stepSec: 14400,
    basePrice: 1500,
    touchLatest: true,
  });
  const bull4hNoTouch = buildBullishTrendCandles({
    startSec: 1762000000,
    stepSec: 14400,
    basePrice: 1500,
    touchEarlier: false,
  });
  const bear4h = buildBearishTrendCandles({ startSec: 1762000000, stepSec: 14400, basePrice: 1500 });
  const bars1h = buildBullishTrendCandles({ startSec: 1764000000, stepSec: 3600, basePrice: 1500 });

  const requested1dDefaultSymbols = new Set();
  const requested4hDefaultSymbols = new Set();
  const makeDefaultUniverseFetch = (bucket) => async (url) => {
    const m = String(url).match(/\/chart\/([^?]+)/);
    if (m) bucket.add(decodeURIComponent(m[1]).replace(/\.NS$/, ''));
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 100 },
              timestamp: [1764000000],
              indicators: { quote: [{ open: [100], high: [101], low: [99], close: [100], volume: [1] }] },
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  const toYahoo = (candles, ltp) => ({
    chart: {
      result: [
        {
          meta: { regularMarketPrice: ltp, previousClose: candles[candles.length - 2][4] },
          timestamp: candles.map((c) => c[0]),
          indicators: {
            quote: [
              {
                open: candles.map((c) => c[1]),
                high: candles.map((c) => c[2]),
                low: candles.map((c) => c[3]),
                close: candles.map((c) => c[4]),
                volume: candles.map((c) => c[5]),
              },
            ],
          },
        },
      ],
    },
  });

  const mockFetch = async (url) => {
    const str = String(url);
    const is1d = str.includes('interval=1d');
    const is4h = str.includes('interval=4h');
    const is1h = str.includes('interval=60m');
    if (str.includes('RULE3_FNO')) {
      const candles = is1d ? bull1d.candles : is4h ? bull4hTouch.candles : is1h ? bars1h.candles : bull4hTouch.candles;
      return new Response(JSON.stringify(toYahoo(candles, candles[candles.length - 1][4])), { status: 200 });
    }
    if (str.includes('RULE2_ONLY_FNO')) {
      const candles = is1d ? bull1d.candles : is4h ? bull4hNoTouch.candles : bars1h.candles;
      return new Response(JSON.stringify(toYahoo(candles, candles[candles.length - 1][4])), { status: 200 });
    }
    if (str.includes('RULE1_ONLY_FNO')) {
      const candles = is1d ? bull1d.candles : bear4h.candles;
      return new Response(JSON.stringify(toYahoo(candles, candles[candles.length - 1][4])), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-scanner-1d4h-'));
  try {
    // 1) Without custom symbols, BOTH Scanner 2 & Scanner 3 resolve and scan all 218 NSE F&O stocks (zero MCX)
    const defaultS2Res = await run4h1hSupertrendScanner({
      force: true,
      fetchImpl: makeDefaultUniverseFetch(requested4hDefaultSymbols),
      scannerFile: path.join(tmpDir, 'default-universe-4h-1h.json'),
      isMarketOpenFn: () => true,
      concurrency: 20,
    });
    assert.equal(defaultS2Res.preset, '4h_1h');
    assert.equal(defaultS2Res.universe, 'NSE F&O');
    assert.equal(defaultS2Res.summary.universeCount, 218);
    assert.equal(defaultS2Res.summary.fnoCount, 218);
    assert.equal(defaultS2Res.summary.mcxCount, 0);
    assert.equal(requested4hDefaultSymbols.size, 218);

    const defaultRes = await run1d4hSupertrendScanner({
      force: true,
      fetchImpl: makeDefaultUniverseFetch(requested1dDefaultSymbols),
      scannerFile: path.join(tmpDir, 'default-universe-1d-4h.json'),
      isMarketOpenFn: () => true,
      concurrency: 20,
    });
    assert.equal(defaultRes.preset, '1d_4h');
    assert.equal(defaultRes.universe, 'NSE F&O');
    assert.equal(defaultRes.summary.universeCount, 218);
    assert.equal(defaultRes.summary.fnoCount, 218);
    assert.equal(defaultRes.summary.mcxCount, 0);
    assert.equal(requested1dDefaultSymbols.size, 218);

    // 2) Full 3-rule filtering on 1D -> 4H + POP% + 1H SMC + Daily & Master Excel export
    const scanner3File = path.join(tmpDir, 'scanner-fno-1d-4h.json');
    const result = await run1d4hSupertrendScanner({
      force: true,
      includeMcx: false,
      symbols: ['RULE3_FNO', 'RULE2_ONLY_FNO', 'RULE1_ONLY_FNO'],
      fetchImpl: mockFetch,
      scannerFile: scanner3File,
      isMarketOpenFn: () => true,
      concurrency: 3,
    });

    assert.equal(result.preset, '1d_4h');
    assert.equal(result.rule1Timeframe, '1D');
    assert.equal(result.rule2Timeframe, '4H');
    assert.equal(result.universe, 'NSE F&O');
    assert.equal(result.summary.rule1Count, 3);
    assert.equal(result.summary.rule2Count, 2);
    assert.equal(result.summary.finalCount, 1);

    const hit = result.finalMatches[0];
    assert.equal(hit.symbol, 'RULE3_FNO');
    assert.equal(hit.assetClass, 'NSE_FNO');
    assert.equal(hit.rule1Timeframe, '1D');
    assert.equal(hit.rule2Timeframe, '4H');
    assert.equal(hit.signalRule1, 'BUY');
    assert.equal(hit.signalRule2, 'BUY');
    assert.equal(hit.supportOrResistanceLabel, '4H Supertrend Support');
    assert.equal(hit.tradePlan.slPct, 0.5);
    assert.equal(hit.tradePlan.targetPct, 1.0);
    assert.ok(hit.pop && ['4H+1D', '1D (1Y)'].includes(hit.pop.timeframe));
    assert.ok(hit.smc && hit.smc.timeframe === '1H');

    const nonRule3 = result.rule2Matches.find((m) => m.symbol === 'RULE2_ONLY_FNO');
    assert.ok(nonRule3);
    assert.equal(nonRule3.pop, undefined);
    assert.equal(nonRule3.smc, undefined);

    assert.equal(result.notificationBatch[0].preset, '1d_4h');
    assert.equal(result.notificationBatch[0].rule1Timeframe, '1D');
    assert.equal(result.notificationBatch[0].rule2Timeframe, '4H');
    assert.ok(result.dailyExcelExport?.ok);
    assert.match(result.dailyExcelExport.fileName, /^scanner3-1d-4h-\d{4}-\d{2}-\d{2}\.xlsx$/);
    assert.equal(result.dailyExcelExport.masterFileName, 'scanner3-1d-4h-master.xlsx');

    // 3) HTTP routes for Scanner 3 & its Daily + Master Excel exports
    const app = createApp({
      store: createSessionStore(),
      enforceClientAuth: false,
      fetchImpl: mockFetch,
      sheetOptions: {
        scannerSymbols: ['RULE3_FNO', 'RULE2_ONLY_FNO', 'RULE1_ONLY_FNO'],
        scanner1d4hFile: path.join(tmpDir, 'route-1d-4h.json'),
      },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    try {
      const r1 = await fetch(`http://127.0.0.1:${port}/api/scanner?preset=1d_4h&force=true`).then((r) => r.json());
      assert.equal(r1.preset, '1d_4h');
      assert.equal(r1.finalMatches[0].symbol, 'RULE3_FNO');

      const r2 = await fetch(`http://127.0.0.1:${port}/api/scanner/1d-4h?force=true`).then((r) => r.json());
      assert.equal(r2.preset, '1d_4h');
      assert.equal(r2.finalMatches[0].symbol, 'RULE3_FNO');

      const logsJson = await fetch(`http://127.0.0.1:${port}/api/scanner/1d-4h/daily-logs`).then((r) => r.json());
      assert.equal(logsJson.preset, '1d_4h');
      assert.equal(logsJson.masterFileName, 'scanner3-1d-4h-master.xlsx');
      assert.ok(logsJson.dates.length >= 1);

      const xlsxRes = await fetch(`http://127.0.0.1:${port}/api/scanner/1d-4h/excel`);
      assert.equal(xlsxRes.status, 200);
      assert.ok(xlsxRes.headers.get('content-disposition').includes('scanner3-1d-4h-'));

      const masterRes = await fetch(`http://127.0.0.1:${port}/api/scanner/1d-4h/excel/master`);
      assert.equal(masterRes.status, 200);
      assert.ok(masterRes.headers.get('content-disposition').includes('scanner3-1d-4h-master.xlsx'));
      const masterBuf = Buffer.from(await masterRes.arrayBuffer());
      assert.equal(masterBuf.subarray(0, 2).toString('utf8'), 'PK');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
