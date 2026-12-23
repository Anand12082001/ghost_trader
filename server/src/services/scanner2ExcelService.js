import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { config } from '../config/env.js';
import { getIstClock } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';

export const DEFAULT_SCANNER2_EXPORTS_DIR = path.join(config.dataDir, 'exports');
export const DEFAULT_SCANNER2_DAILY_INDEX_FILE = path.join(
  config.dataDir,
  'scanner2-4h-1h-daily-index.json'
);
export const DEFAULT_SCANNER3_DAILY_INDEX_FILE = path.join(
  config.dataDir,
  'scanner3-1d-4h-daily-index.json'
);

export function getScannerExcelPresetConfig(preset = '4h_1h') {
  const clean = String(preset || '4h_1h').trim().toLowerCase();
  if (clean === '1d_4h' || clean === '1d-4h' || clean === 'scanner3') {
    return {
      preset: '1d_4h',
      filePrefix: 'scanner3-1d-4h',
      sheetPrefix: 'Scanner3',
      masterFileName: SCANNER3_MASTER_FILENAME,
      rule1Label: '1D',
      rule2Label: '4H',
    };
  }
  return {
    preset: '4h_1h',
    filePrefix: 'scanner2-4h-1h',
    sheetPrefix: 'Scanner2',
    masterFileName: SCANNER2_MASTER_FILENAME,
    rule1Label: '4H',
    rule2Label: '1H',
  };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(val) {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function toColLetters(colIndexZeroBased) {
  let n = colIndexZeroBased + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildWorksheetXml({ columns, rows }) {
  const colDefs = columns
    .map((col, idx) => {
      const width = Math.max(10, Math.min(48, Number(col.width || 16)));
      return `<col min="${idx + 1}" max="${idx + 1}" width="${width}" customWidth="1"/>`;
    })
    .join('');

  const headerCells = columns
    .map((col, cIdx) => {
      const ref = `${toColLetters(cIdx)}1`;
      return `<c r="${ref}" t="inlineStr" s="1"><is><t>${escapeXml(col.header)}</t></is></c>`;
    })
    .join('');

  const dataRowsXml = rows
    .map((row, rIdx) => {
      const excelRowNum = rIdx + 2;
      const cells = columns
        .map((col, cIdx) => {
          const ref = `${toColLetters(cIdx)}${excelRowNum}`;
          const raw = typeof col.value === 'function' ? col.value(row) : row?.[col.key];
          if (raw === null || raw === undefined || raw === '') {
            return `<c r="${ref}" t="inlineStr"><is><t></t></is></c>`;
          }
          if (typeof raw === 'number' && Number.isFinite(raw)) {
            return `<c r="${ref}" s="2"><v>${raw}</v></c>`;
          }
          if (typeof raw === 'boolean') {
            return `<c r="${ref}" t="inlineStr"><is><t>${raw ? 'YES' : 'NO'}</t></is></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(raw))}</t></is></c>`;
        })
        .join('');
      return `<row r="${excelRowNum}">${cells}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>${colDefs}</cols>
  <sheetData>
    <row r="1" ht="24" customHeight="1">${headerCells}</row>
    ${dataRowsXml}
  </sheetData>
</worksheet>`;
}

/**
 * Generates a valid multi-sheet OpenXML `.xlsx` binary Buffer using built-in zlib DEFLATE.
 */
export function buildXlsxBuffer(sheets = []) {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: 'Sheet1', columns: [], rows: [] }];

  const contentTypesOverrides = safeSheets
    .map(
      (_s, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${contentTypesOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookSheetsXml = safeSheets
    .map((s, idx) => {
      const cleanName = escapeXml(String(s.name || `Sheet${idx + 1}`).replace(/[\\/*?:[\]]/g, '').slice(0, 31));
      return `<sheet name="${cleanName}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`;
    })
    .join('');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheetsXml}</sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${safeSheets
    .map(
      (_s, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )
    .join('')}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><color theme="1"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  </cellXfs>
</styleSheet>`;

  const entries = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    ...safeSheets.map((s, idx) => ({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      data: Buffer.from(buildWorksheetXml(s), 'utf8'),
    })),
  ];

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const fileNameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const sum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(fileNameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(sum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(fileNameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, fileNameBuf, compressed);
    centralParts.push(centralHeader, fileNameBuf);
    offset += localHeader.length + fileNameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

export function buildScannerExcelColumns(rule1Label = '4H', rule2Label = '1H') {
  return [
    { key: 'dateKey', header: 'Date (IST)', width: 12 },
    { key: 'symbol', header: 'Symbol', width: 14 },
    { key: 'label', header: 'Instrument Name', width: 22 },
    { key: 'exchange', header: 'Exchange', width: 10 },
    { key: 'assetClass', header: 'Asset Class', width: 16 },
    { key: 'sector', header: 'Sector', width: 18 },
    { key: 'signal', header: 'Signal', width: 10 },
    { key: 'priceCurrency', header: 'Currency', width: 10 },
    { key: 'feedSource', header: 'Data Feed', width: 16 },
    { key: 'ltp', header: 'LTP (INR)', width: 12 },
    { key: 'dayChangePct', header: 'Day Change %', width: 13 },
    { key: 'rule1Timeframe', header: 'Rule 1 TF', width: 11 },
    { key: 'signalRule1', header: `${rule1Label} Signal`, width: 11 },
    { key: 'supertrendRule1', header: `${rule1Label} Supertrend Level`, width: 18 },
    { key: 'flipTimeRule1Ist', header: `${rule1Label} Flip Time (IST)`, width: 20 },
    { key: 'barsInTrendRule1', header: `${rule1Label} Bars In Trend`, width: 15 },
    { key: 'closeRule1', header: `${rule1Label} Close`, width: 12 },
    { key: 'rule2Timeframe', header: 'Rule 2 TF', width: 11 },
    { key: 'signalRule2', header: `${rule2Label} Signal`, width: 11 },
    { key: 'supertrendRule2', header: `${rule2Label} Supertrend Level`, width: 18 },
    { key: 'flipTimeRule2Ist', header: `${rule2Label} Flip Time (IST)`, width: 20 },
    { key: 'barsInTrendRule2', header: `${rule2Label} Bars In Trend`, width: 15 },
    { key: 'closeRule2', header: `${rule2Label} Close`, width: 12 },
    { key: 'supportOrResistanceType', header: 'Rule 3 S/R Type', width: 16 },
    { key: 'supportOrResistanceLabel', header: 'Rule 3 S/R Label', width: 24 },
    { key: 'rule3Passed', header: 'Rule 3 Passed', width: 13 },
    { key: 'touchingNow', header: 'Touching Now', width: 13 },
    { key: 'touchedToday', header: 'Touched Today', width: 14 },
    { key: 'touchCountToday', header: 'Today Touch Count', width: 16 },
    { key: 'touchedTodayTimeIst', header: 'Today Touch Time (IST)', width: 22 },
    { key: 'isFirstTouchAfterSignal', header: '1st Touch After Signal', width: 20 },
    { key: 'touchedSinceFlip', header: 'Touched Since Flip', width: 16 },
    { key: 'exactTouch', header: 'Exact Touch', width: 12 },
    { key: 'touchCount', header: 'Total Touch Count', width: 16 },
    { key: 'priorTouchCount', header: 'Touched Before Count', width: 18 },
    { key: 'liveDistancePct', header: 'Live Gap %', width: 12 },
    { key: 'flipStartLevelRule2', header: `${rule2Label} Flip Start ST Level`, width: 19 },
    { key: 'lastTouchTimeIst', header: 'Last Touch Time (IST)', width: 22 },
    { key: 'lastTouchPrice', header: 'Last Touch Price', width: 15 },
    { key: 'lastTouchStLevel', header: 'Last Touch ST Level', width: 17 },
    { key: 'lastTouchDistancePct', header: 'Last Touch Gap %', width: 15 },
    { key: 'priorTouchesTimeline', header: 'Prior Touches Timeline', width: 34 },
    { key: 'entryPrice', header: 'Entry Price (INR)', width: 16 },
    { key: 'stopLoss', header: 'Stop Loss 0.5% (INR)', width: 18 },
    { key: 'target', header: 'Target 1.0% (INR)', width: 17 },
    { key: 'riskRewardRatio', header: 'Risk:Reward', width: 12 },
    { key: 'tradeStatus', header: 'Monitor Status', width: 15 },
    { key: 'currentLtp', header: 'Monitor LTP (INR)', width: 16 },
    { key: 'pnlPct', header: 'Monitor PnL %', width: 14 },
    { key: 'enteredAtIst', header: 'Monitor Entered (IST)', width: 20 },
    { key: 'exitPrice', header: 'Exit Price (INR)', width: 15 },
    { key: 'exitTimeIst', header: 'Exit Time (IST)', width: 20 },
    { key: 'popPct', header: 'POP %', width: 10 },
    { key: 'popSampleSize', header: 'POP Samples', width: 12 },
    { key: 'popWins', header: 'POP Wins', width: 10 },
    { key: 'popLosses', header: 'POP Losses', width: 11 },
    { key: 'popExpectancyPct', header: 'POP Expectancy %', width: 16 },
    { key: 'popTimeframe', header: 'POP Backtest TF', width: 15 },
    { key: 'smcAvailable', header: '1H SMC Available', width: 15 },
    { key: 'smcSignal', header: '1H SMC Signal', width: 15 },
    { key: 'smcBias', header: '1H SMC Bias', width: 13 },
    { key: 'smcScore', header: '1H SMC Score', width: 13 },
    { key: 'smcConfluence', header: '1H SMC Confluence', width: 17 },
    { key: 'smcStructureEvent', header: '1H SMC Structure', width: 18 },
    { key: 'smcIntradayTrend', header: '1H SMC Trend', width: 14 },
    { key: 'smcHtfTrend', header: '1H SMC HTF Trend', width: 16 },
    { key: 'smcZone', header: '1H SMC Zone', width: 14 },
    { key: 'smcRangePosPct', header: '1H SMC Range %', width: 15 },
    { key: 'smcRangeLow', header: '1H SMC Range Low', width: 16 },
    { key: 'smcEquilibrium', header: '1H SMC Equilibrium', width: 16 },
    { key: 'smcRangeHigh', header: '1H SMC Range High', width: 16 },
    { key: 'smcOrderBlock', header: '1H SMC Order Block', width: 28 },
    { key: 'smcFvg', header: '1H SMC FVG', width: 26 },
    { key: 'smcLiquidity', header: '1H SMC Liquidity', width: 26 },
    { key: 'smcSummary', header: '1H SMC Summary', width: 42 },
    { key: 'firstCapturedAtIst', header: 'First Captured Today (IST)', width: 22 },
    { key: 'lastUpdatedAtIst', header: 'Last Updated (IST)', width: 22 },
    { key: 'appearancesCount', header: 'Scans Captured', width: 14 },
  ];
}

const SCANNER2_FINAL_COLUMNS = buildScannerExcelColumns('4H', '1H');

const MONITOR_COLUMNS = [
  { key: 'dateKey', header: 'Date (IST)', width: 12 },
  { key: 'symbol', header: 'Symbol', width: 14 },
  { key: 'exchange', header: 'Exchange', width: 10 },
  { key: 'signal', header: 'Signal', width: 10 },
  { key: 'status', header: 'Trade Status', width: 14 },
  { key: 'entryPrice', header: 'Entry (INR)', width: 14 },
  { key: 'stopLoss', header: 'SL 0.5% (INR)', width: 14 },
  { key: 'target', header: 'Target 1.0% (INR)', width: 15 },
  { key: 'currentLtp', header: 'Latest LTP (INR)', width: 15 },
  { key: 'exitPrice', header: 'Exit Price (INR)', width: 15 },
  { key: 'pnlPct', header: 'PnL %', width: 12 },
  { key: 'popPct', header: 'POP %', width: 10 },
  { key: 'smcSignal', header: '1H SMC', width: 14 },
  { key: 'enteredAtIst', header: 'Entered Time (IST)', width: 20 },
  { key: 'exitTimeIst', header: 'Exit Time (IST)', width: 20 },
];

export function flattenScanner2EndToEndRecord(item = {}, dateKey = '', scanTimeIst = '', prevRecord = null) {
  const smc = item.smc || {};
  const pop = item.pop || {};
  const trade = item.tradePlan || {};
  const lastTouch = item.lastTouch || {};
  const priorTimeline = Array.isArray(item.priorTouches)
    ? item.priorTouches
        .map((t) => `${t.timeIst || ''} @ ${t.touchPrice ?? ''} (${t.distancePct ?? ''}% gap)`)
        .join(' | ')
    : '';

  const formatOb = (ob) => {
    if (!ob) return '';
    if (typeof ob === 'string') return ob;
    const parts = [ob.type, ob.range || (ob.low != null && ob.high != null ? `${ob.low}-${ob.high}` : ''), ob.mitigated ? 'Mitigated' : 'Active'];
    return parts.filter(Boolean).join(' · ');
  };

  return {
    recordKey: `${item.exchange || 'NSE'}:${item.symbol}:${item.signal}`,
    dateKey: dateKey || item.dateKey || '',
    symbol: item.symbol || '',
    label: item.label || item.symbol || '',
    exchange: item.exchange || 'NSE',
    assetClass: item.assetClass || '',
    sector: item.sector || '',
    signal: item.signal || '',
    priceCurrency: item.priceCurrency || 'INR',
    feedSource: item.feedSource || '',
    ltp: item.ltp ?? null,
    dayChangePct: item.dayChangePct ?? null,
    rule1Timeframe: item.rule1Timeframe || '4H',
    signalRule1: item.signalRule1 || item.signal1d || item.signal4h || '',
    supertrendRule1: item.supertrendRule1 ?? item.supertrend1d ?? item.supertrend4h ?? null,
    flipTimeRule1Ist: item.flipTimeRule1Ist || item.flipTime1dIst || item.flipTime4hIst || '',
    barsInTrendRule1: item.barsInTrendRule1 ?? item.barsInTrend1d ?? item.barsInTrend4h ?? null,
    closeRule1: item.closeRule1 ?? item.close1d ?? item.close4h ?? null,
    rule2Timeframe: item.rule2Timeframe || '1H',
    signalRule2: item.signalRule2 || item.signal4h || item.signal1h || '',
    supertrendRule2: item.supertrendRule2 ?? item.supertrend4h ?? item.supertrend1h ?? null,
    flipTimeRule2Ist: item.flipTimeRule2Ist || item.flipTime4hIst || item.flipTime1hIst || '',
    barsInTrendRule2: item.barsInTrendRule2 ?? item.barsInTrend4h ?? item.barsInTrend1h ?? null,
    closeRule2: item.closeRule2 ?? item.close4h ?? item.close1h ?? null,
    supportOrResistanceType: item.supportOrResistanceType || '',
    supportOrResistanceLabel: item.supportOrResistanceLabel || '',
    rule3Passed: Boolean(item.rule3Passed),
    touchingNow: Boolean(item.touchingNow),
    touchedToday: Boolean(item.touchedToday),
    touchCountToday: item.touchCountToday ?? 0,
    touchedTodayTimeIst: item.touchedTodayTimeIst || '',
    isFirstTouchAfterSignal: Boolean(item.isFirstTouchAfterSignal),
    touchedSinceFlip: Boolean(item.touchedSinceFlip),
    exactTouch: Boolean(item.exactTouch),
    touchCount: item.touchCount ?? 0,
    priorTouchCount: item.priorTouchCount ?? 0,
    liveDistancePct: item.liveDistancePct ?? null,
    flipStartLevelRule2: item.flipStartLevelRule2 ?? item.flipStartLevel15m ?? null,
    lastTouchTimeIst: lastTouch.timeIst || '',
    lastTouchPrice: lastTouch.touchPrice ?? null,
    lastTouchStLevel: lastTouch.supertrendAtTouch ?? null,
    lastTouchDistancePct: lastTouch.distancePct ?? null,
    priorTouchesTimeline: priorTimeline,
    entryPrice: trade.entryPrice ?? item.ltp ?? null,
    stopLoss: trade.stopLoss ?? null,
    target: trade.target ?? null,
    riskRewardRatio: trade.riskRewardRatio ?? 2,
    tradeStatus: trade.status || 'ACTIVE',
    currentLtp: trade.currentLtp ?? item.ltp ?? null,
    pnlPct: trade.pnlPct ?? 0,
    enteredAtIst: trade.enteredAtIst || scanTimeIst || '',
    exitPrice: trade.exitPrice ?? null,
    exitTimeIst: trade.exitTimeIst || '',
    popPct: pop.popPct ?? null,
    popSampleSize: pop.sampleSize ?? null,
    popWins: pop.wins ?? null,
    popLosses: pop.losses ?? null,
    popExpectancyPct: pop.expectancyPct ?? null,
    popTimeframe: pop.timeframe || '',
    smcAvailable: Boolean(smc.available),
    smcSignal: smc.signal || '',
    smcBias: smc.bias || '',
    smcScore: smc.score ?? null,
    smcConfluence: smc.confluenceWithTrade || '',
    smcStructureEvent: smc.structureEvent || '',
    smcIntradayTrend: smc.intradayTrend || '',
    smcHtfTrend: smc.htfTrend || '',
    smcZone: smc.zone || '',
    smcRangePosPct: smc.rangePositionPct ?? null,
    smcRangeLow: smc.rangeLow ?? null,
    smcEquilibrium: smc.equilibrium ?? null,
    smcRangeHigh: smc.rangeHigh ?? null,
    smcOrderBlock: formatOb(smc.orderBlock),
    smcFvg: formatOb(smc.fvg),
    smcLiquidity: typeof smc.liquidity === 'string' ? smc.liquidity : formatOb(smc.liquidity),
    smcSummary: smc.summary || '',
    firstCapturedAtIst: prevRecord?.firstCapturedAtIst || scanTimeIst || trade.enteredAtIst || '',
    lastUpdatedAtIst: scanTimeIst || prevRecord?.lastUpdatedAtIst || '',
    appearancesCount: Number(prevRecord?.appearancesCount || 0) + 1,
  };
}

export function getScanner2DailyDocPaths({
  dateKey,
  preset = '4h_1h',
  dataDir = config.dataDir,
  exportsDir = path.join(dataDir, 'exports'),
}) {
  const cfg = getScannerExcelPresetConfig(preset);
  const cleanDate = String(dateKey || getIstClock().dateKey).replace(/[^0-9-]/g, '');
  const fileName = `${cfg.filePrefix}-${cleanDate}.xlsx`;
  return {
    preset: cfg.preset,
    sheetPrefix: cfg.sheetPrefix,
    masterFileName: cfg.masterFileName,
    rule1Label: cfg.rule1Label,
    rule2Label: cfg.rule2Label,
    dateKey: cleanDate,
    fileName,
    xlsxPath: path.join(exportsDir, fileName),
    dailyJsonPath: path.join(dataDir, `${cfg.filePrefix}-daily-${cleanDate}.json`),
    dailyDocKey: `${cfg.filePrefix}-daily-${cleanDate}`,
    indexPath: path.join(dataDir, `${cfg.filePrefix}-daily-index.json`),
    indexDocKey: `${cfg.filePrefix}-daily-index`,
  };
}

export const SCANNER2_MASTER_FILENAME = 'scanner2-4h-1h-master.xlsx';
export const SCANNER3_MASTER_FILENAME = 'scanner3-1d-4h-master.xlsx';

const DAILY_OVERVIEW_COLUMNS = [
  { key: 'dateKey', header: 'Date (IST)', width: 13 },
  { key: 'scripsCount', header: 'Scrips Captured', width: 16 },
  { key: 'firstTouchCount', header: '1st Touch Count', width: 16 },
  { key: 'targetHitCount', header: 'Target Hits', width: 13 },
  { key: 'slHitCount', header: 'SL Hits', width: 11 },
  { key: 'activeCount', header: 'Active', width: 11 },
  { key: 'winRatePct', header: 'Realized Win Rate %', width: 19 },
  { key: 'updatedAtIst', header: 'Last Updated (IST)', width: 22 },
  { key: 'fileName', header: 'Dated File Name', width: 32 },
];

export function buildScanner2DailyWorkbookBuffer(dailyLedger = {}) {
  const cfg = getScannerExcelPresetConfig(dailyLedger.preset || '4h_1h');
  const columns =
    cfg.preset === '4h_1h'
      ? SCANNER2_FINAL_COLUMNS
      : buildScannerExcelColumns(cfg.rule1Label, cfg.rule2Label);
  const records = Object.values(dailyLedger.recordsByKey || {}).sort((a, b) =>
    String(a.symbol || '').localeCompare(String(b.symbol || ''))
  );
  const monitors = Array.isArray(dailyLedger.monitoredTrades) ? dailyLedger.monitoredTrades : [];
  const monitorRows = monitors.map((m) => ({
    dateKey: dailyLedger.dateKey || '',
    ...m,
  }));

  return buildXlsxBuffer([
    {
      name: `${cfg.sheetPrefix}_${dailyLedger.dateKey || 'Daily'}`,
      columns,
      rows: records,
    },
    {
      name: 'Hit_Monitor_Summary',
      columns: MONITOR_COLUMNS,
      rows: monitorRows,
    },
  ]);
}

/**
 * Combines all archived daily Scanner 2 / Scanner 3 datasets into one single Master `.xlsx` workbook
 * containing:
 *   1) `All_Dates_Combined` (unified end-to-end table across all dates)
 *   2) `Daily_Overview` (day-wise summary counts & win rate)
 *   3) `All_Hit_Monitors` (unified SL/Target monitor across all dates)
 *   4) Per-date sheets (up to last 25 dates)
 */
export function buildScanner2MasterWorkbookBuffer(dailyDocs = [], options = {}) {
  const orderedDocs = [...dailyDocs]
    .filter((d) => d && d.dateKey)
    .sort((a, b) => String(b.dateKey).localeCompare(String(a.dateKey)));

  const cfg = getScannerExcelPresetConfig(options.preset || orderedDocs[0]?.preset || '4h_1h');
  const columns =
    cfg.preset === '4h_1h'
      ? SCANNER2_FINAL_COLUMNS
      : buildScannerExcelColumns(cfg.rule1Label, cfg.rule2Label);

  const combinedRows = [];
  const overviewRows = [];
  const combinedMonitors = [];
  const perDateSheets = [];

  for (const doc of orderedDocs) {
    const records = Object.values(doc.recordsByKey || {}).sort((a, b) =>
      String(a.symbol || '').localeCompare(String(b.symbol || ''))
    );
    const monitors = Array.isArray(doc.monitoredTrades) ? doc.monitoredTrades : [];
    const targetHitCount = monitors.filter((m) => m.status === 'TARGET_HIT').length;
    const slHitCount = monitors.filter((m) => m.status === 'SL_HIT').length;
    const resolved = targetHitCount + slHitCount;

    for (const r of records) {
      combinedRows.push({
        ...r,
        dateKey: r.dateKey || doc.dateKey,
      });
    }

    for (const m of monitors) {
      combinedMonitors.push({
        dateKey: doc.dateKey,
        ...m,
      });
    }

    overviewRows.push({
      dateKey: doc.dateKey,
      scripsCount: records.length,
      firstTouchCount: records.filter((r) => r.isFirstTouchAfterSignal).length,
      targetHitCount,
      slHitCount,
      activeCount: monitors.filter((m) => m.status === 'ACTIVE').length,
      winRatePct: resolved > 0 ? Number(((targetHitCount / resolved) * 100).toFixed(2)) : null,
      updatedAtIst: doc.updatedAtIst || '',
      fileName: doc.fileName || `${cfg.filePrefix}-${doc.dateKey}.xlsx`,
    });

    if (perDateSheets.length < 25) {
      perDateSheets.push({
        name: String(doc.dateKey),
        columns,
        rows: records,
      });
    }
  }

  return buildXlsxBuffer([
    {
      name: 'All_Dates_Combined',
      columns,
      rows: combinedRows,
    },
    {
      name: 'Daily_Overview',
      columns: DAILY_OVERVIEW_COLUMNS,
      rows: overviewRows,
    },
    {
      name: 'All_Hit_Monitors',
      columns: MONITOR_COLUMNS,
      rows: combinedMonitors,
    },
    ...perDateSheets,
  ]);
}

async function loadAllScanner2DailyDocs({
  dates = [],
  preset = '4h_1h',
  dataDir = config.dataDir,
  exportsDir = path.join(dataDir, 'exports'),
  storeImpl = mongoStore,
}) {
  const uniqueDates = Array.from(
    new Set(
      (Array.isArray(dates) ? dates : [])
        .map((d) => (typeof d === 'string' ? d : d?.dateKey))
        .filter(Boolean)
    )
  ).sort((a, b) => b.localeCompare(a));

  const docs = [];
  for (const dk of uniqueDates) {
    const p = getScanner2DailyDocPaths({ dateKey: dk, preset, dataDir, exportsDir });
    try {
      const doc = await storeImpl.readJsonWithFallback(p.dailyJsonPath, p.dailyDocKey);
      if (doc) docs.push(doc);
    } catch {
      // Skip missing/unreadable daily file gracefully
    }
  }
  return docs;
}

/**
 * Collects end-to-end Scanner 2 (4H -> 1H) or Scanner 3 (1D -> 4H) final Rule 3 filtered scrips
 * for the trading date, keeps historical intraday captures merged with latest Hit Monitor
 * SL/Target statuses, and saves a dated `.xlsx` file + MongoDB daily state
 * + updates the single combined Master `.xlsx` file for that scanner.
 */
export async function recordAndSaveScanner2DailyExcel({
  payload,
  dataDir = config.dataDir,
  exportsDir = path.join(dataDir, 'exports'),
  storeImpl = mongoStore,
} = {}) {
  if (!payload || (payload.preset && payload.preset !== '4h_1h' && payload.preset !== '1d_4h')) {
    return null;
  }

  const cfg = getScannerExcelPresetConfig(payload.preset || '4h_1h');
  const dateKey = payload.dateKey || getIstClock().dateKey;
  const scanTimeIst = payload.scannedAtIst || '';
  const paths = getScanner2DailyDocPaths({ dateKey, preset: cfg.preset, dataDir, exportsDir });

  let existing = null;
  try {
    existing = await storeImpl.readJsonWithFallback(paths.dailyJsonPath, paths.dailyDocKey);
  } catch {
    existing = null;
  }

  const recordsByKey = { ...(existing?.recordsByKey || {}) };

  for (const item of Array.isArray(payload.finalMatches) ? payload.finalMatches : []) {
    const key = `${item.exchange || 'NSE'}:${item.symbol}:${item.signal}`;
    recordsByKey[key] = flattenScanner2EndToEndRecord(item, dateKey, scanTimeIst, recordsByKey[key]);
  }

  // Continuously update daily Excel rows with live/final SL & Target hit monitor statuses
  const monitoredList = Array.isArray(payload.monitoredTrades) ? payload.monitoredTrades : [];
  for (const mon of monitoredList) {
    const existingRec = recordsByKey[mon.tradeKey];
    if (existingRec) {
      recordsByKey[mon.tradeKey] = {
        ...existingRec,
        tradeStatus: mon.status || existingRec.tradeStatus,
        currentLtp: mon.currentLtp ?? existingRec.currentLtp,
        pnlPct: mon.pnlPct ?? existingRec.pnlPct,
        exitPrice: mon.exitPrice ?? existingRec.exitPrice,
        exitTimeIst: mon.exitTimeIst ?? existingRec.exitTimeIst,
        lastUpdatedAtIst: scanTimeIst || existingRec.lastUpdatedAtIst,
      };
    }
  }

  const finalList = Object.values(recordsByKey);
  const dailyDoc = {
    schemaVersion: 1,
    preset: cfg.preset,
    dateKey,
    fileName: paths.fileName,
    xlsxPath: paths.xlsxPath,
    updatedAt: payload.scannedAt || new Date().toISOString(),
    updatedAtIst: scanTimeIst,
    scripsCount: finalList.length,
    firstTouchCount: finalList.filter((r) => r.isFirstTouchAfterSignal).length,
    targetHitCount: monitoredList.filter((m) => m.status === 'TARGET_HIT').length,
    slHitCount: monitoredList.filter((m) => m.status === 'SL_HIT').length,
    activeCount: monitoredList.filter((m) => m.status === 'ACTIVE').length,
    recordsByKey,
    monitoredTrades: monitoredList,
    summary: payload.summary || {},
  };

  const xlsxBuf = buildScanner2DailyWorkbookBuffer(dailyDoc);
  let diskSaved = false;
  try {
    await fs.mkdir(exportsDir, { recursive: true });
    await fs.writeFile(paths.xlsxPath, xlsxBuf);
    diskSaved = true;
  } catch {
    // Serverless environments with read-only filesystems persist durably via MongoDB below
  }

  await storeImpl.writeJsonAndSync(paths.dailyJsonPath, dailyDoc, paths.dailyDocKey).catch(() => {});

  // Maintain dated archive index
  let indexDoc = null;
  try {
    indexDoc = await storeImpl.readJsonWithFallback(paths.indexPath, paths.indexDocKey);
  } catch {
    indexDoc = null;
  }
  const datesMap = { ...(indexDoc?.datesByKey || {}) };
  datesMap[dateKey] = {
    dateKey,
    fileName: paths.fileName,
    xlsxPath: paths.xlsxPath,
    diskSaved,
    scripsCount: dailyDoc.scripsCount,
    firstTouchCount: dailyDoc.firstTouchCount,
    targetHitCount: dailyDoc.targetHitCount,
    slHitCount: dailyDoc.slHitCount,
    activeCount: dailyDoc.activeCount,
    updatedAt: dailyDoc.updatedAt,
    updatedAtIst: dailyDoc.updatedAtIst,
  };
  const orderedDates = Object.values(datesMap).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  await storeImpl
    .writeJsonAndSync(
      paths.indexPath,
      {
        updatedAt: dailyDoc.updatedAt,
        datesByKey: datesMap,
        dates: orderedDates.slice(0, 90),
      },
      paths.indexDocKey
    )
    .catch(() => {});

  // Rebuild and auto-save the single combined Master Excel file across all archived dates
  const masterPath = path.join(exportsDir, cfg.masterFileName);
  let masterDiskSaved = false;
  let masterTotalScrips = dailyDoc.scripsCount;
  try {
    const otherDates = orderedDates
      .map((d) => d.dateKey)
      .filter((dk) => dk !== dateKey);
    const prevDocs = await loadAllScanner2DailyDocs({
      dates: otherDates,
      preset: cfg.preset,
      dataDir,
      exportsDir,
      storeImpl,
    });
    const allDocs = [dailyDoc, ...prevDocs];
    masterTotalScrips = allDocs.reduce(
      (sum, d) => sum + Object.keys(d?.recordsByKey || {}).length,
      0
    );
    const masterBuf = buildScanner2MasterWorkbookBuffer(allDocs, { preset: cfg.preset });
    await fs.mkdir(exportsDir, { recursive: true });
    await fs.writeFile(masterPath, masterBuf);
    masterDiskSaved = true;
  } catch {
    // Non-fatal on read-only serverless FS
  }

  return {
    ok: true,
    preset: cfg.preset,
    dateKey,
    fileName: paths.fileName,
    xlsxPath: paths.xlsxPath,
    diskSaved,
    byteSize: xlsxBuf.length,
    scripsCount: dailyDoc.scripsCount,
    firstTouchCount: dailyDoc.firstTouchCount,
    targetHitCount: dailyDoc.targetHitCount,
    slHitCount: dailyDoc.slHitCount,
    activeCount: dailyDoc.activeCount,
    updatedAtIst: dailyDoc.updatedAtIst,
    availableDates: orderedDates.slice(0, 30),
    masterFileName: cfg.masterFileName,
    masterPath,
    masterDiskSaved,
    masterDatesCount: orderedDates.length,
    masterTotalScrips,
  };
}

export async function listScanner2DailyExports({
  preset = '4h_1h',
  dataDir = config.dataDir,
  exportsDir = path.join(dataDir, 'exports'),
  storeImpl = mongoStore,
} = {}) {
  const cfg = getScannerExcelPresetConfig(preset);
  const paths = getScanner2DailyDocPaths({ preset: cfg.preset, dataDir, exportsDir });
  let indexDoc = null;
  try {
    indexDoc = await storeImpl.readJsonWithFallback(paths.indexPath, paths.indexDocKey);
  } catch {
    indexDoc = null;
  }
  const dates = Array.isArray(indexDoc?.dates) ? indexDoc.dates : [];
  return {
    ok: true,
    preset: cfg.preset,
    todayDateKey: getIstClock().dateKey,
    exportsDir,
    masterFileName: cfg.masterFileName,
    dates,
  };
}

export async function getScanner2MasterExcelExport({
  preset = '4h_1h',
  dataDir = config.dataDir,
  exportsDir = path.join(dataDir, 'exports'),
  storeImpl = mongoStore,
} = {}) {
  const cfg = getScannerExcelPresetConfig(preset);
  const listing = await listScanner2DailyExports({ preset: cfg.preset, dataDir, exportsDir, storeImpl });
  const docs = await loadAllScanner2DailyDocs({
    dates: listing.dates,
    preset: cfg.preset,
    dataDir,
    exportsDir,
    storeImpl,
  });

  if (docs.length > 0) {
    const buffer = buildScanner2MasterWorkbookBuffer(docs, { preset: cfg.preset });
    const totalScripsCount = docs.reduce(
      (sum, d) => sum + Object.keys(d?.recordsByKey || {}).length,
      0
    );
    return {
      ok: true,
      preset: cfg.preset,
      mode: 'master',
      fileName: cfg.masterFileName,
      xlsxPath: path.join(exportsDir, cfg.masterFileName),
      datesCount: docs.length,
      totalScripsCount,
      buffer,
    };
  }

  try {
    const masterPath = path.join(exportsDir, cfg.masterFileName);
    const diskBuf = await fs.readFile(masterPath);
    return {
      ok: true,
      preset: cfg.preset,
      mode: 'master',
      fileName: cfg.masterFileName,
      xlsxPath: masterPath,
      datesCount: 0,
      totalScripsCount: 0,
      buffer: diskBuf,
    };
  } catch {
    const emptyBuf = buildScanner2MasterWorkbookBuffer([], { preset: cfg.preset });
    return {
      ok: true,
      preset: cfg.preset,
      mode: 'master',
      fileName: cfg.masterFileName,
      xlsxPath: path.join(exportsDir, cfg.masterFileName),
      datesCount: 0,
      totalScripsCount: 0,
      buffer: emptyBuf,
    };
  }
}

export async function getScanner2DailyExcelExport({
  preset = '4h_1h',
  dateKey = '',
  dataDir = config.dataDir,
  exportsDir = path.join(dataDir, 'exports'),
  storeImpl = mongoStore,
} = {}) {
  const cfg = getScannerExcelPresetConfig(preset);
  let targetDate = String(dateKey || '').trim();
  if (!targetDate) {
    const list = await listScanner2DailyExports({ preset: cfg.preset, dataDir, exportsDir, storeImpl });
    targetDate = list.dates?.[0]?.dateKey || getIstClock().dateKey;
  }

  const paths = getScanner2DailyDocPaths({ dateKey: targetDate, preset: cfg.preset, dataDir, exportsDir });
  let dailyDoc = null;
  try {
    dailyDoc = await storeImpl.readJsonWithFallback(paths.dailyJsonPath, paths.dailyDocKey);
  } catch {
    dailyDoc = null;
  }

  if (dailyDoc) {
    const buffer = buildScanner2DailyWorkbookBuffer(dailyDoc);
    return {
      ok: true,
      preset: cfg.preset,
      dateKey: paths.dateKey,
      fileName: paths.fileName,
      xlsxPath: paths.xlsxPath,
      scripsCount: Object.keys(dailyDoc.recordsByKey || {}).length,
      buffer,
    };
  }

  try {
    const diskBuf = await fs.readFile(paths.xlsxPath);
    return {
      ok: true,
      preset: cfg.preset,
      dateKey: paths.dateKey,
      fileName: paths.fileName,
      xlsxPath: paths.xlsxPath,
      scripsCount: 0,
      buffer: diskBuf,
    };
  } catch {
    const emptyBuf = buildScanner2DailyWorkbookBuffer({
      preset: cfg.preset,
      dateKey: paths.dateKey,
      recordsByKey: {},
      monitoredTrades: [],
    });
    return {
      ok: true,
      preset: cfg.preset,
      dateKey: paths.dateKey,
      fileName: paths.fileName,
      xlsxPath: paths.xlsxPath,
      scripsCount: 0,
      buffer: emptyBuf,
    };
  }
}

export function recordAndSaveScanner3DailyExcel(options = {}) {
  return recordAndSaveScanner2DailyExcel({
    ...options,
    payload: options?.payload ? { ...options.payload, preset: '1d_4h' } : options?.payload,
  });
}

export function listScanner3DailyExports(options = {}) {
  return listScanner2DailyExports({ ...options, preset: '1d_4h' });
}

export function getScanner3DailyExcelExport(options = {}) {
  return getScanner2DailyExcelExport({ ...options, preset: '1d_4h' });
}

export function getScanner3MasterExcelExport(options = {}) {
  return getScanner2MasterExcelExport({ ...options, preset: '1d_4h' });
}

