import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { getNiftyStockSector, detectCorporateEventRisk } from '../src/config/niftySectorMap.js';
import {
  advanceTipStateWithCandle,
  computeMyViewCalibrationReport,
  createFrozenTipRecord,
  evaluatePortfolioRiskGuards,
  replay1mCandlesOnTip,
  selectWithHysteresis,
} from '../src/services/myViewLedgerEngine.js';
import { INDEX_EXPIRY_SCHEDULE } from '../src/services/myViewService.js';
import {
  calculateClientPositionSize,
  queueAndDispatchTipAlerts,
  readAlertOutbox,
} from '../src/services/telegramAlertService.js';
import {
  deleteTipsReportByDate,
  getMyViewAuditAndCalibration,
} from '../src/services/tipsTrackerService.js';

const BASE_TIME_MS = Date.parse('2026-12-10T04:15:00.000Z'); // 09:45 IST
const barSec = (minOffset) => Math.floor((BASE_TIME_MS + minOffset * 60_000) / 1000);

test('MyView V2 State Machine: same-bar SL counts first, T1 trails SL to cost, T2 locks, gaps & EOD close cleanly', () => {
  // 1) Same-bar SL + T2 conflict must strictly stop out first
  const buyConflict = createFrozenTipRecord({
    origin: 'NIFTY_BIAS_INDICATORS',
    originNumber: 1,
    originLabel: 'Origin 1',
    symbol: 'SBIN',
    direction: 'BUY',
    currentPrice: 1135, // outside zone -> PENDING_ENTRY
    entryZoneLow: 1128,
    entryZoneHigh: 1132,
    doNotChaseBeyond: 1136,
    stopLoss: 1120,
    target1: 1142,
    target2: 1152,
    now: new Date(BASE_TIME_MS),
  });
  assert.equal(buyConflict.lifecycleState, 'PENDING_ENTRY');
  assert.equal(buyConflict.status, 'PENDING ENTRY');

  advanceTipStateWithCandle(buyConflict, [barSec(1), 1133, 1134, 1129, 1131]);
  assert.equal(buyConflict.lifecycleState, 'ENTERED');
  assert.equal(buyConflict.entryFillPrice, 1132);

  // Candle touches BOTH SL (1120) and T2 (1152) -> SL wins conservatively
  advanceTipStateWithCandle(buyConflict, [barSec(2), 1130, 1155, 1118, 1150]);
  assert.equal(buyConflict.lifecycleState, 'SL_HIT');
  assert.equal(buyConflict.completed, true);
  assert.ok(buyConflict.pnlPts < 0);

  // 2) T1 partial book -> SL trailed to cost -> Trail SL hit yields net profit on 1m replay
  const hdfcTip = createFrozenTipRecord({
    origin: 'NIFTY_BIAS_INDICATORS',
    originNumber: 1,
    originLabel: 'Origin 1',
    symbol: 'HDFCBANK',
    direction: 'BUY',
    currentPrice: 1702, // inside zone -> ENTERED immediately
    entryZoneLow: 1700,
    entryZoneHigh: 1704,
    doNotChaseBeyond: 1708,
    stopLoss: 1690,
    target1: 1716,
    target2: 1730,
    now: new Date(BASE_TIME_MS),
  });
  assert.equal(hdfcTip.lifecycleState, 'ENTERED');
  replay1mCandlesOnTip(hdfcTip, [
    [barSec(2), 1703, 1718, 1701, 1715],
    [barSec(4), 1712, 1713, 1701, 1702],
  ]);
  assert.equal(hdfcTip.lifecycleState, 'TRAIL_SL_HIT');
  assert.equal(hdfcTip.status, 'TRAIL SL AT COST HIT');
  assert.equal(hdfcTip.trailedToCost, true);
  assert.equal(hdfcTip.pnlPts, 7); // 50% * (1716 - 1702) + 50% * 0

  // 3) Pre-entry gap past thesis invalidation -> NOT_TRIGGERED
  const infyGap = createFrozenTipRecord({
    origin: 'NIFTY_BIAS_INDICATORS',
    originNumber: 1,
    originLabel: 'Origin 1',
    symbol: 'INFY',
    direction: 'BUY',
    currentPrice: 1858,
    entryZoneLow: 1850,
    entryZoneHigh: 1854,
    doNotChaseBeyond: 1859,
    stopLoss: 1840,
    target1: 1870,
    target2: 1885,
    thesisInvalidationLevel: 1840,
    now: new Date(BASE_TIME_MS),
  });
  advanceTipStateWithCandle(infyGap, [barSec(1), 1838, 1841, 1836, 1839]);
  assert.equal(infyGap.lifecycleState, 'NOT_TRIGGERED');

  // 4) Valid window expiry -> EXPIRED & intraday 15:15 IST square-off -> EOD_CLOSED
  const expTip = createFrozenTipRecord({
    origin: 'NIFTY_BIAS_INDICATORS',
    originNumber: 1,
    originLabel: 'Origin 1',
    symbol: 'TCS',
    direction: 'BUY',
    currentPrice: 4020,
    entryZoneLow: 4000,
    entryZoneHigh: 4010,
    doNotChaseBeyond: 4018,
    stopLoss: 3985,
    target1: 4045,
    target2: 4070,
    validMinutes: 15,
    now: new Date(BASE_TIME_MS),
  });
  advanceTipStateWithCandle(expTip, [barSec(20), 4015, 4017, 4013, 4014]);
  assert.equal(expTip.lifecycleState, 'EXPIRED');

  const eodOpenTip = createFrozenTipRecord({
    origin: 'NIFTY_BIAS_INDICATORS',
    originNumber: 1,
    originLabel: 'Origin 1',
    symbol: 'RELIANCE',
    direction: 'BUY',
    currentPrice: 1402,
    entryZoneLow: 1400,
    entryZoneHigh: 1405,
    doNotChaseBeyond: 1410,
    stopLoss: 1385,
    target1: 1425,
    target2: 1445,
    now: new Date(BASE_TIME_MS),
  });
  const eodSec = Math.floor(Date.parse('2026-12-10T09:46:00.000Z') / 1000); // 15:16 IST
  advanceTipStateWithCandle(eodOpenTip, [eodSec, 1408, 1410, 1407, 1409]);
  assert.equal(eodOpenTip.lifecycleState, 'EOD_CLOSED');
});

test('MyView V2 Hysteresis, Regulatory Schedule, Sectors, Risk Guards, Telegram Dedupe & Non-Destructive Audit', async () => {
  // 1) Hysteresis keeps ENTERED / recent PENDING_ENTRY stable across minor score shifts
  const pendingOld = createFrozenTipRecord({
    origin: 'NIFTY_BIAS_INDICATORS',
    originNumber: 1,
    originLabel: 'Origin 1',
    symbol: 'AXISBANK',
    direction: 'BUY',
    currentPrice: 1180,
    entryZoneLow: 1170,
    entryZoneHigh: 1175,
    doNotChaseBeyond: 1182,
    stopLoss: 1158,
    target1: 1195,
    target2: 1210,
    scoreSnapshot: { factorScore: 60 },
    now: new Date(BASE_TIME_MS),
  });
  const blocked = selectWithHysteresis({
    existingDayTips: [pendingOld],
    newCandidates: [{ symbol: 'ICICIBANK', direction: 'BUY', scoreSnapshot: { factorScore: 65 } }],
    origin: 'NIFTY_BIAS_INDICATORS',
    maxActivePerOrigin: 1,
    hysteresisMargin: 8,
    now: new Date(BASE_TIME_MS + 20 * 60_000),
  });
  assert.equal(blocked.freshToPublish.length, 0);

  const allowed = selectWithHysteresis({
    existingDayTips: [pendingOld],
    newCandidates: [{ symbol: 'ICICIBANK', direction: 'BUY', scoreSnapshot: { factorScore: 71 } }],
    origin: 'NIFTY_BIAS_INDICATORS',
    maxActivePerOrigin: 1,
    hysteresisMargin: 8,
    now: new Date(BASE_TIME_MS + 20 * 60_000),
  });
  assert.equal(allowed.freshToPublish.length, 1);
  assert.equal(allowed.supersededIds[0], pendingOld.tipId);

  // 2) Regulatory Weekly vs Monthly policy & sector/event helpers
  assert.equal(INDEX_EXPIRY_SCHEDULE.NIFTY.hasWeekly, true);
  assert.equal(INDEX_EXPIRY_SCHEDULE.NIFTY.expiryWeekday, 'Tuesday');
  assert.equal(INDEX_EXPIRY_SCHEDULE.BANKNIFTY.hasWeekly, false);
  assert.equal(INDEX_EXPIRY_SCHEDULE.SENSEX.hasWeekly, true);
  assert.equal(INDEX_EXPIRY_SCHEDULE.SENSEX.expiryWeekday, 'Thursday');
  assert.equal(getNiftyStockSector('HDFCBANK'), 'FINANCIALS');
  assert.equal(detectCorporateEventRisk([{ title: 'INFY Q3 results announced today' }]).hasEventRisk, true);

  // 3) Risk Guards & Client Position Sizing
  const lossPause = evaluatePortfolioRiskGuards({ todayClosedPnlInr: -10500, dailyMaxLossInr: -10000 });
  assert.equal(lossPause.paused, true);
  assert.equal(lossPause.code, 'DAILY_LOSS_LIMIT_REACHED');
  const stalePause = evaluatePortfolioRiskGuards({ staleFeedDetected: true });
  assert.equal(stalePause.code, 'STALE_FEED_KILL_SWITCH');
  const sized = calculateClientPositionSize({ capitalInr: 200000, riskPct: 1, riskPerUnitInr: 20, lotSize: 65 });
  assert.equal(sized.lots, 1);
  assert.equal(sized.actualRiskInr, 1300);

  // 4) Telegram Outbox Deduplication & Append-Only Non-Destructive Archiving
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-mv-v2-'));
  try {
    const outboxFile = path.join(tmpDir, 'outbox.json');
    const reportFile = path.join(tmpDir, 'tips-report.json');
    const oiFile = path.join(tmpDir, 'oi.json');
    await fs.writeFile(oiFile, JSON.stringify({ indices: [] }), 'utf8');

    let telegramHits = 0;
    const fakeTgFetch = async () => {
      telegramHits += 1;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 901 } }), { status: 200 });
    };

    const eventPayload = {
      tipId: 'MV-20261210-O1-SBIN-BUY-585',
      origin: 'NIFTY_BIAS_INDICATORS',
      originNumber: 1,
      originLabel: 'Origin 1',
      symbol: 'SBIN',
      direction: 'BUY',
      eventType: 'TIP_ENTERED',
      price: 1130,
    };
    const r1 = await queueAndDispatchTipAlerts([eventPayload], {
      outboxFile,
      botToken: 'dummy-token',
      chatId: '123456',
      fetchImpl: fakeTgFetch,
    });
    const r2 = await queueAndDispatchTipAlerts([eventPayload], {
      outboxFile,
      botToken: 'dummy-token',
      chatId: '123456',
      fetchImpl: fakeTgFetch,
    });
    assert.equal(r1.sentCount, 1);
    assert.equal(r2.queuedCount, 0);
    assert.equal(telegramHits, 1);
    assert.equal((await readAlertOutbox({ outboxFile })).items.length, 1);

    // Populate a closed losing day and archive it via deleteTipsReportByDate -> real loser stays in audit calibration!
    await fs.writeFile(
      reportFile,
      JSON.stringify({
        days: {
          '2026-12-09': {
            date: '2026-12-09',
            items: [
              {
                callKey: 'K1',
                tipId: 'MV-1',
                origin: 'NIFTY_BIAS_INDICATORS',
                symbol: 'SBIN',
                direction: 'BUY',
                entryPrice: 1130,
                entryFillPrice: 1130,
                stopLoss: 1120,
                exitPrice: 1120,
                lotSize: 100,
                pnlPts: -10,
                lifecycleState: 'SL_HIT',
                status: 'STOPLOSS HIT',
                outcome: 'STOPLOSS',
                completed: true,
                enteredAt: '2026-12-09T04:15:00Z',
                generatedAt: '2026-12-09T04:15:00Z',
                scoreSnapshot: { factorScore: 75, scoreBucket: 'B3_STRONG_70_PLUS' },
              },
            ],
          },
        },
        archivedDays: {},
      }),
      'utf8'
    );
    const archivedRes = await deleteTipsReportByDate('2026-12-09', { reportFile, oiFile });
    assert.equal(archivedRes.ok, true);
    assert.equal(archivedRes.archivedToImmutableLog, true);

    const audit = await getMyViewAuditAndCalibration({ reportFile });
    assert.equal(audit.archivedDaysCount, 1);
    assert.ok(audit.auditEventsCount >= 1);
    assert.equal(audit.calibration.overall.closedCount, 1);
    assert.ok(audit.calibration.overall.netPnlInr < 0); // Real loser preserved!
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
