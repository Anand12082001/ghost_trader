import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { analyzeChatQuery, parseUserPrompt } from '../src/services/marketChatbotService.js';
import { toYahooSymbol } from '../src/services/publicMarketFeed.js';
import {
  evaluateSupertrendTouchRule3,
  runNifty50SupertrendScanner,
  updateScannerEntryLedger,
} from '../src/services/scannerService.js';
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
    prevDoc: { entryLedger: b1.entryLedger },
    dateKey: '2026-12-10',
    now: new Date('2026-12-10T05:01:00Z'),
    finalMatches: [
      { symbol: 'RELIANCE', exchange: 'NSE', signal: 'BUY', touchingNow: true, priorTouchCount: 1, touchCount: 2 },
      { symbol: 'CRUDEOIL', exchange: 'MCX', signal: 'SELL', touchingNow: false, priorTouchCount: 1, touchCount: 1 },
    ],
  });
  assert.equal(b2.newEntries.length, 0);
  assert.equal(b2.notificationBatch.length, 2);
  assert.equal(b2.liveEntryBatches.length, 1);

  // New arrival + MCX CRUDEOIL transitioning touchingNow: false -> true emits Batch #2
  const b3 = updateScannerEntryLedger({
    prevDoc: { entryLedger: b2.entryLedger },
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
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
