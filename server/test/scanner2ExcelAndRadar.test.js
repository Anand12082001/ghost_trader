import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { createApp } from '../src/app.js';
import { createSessionStore } from '../src/services/sessionStore.js';
import {
  buildXlsxBuffer,
  getScanner2MasterExcelExport,
  listScanner2DailyExports,
  recordAndSaveScanner2DailyExcel,
} from '../src/services/scanner2ExcelService.js';
import {
  run4h1hSupertrendScanner,
  runNifty50SupertrendScanner,
} from '../src/services/scannerService.js';
import { calcSupertrendSeries } from '../src/services/technicalIndicators.js';

function buildBullishBars({
  startSec = 1764000000,
  stepSec = 3600,
  basePrice = 1000,
  touchEarlierCount = 0,
  touchLatest = false,
}) {
  const candles = [];
  for (let i = 0; i < 14; i += 1) {
    const t = startSec + i * stepSec;
    const c = Number((basePrice - i * 0.4).toFixed(2));
    candles.push([t, c + 1, c + 3, c - 3, c, 15000]);
  }
  for (let i = 14; i < 34; i += 1) {
    const t = startSec + i * stepSec;
    const c = Number((basePrice - 5 + (i - 13) * 4.2).toFixed(2));
    candles.push([t, c - 2, c + 2.5, c - 2.5, c, 22000]);
  }

  const st = calcSupertrendSeries(candles, 10, 3);
  assert.equal(st.trend, 1);

  for (let k = 0; k < touchEarlierCount; k += 1) {
    const idx = candles.length - 4 - k;
    const prevSupport = st.series[idx - 1].supertrend;
    const prevClose = candles[idx - 1][4];
    candles[idx][1] = prevClose;
    candles[idx][2] = prevClose;
    candles[idx][3] = Number((prevSupport * 1.0005).toFixed(2));
    candles[idx][4] = Number((prevSupport * 1.015).toFixed(2));
  }

  if (touchLatest) {
    const lastIdx = candles.length - 1;
    const stAfter = calcSupertrendSeries(candles, 10, 3);
    const prevSupport = stAfter.series[lastIdx - 1].supertrend;
    const prevClose = candles[lastIdx - 1][4];
    candles[lastIdx][1] = prevClose;
    candles[lastIdx][2] = prevClose;
    candles[lastIdx][3] = Number((prevSupport * 1.0005).toFixed(2));
    candles[lastIdx][4] = Number((prevSupport * 1.01).toFixed(2));
  }

  return { candles, st: calcSupertrendSeries(candles, 10, 3) };
}

function readZipEntryNamesAndContent(buf) {
  // Parse ZIP local file headers to verify genuine DEFLATE/OpenXML `.xlsx` structure
  const entries = {};
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    entries[name] = zlib.inflateRawSync(compData).toString('utf8');
    offset = dataStart + compSize;
  }
  return entries;
}

test('Scanner 2 auto-saves dated daily Excel (.xlsx) end-to-end and Scanner 1 & 2 emit Radar 1st-touch alerts only', async () => {
  const bull4h = buildBullishBars({ startSec: 1763600000, stepSec: 14400, basePrice: 1200 });
  const firstTouch1h = buildBullishBars({
    startSec: 1764000000,
    stepSec: 3600,
    basePrice: 1200,
    touchEarlierCount: 0,
    touchLatest: true,
  });
  const repeatTouch1h = buildBullishBars({
    startSec: 1764000000,
    stepSec: 3600,
    basePrice: 1200,
    touchEarlierCount: 2,
    touchLatest: true,
  });
  const firstTouch15m = buildBullishBars({
    startSec: 1764060000,
    stepSec: 900,
    basePrice: 1200,
    touchEarlierCount: 0,
    touchLatest: true,
  });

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
    const is15m = str.includes('interval=15m');
    if (str.includes('FIRST_TOUCH_EQ')) {
      const c = is4h ? bull4h.candles : is15m ? firstTouch15m.candles : firstTouch1h.candles;
      return new Response(JSON.stringify(toYahoo(c, c[c.length - 1][4])), { status: 200 });
    }
    if (str.includes('REPEAT_TOUCH_EQ')) {
      const c = is4h ? bull4h.candles : is15m ? firstTouch15m.candles : repeatTouch1h.candles;
      return new Response(JSON.stringify(toYahoo(c, c[c.length - 1][4])), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-s2-excel-radar-'));
  try {
    const scanner4hFile = path.join(tmpDir, 'scanner-nifty50-4h-1h.json');
    const scanner1hFile = path.join(tmpDir, 'scanner-nifty50.json');

    // 1) Run Scanner 1 (1H->15m) & verify 1st-touch Radar alert
    const res1 = await runNifty50SupertrendScanner({
      preset: '1h_15m',
      force: true,
      includeMcx: false,
      symbols: ['FIRST_TOUCH_EQ'],
      fetchImpl: mockFetch,
      scannerFile: scanner1hFile,
      isMarketOpenFn: () => true,
    });
    assert.equal(res1.finalMatches.length, 1);
    assert.equal(res1.finalMatches[0].isFirstTouchAfterSignal, true);
    assert.equal(res1.radarFirstTouchAlerts.length, 1);
    assert.equal(res1.radarFirstTouchAlerts[0].kind, 'SCANNER_FIRST_TOUCH');
    assert.equal(res1.radarFirstTouchAlerts[0].preset, '1h_15m');

    // 2) Run Scanner 2 (4H->1H) & verify 1st-touch Radar excludes multi-touch repeats AND auto-writes daily dated .xlsx
    const res2 = await run4h1hSupertrendScanner({
      force: true,
      includeMcx: false,
      symbols: ['FIRST_TOUCH_EQ', 'REPEAT_TOUCH_EQ'],
      fetchImpl: mockFetch,
      scannerFile: scanner4hFile,
      isMarketOpenFn: () => true,
    });

    assert.equal(res2.finalMatches.length, 2);
    // Only FIRST_TOUCH_EQ touched for the 1st time after flip; REPEAT_TOUCH_EQ has priorTouchCount >= 2!
    assert.equal(res2.radarFirstTouchAlerts.length, 1);
    assert.equal(res2.radarFirstTouchAlerts[0].symbol, 'FIRST_TOUCH_EQ');
    assert.equal(res2.radarFirstTouchAlerts[0].preset, '4h_1h');

    // Daily Excel file created automatically on disk with today's IST date
    assert.ok(res2.dailyExcelExport);
    assert.equal(res2.dailyExcelExport.diskSaved, true);
    assert.equal(res2.dailyExcelExport.scripsCount, 2);
    assert.match(res2.dailyExcelExport.fileName, /^scanner2-4h-1h-\d{4}-\d{2}-\d{2}\.xlsx$/);

    const xlsxDiskBytes = await fs.readFile(res2.dailyExcelExport.xlsxPath);
    assert.equal(xlsxDiskBytes.subarray(0, 2).toString('utf8'), 'PK');
    const zipContents = readZipEntryNamesAndContent(xlsxDiskBytes);
    assert.ok(zipContents['[Content_Types].xml']);
    assert.ok(zipContents['xl/workbook.xml']);
    assert.ok(zipContents['xl/worksheets/sheet1.xml']);
    assert.ok(zipContents['xl/worksheets/sheet2.xml']);

    const sheet1Xml = zipContents['xl/worksheets/sheet1.xml'];
    assert.ok(sheet1Xml.includes('FIRST_TOUCH_EQ'));
    assert.ok(sheet1Xml.includes('REPEAT_TOUCH_EQ'));
    assert.ok(sheet1Xml.includes('4H Supertrend Level'));
    assert.ok(sheet1Xml.includes('1H SMC Summary'));
    assert.ok(sheet1Xml.includes('Stop Loss 0.5% (INR)'));

    const listed = await listScanner2DailyExports({
      dataDir: tmpDir,
      exportsDir: path.join(tmpDir, 'exports'),
    });
    assert.equal(listed.dates.length, 1);
    assert.equal(listed.dates[0].scripsCount, 2);

    // 3) Verify HTTP routes GET /api/scanner/4h-1h/daily-logs & GET /api/scanner/4h-1h/excel
    const app = createApp({
      store: createSessionStore(),
      enforceClientAuth: false,
      fetchImpl: mockFetch,
      sheetOptions: {
        scannerSymbols: ['FIRST_TOUCH_EQ'],
        scanner4h1hFile: scanner4hFile,
      },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    try {
      const logsJson = await fetch(`http://127.0.0.1:${port}/api/scanner/4h-1h/daily-logs`).then((r) =>
        r.json()
      );
      assert.equal(logsJson.ok, true);
      assert.equal(logsJson.dates.length, 1);

      const excelRes = await fetch(
        `http://127.0.0.1:${port}/api/scanner/4h-1h/excel?date=${encodeURIComponent(
          res2.dailyExcelExport.dateKey
        )}`
      );
      assert.equal(excelRes.status, 200);
      assert.equal(
        excelRes.headers.get('content-type'),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      assert.ok(excelRes.headers.get('content-disposition').includes(res2.dailyExcelExport.fileName));
      const downloadedBuf = Buffer.from(await excelRes.arrayBuffer());
      assert.equal(downloadedBuf.subarray(0, 2).toString('utf8'), 'PK');

      // 4) Seed a second day's Scanner 2 dataset and verify single combined Master Excel (.xlsx) across both days
      const nextDateKey = '2026-12-99';
      await recordAndSaveScanner2DailyExcel({
        payload: {
          ...res2,
          dateKey: nextDateKey,
          scannedAtIst: '99 Dec, 02:30 pm IST',
          finalMatches: [
            {
              ...res2.finalMatches[0],
              symbol: 'NEXT_DAY_SCRIP',
              label: 'Next Day Test Scrip',
            },
          ],
          monitoredTrades: [],
        },
        dataDir: tmpDir,
        exportsDir: path.join(tmpDir, 'exports'),
      });

      const masterExport = await getScanner2MasterExcelExport({
        dataDir: tmpDir,
        exportsDir: path.join(tmpDir, 'exports'),
      });
      assert.equal(masterExport.fileName, 'scanner2-4h-1h-master.xlsx');
      assert.equal(masterExport.datesCount, 2);
      assert.equal(masterExport.totalScripsCount, 3);

      const masterZip = readZipEntryNamesAndContent(masterExport.buffer);
      assert.ok(masterZip['xl/workbook.xml'].includes('All_Dates_Combined'));
      assert.ok(masterZip['xl/workbook.xml'].includes('Daily_Overview'));
      assert.ok(masterZip['xl/workbook.xml'].includes('All_Hit_Monitors'));
      assert.ok(masterZip['xl/workbook.xml'].includes(res2.dailyExcelExport.dateKey));
      assert.ok(masterZip['xl/workbook.xml'].includes(nextDateKey));

      const combinedSheet = masterZip['xl/worksheets/sheet1.xml'];
      assert.ok(combinedSheet.includes('FIRST_TOUCH_EQ'));
      assert.ok(combinedSheet.includes('REPEAT_TOUCH_EQ'));
      assert.ok(combinedSheet.includes('NEXT_DAY_SCRIP'));

      for (const masterUrl of [
        `http://127.0.0.1:${port}/api/scanner/4h-1h/excel?mode=master`,
        `http://127.0.0.1:${port}/api/scanner/4h-1h/excel/master`,
      ]) {
        const mRes = await fetch(masterUrl);
        assert.equal(mRes.status, 200);
        assert.ok(mRes.headers.get('content-disposition').includes('scanner2-4h-1h-master.xlsx'));
        const mBuf = Buffer.from(await mRes.arrayBuffer());
        assert.equal(mBuf.subarray(0, 2).toString('utf8'), 'PK');
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildXlsxBuffer creates valid OpenXML ZIP even on empty rows', () => {
  const buf = buildXlsxBuffer([{ name: 'Empty', columns: [{ key: 'a', header: 'Col A' }], rows: [] }]);
  const entries = readZipEntryNamesAndContent(buf);
  assert.ok(entries['xl/worksheets/sheet1.xml'].includes('Col A'));
});

