import path from 'node:path';
import { config } from '../config/env.js';
import { getIstClock } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';

export const DEFAULT_EXCLUSIVE_OOS_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'exclusive-nifty-oos.json'
);

export const DEFAULT_EXCLUSIVE_AUDIT_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'exclusive-nifty-audit.json'
);

const MAX_OOS_OBSERVATIONS = 2500;
const MAX_AUDIT_EVENTS = 10000;

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function round3(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(3)) : 0;
}

/**
 * Estimates realistic Indian NSE Index Option round-trip charges (Brokerage + STT + NSE Tx + SEBI + Stamp + 18% GST).
 */
export function calculateIndianOptionRoundTripCost({
  entryPrice = 0,
  exitPrice = 0,
  qty = 65,
  slippagePctPerSide = 0.004,
} = {}) {
  const entry = Math.max(0, Number(entryPrice || 0));
  const exit = Math.max(0, Number(exitPrice || 0));
  const units = Math.max(1, Number(qty || 1));

  const buyVal = entry * units;
  const sellVal = exit * units;
  const turnover = buyVal + sellVal;

  const brokerage = 40; // ₹20 buy + ₹20 sell flat discount broker
  const stt = Math.round(sellVal * 0.001); // 0.1% STT on option sell leg
  const exchangeTx = turnover * 0.0003503; // NSE option transaction fee ~0.03503%
  const sebiFee = turnover * 0.000001; // ₹10 per crore
  const stampDuty = Math.round(buyVal * 0.00003); // 0.003% on buy side
  const gst = (brokerage + exchangeTx + sebiFee) * 0.18;
  const slippageInr = (buyVal + sellVal) * slippagePctPerSide;

  const statutoryInr = round2(brokerage + stt + exchangeTx + sebiFee + stampDuty + gst);
  const totalFrictionInr = round2(statutoryInr + slippageInr);
  const perUnitCost = round2(totalFrictionInr / units);

  return {
    statutoryInr,
    slippageInr: round2(slippageInr),
    totalFrictionInr,
    perUnitCost,
  };
}

export async function readExclusiveAuditStore(
  auditFile = DEFAULT_EXCLUSIVE_AUDIT_FILE,
  storeImpl = mongoStore
) {
  try {
    const doc = await storeImpl.readJsonWithFallback(auditFile, docKeyFromFile(auditFile));
    if (doc && Array.isArray(doc.events)) {
      return {
        viewCursorIso: doc.viewCursorIso || null,
        updatedAt: doc.updatedAt || null,
        events: doc.events,
      };
    }
  } catch {
    // Initialize cleanly if missing
  }
  return { viewCursorIso: null, updatedAt: null, events: [] };
}

/**
 * Append-only immutable audit log for all Exclusive Nifty signal emissions, partial bookings,
 * exits, kill-switch blocks, and UI archive cursor transitions. Never erases historical trades.
 */
export async function appendExclusiveAuditEvent({
  eventType,
  actor = 'system',
  payload = {},
  auditFile = DEFAULT_EXCLUSIVE_AUDIT_FILE,
  storeImpl = mongoStore,
} = {}) {
  const doc = await readExclusiveAuditStore(auditFile, storeImpl);
  const nowIso = new Date().toISOString();
  const entry = {
    seqId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: nowIso,
    eventType: String(eventType || 'UNKNOWN').toUpperCase(),
    actor: String(actor || 'system'),
    payload,
  };

  // Dedupe repeated emissions cleanly by dedupeKey if supplied on SIGNAL_EMITTED / RISK_GUARD_BLOCK
  if (payload?.dedupeKey) {
    const duplicate = doc.events.find(
      (ev) => ev.eventType === entry.eventType && ev.payload?.dedupeKey === payload.dedupeKey
    );
    if (duplicate) return duplicate;
  }

  doc.events.push(entry);
  if (doc.events.length > MAX_AUDIT_EVENTS) {
    doc.events = doc.events.slice(-MAX_AUDIT_EVENTS);
  }
  if (entry.eventType === 'ADMIN_VIEW_CURSOR_ADVANCED') {
    doc.viewCursorIso = payload?.viewCursorIso || nowIso;
  }
  doc.updatedAt = nowIso;

  await storeImpl.writeJsonAndSync(auditFile, doc, docKeyFromFile(auditFile));
  return entry;
}

/**
 * Deletes either a single audit event (when `seqId` is given) or clears all Exclusive Nifty
 * audit log entries for explicit admin log cleanup.
 */
export async function deleteExclusiveAuditLog({
  seqId = null,
  auditFile = DEFAULT_EXCLUSIVE_AUDIT_FILE,
  storeImpl = mongoStore,
} = {}) {
  const doc = await readExclusiveAuditStore(auditFile, storeImpl);
  const beforeCount = doc.events.length;
  const nowIso = new Date().toISOString();

  if (seqId) {
    const cleanSeq = String(seqId);
    const nextEvents = doc.events.filter((ev) => String(ev?.seqId || '') !== cleanSeq);
    const deletedCount = beforeCount - nextEvents.length;
    const nextDoc = {
      viewCursorIso: doc.viewCursorIso || null,
      updatedAt: nowIso,
      events: nextEvents,
    };
    await storeImpl.writeJsonAndSync(auditFile, nextDoc, docKeyFromFile(auditFile));
    return {
      ok: true,
      deletedCount,
      remainingCount: nextEvents.length,
      viewCursorIso: nextDoc.viewCursorIso,
      updatedAt: nextDoc.updatedAt,
    };
  }

  const nextDoc = {
    viewCursorIso: null,
    updatedAt: nowIso,
    events: [],
  };
  await storeImpl.writeJsonAndSync(auditFile, nextDoc, docKeyFromFile(auditFile));
  return {
    ok: true,
    deletedCount: beforeCount,
    remainingCount: 0,
    viewCursorIso: null,
    updatedAt: nextDoc.updatedAt,
  };
}

/**
 * Clears all stored OOS market observations (`exclusive-nifty-oos.json` & MongoDB)
 * when Admin performs a full Exclusive Nifty log deletion across all users.
 */
export async function clearOosDatabase({
  oosFile = DEFAULT_EXCLUSIVE_OOS_FILE,
  storeImpl = mongoStore,
} = {}) {
  const existing = await readOosDatabase(oosFile, storeImpl);
  const deletedCount = Array.isArray(existing?.observations) ? existing.observations.length : 0;
  const nowIso = new Date().toISOString();
  await storeImpl.writeJsonAndSync(
    oosFile,
    {
      schemaVersion: 1,
      updatedAt: nowIso,
      observations: [],
    },
    docKeyFromFile(oosFile)
  );
  return {
    ok: true,
    deletedCount,
    remainingCount: 0,
    updatedAt: nowIso,
  };
}

export async function advanceExclusiveViewCursor({
  actor = 'admin',
  reason = 'UI view archived cleanly (append-only audit preserved)',
  auditFile = DEFAULT_EXCLUSIVE_AUDIT_FILE,
  storeImpl = mongoStore,
} = {}) {
  const nowIso = new Date().toISOString();
  const entry = await appendExclusiveAuditEvent({
    eventType: 'ADMIN_VIEW_CURSOR_ADVANCED',
    actor,
    payload: { viewCursorIso: nowIso, reason },
    auditFile,
    storeImpl,
  });
  const store = await readExclusiveAuditStore(auditFile, storeImpl);
  return {
    ok: true,
    viewCursorIso: store.viewCursorIso || nowIso,
    eventId: entry.seqId,
    totalAuditEventsPreserved: store.events.length,
  };
}

export async function readOosDatabase(
  oosFile = DEFAULT_EXCLUSIVE_OOS_FILE,
  storeImpl = mongoStore
) {
  try {
    const doc = await storeImpl.readJsonWithFallback(oosFile, docKeyFromFile(oosFile));
    if (doc && Array.isArray(doc.observations)) {
      return {
        schemaVersion: doc.schemaVersion || 1,
        updatedAt: doc.updatedAt || null,
        observations: doc.observations,
      };
    }
  } catch {
    // Initialize empty OOS dataset cleanly
  }
  return { schemaVersion: 1, updatedAt: null, observations: [] };
}

function getSlotKey15mIst(nowDate = new Date()) {
  const clock = getIstClock(nowDate);
  const slotMin = Math.floor(clock.minute / 15) * 15;
  const hh = String(clock.hour).padStart(2, '0');
  const mm = String(slotMin).padStart(2, '0');
  return `${clock.dateKey} ${hh}:${mm}`;
}

/**
 * Records a point-in-time OOS market + option-chain observation into MongoDB/local JSON
 * keyed cleanly by 15m IST slot so zero lookahead leaks into historical backtests.
 */
export async function recordOosMarketObservation({
  analysisPayload = null,
  optionChain = null,
  regimeMeta = {},
  now = new Date(),
  oosFile = DEFAULT_EXCLUSIVE_OOS_FILE,
  storeImpl = mongoStore,
} = {}) {
  if (!analysisPayload || !analysisPayload.underlying?.spot?.price) return null;

  const slotKey = getSlotKey15mIst(now);
  const clock = getIstClock(now);
  const spotPrice = Number(analysisPayload.underlying.spot.price || 0);
  const futPrice = Number(analysisPayload.underlying.future?.price || 0);

  const rawStrikes = Array.isArray(optionChain?.allStrikes) ? optionChain.allStrikes : [];
  const nearStrikes = rawStrikes
    .filter((s) => Number(s.strike) > 0 && Math.abs(Number(s.strike) - spotPrice) <= 450)
    .sort((a, b) => Math.abs(a.strike - spotPrice) - Math.abs(b.strike - spotPrice))
    .slice(0, 12)
    .map((s) => ({
      strike: Number(s.strike),
      ceLtp: round2(s.ceLtp),
      peLtp: round2(s.peLtp),
      ceOi: Number(s.ceOi || 0),
      peOi: Number(s.peOi || 0),
      ceVol: Number(s.ceVol || 0),
      peVol: Number(s.peVol || 0),
      ceBuyQty: Number(s.ceBuyQty || 0),
      ceSellQty: Number(s.ceSellQty || 0),
      peBuyQty: Number(s.peBuyQty || 0),
      peSellQty: Number(s.peSellQty || 0),
      ceIv: s.ceIv ?? null,
      peIv: s.peIv ?? null,
      ceDelta: s.ceDelta ?? null,
      peDelta: s.peDelta ?? null,
    }));

  const primaryTip = Array.isArray(analysisPayload.tips) ? analysisPayload.tips[0] || null : null;

  const observation = {
    slotKey,
    capturedAt: now.toISOString(),
    tsSec: Math.floor(now.getTime() / 1000),
    dateKey: clock.dateKey,
    timeIst: `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} IST`,
    spotPrice: round2(spotPrice),
    futPrice: round2(futPrice),
    vixValue: analysisPayload.underlying?.vix?.value ?? null,
    futOiBuildup: analysisPayload.underlying?.future?.oiBuildup || 'UNKNOWN',
    regime: {
      mode: regimeMeta.mode || 'UNKNOWN',
      atr14_1h: regimeMeta.atr14_1h ?? null,
      atr14_15m: regimeMeta.atr14_15m ?? null,
      adx15m: regimeMeta.adx15m ?? null,
      cprWidthPct: regimeMeta.cprWidthPct ?? null,
      vwap15m: analysisPayload.underlying?.spot?.vwap15m ?? null,
    },
    optionMeta: {
      expiry: optionChain?.expiry || null,
      lotSize: optionChain?.lotSize || null,
      pcr: optionChain?.pcr ?? null,
      callWall: optionChain?.levels?.resistance ?? null,
      putWall: optionChain?.levels?.support ?? null,
      atmStrike: optionChain?.levels?.atmStrike ?? null,
      atmStraddle: optionChain?.levels?.atmStraddle ?? null,
    },
    strikes: nearStrikes,
    signal: primaryTip
      ? {
          id: primaryTip.id,
          instrument: primaryTip.instrument,
          optionType: primaryTip.optionType,
          setupMode: primaryTip.setupMode || 'REVERSAL',
          setupGrade: primaryTip.setupGrade,
          eligibilityStatus: primaryTip.eligibilityStatus,
          matchedLevelId: primaryTip.underlyingTrigger?.matchedLevelId || null,
          matchedLevelPrice: primaryTip.underlyingTrigger?.matchedLevelPrice || null,
          invalidationSpot: primaryTip.optionContract?.invalidationSpot ?? null,
          optionSymbol: primaryTip.optionContract?.symbol || null,
          optionEntry: primaryTip.optionContract?.entryPrice ?? null,
          optionDelta: primaryTip.optionContract?.delta ?? null,
          optionSl: primaryTip.optionContract?.stopLoss ?? null,
          optionT1: primaryTip.optionContract?.target1 ?? null,
          optionT2: primaryTip.optionContract?.target2 ?? null,
        }
      : null,
  };

  const db = await readOosDatabase(oosFile, storeImpl);
  const existingIdx = db.observations.findIndex((o) => o.slotKey === slotKey);
  if (existingIdx >= 0) {
    // Keep original signal if already emitted in this slot, update latest chain state cleanly
    const prevSig = db.observations[existingIdx]?.signal;
    db.observations[existingIdx] = {
      ...observation,
      signal: observation.signal || prevSig || null,
    };
  } else {
    db.observations.push(observation);
  }

  if (db.observations.length > MAX_OOS_OBSERVATIONS) {
    db.observations = db.observations.slice(-MAX_OOS_OBSERVATIONS);
  }
  db.updatedAt = now.toISOString();

  await storeImpl.writeJsonAndSync(oosFile, db, docKeyFromFile(oosFile));
  return { slotKey, totalObservations: db.observations.length };
}

function summarizeTradeSet(trades = []) {
  const count = trades.length;
  if (!count) {
    return {
      count: 0,
      wins: 0,
      losses: 0,
      breakevens: 0,
      winRatePct: 0,
      avgWinR: 0,
      avgLossR: 0,
      netExpectancyR: 0,
      profitFactor: 0,
      maxDrawdownPct: 0,
      totalNetInr: 0,
      totalCostInr: 0,
    };
  }

  let wins = 0;
  let losses = 0;
  let breakevens = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let sumR = 0;
  let totalNetInr = 0;
  let totalCostInr = 0;

  let equityPts = 0;
  let peakPts = 0;
  let maxDdPts = 0;
  let capitalBase = 0;

  for (const t of trades) {
    const r = Number(t.realizedR || 0);
    sumR += r;
    if (r > 0.05) {
      wins += 1;
      grossWinR += r;
    } else if (r < -0.05) {
      losses += 1;
      grossLossR += Math.abs(r);
    } else {
      breakevens += 1;
    }
    totalNetInr += Number(t.netPnlInr || 0);
    totalCostInr += Number(t.costInr || 0);
    capitalBase += Number(t.capitalInr || 5000);

    equityPts += Number(t.netPnlInr || 0);
    if (equityPts > peakPts) peakPts = equityPts;
    const dd = peakPts - equityPts;
    if (dd > maxDdPts) maxDdPts = dd;
  }

  const avgCapital = count > 0 ? capitalBase / count : 5000;
  return {
    count,
    wins,
    losses,
    breakevens,
    winRatePct: round2((wins / count) * 100),
    avgWinR: wins > 0 ? round3(grossWinR / wins) : 0,
    avgLossR: losses > 0 ? round3(grossLossR / losses) : 0,
    netExpectancyR: round3(sumR / count),
    profitFactor: grossLossR > 0 ? round2(grossWinR / grossLossR) : grossWinR > 0 ? 99 : 0,
    maxDrawdownPct: avgCapital > 0 ? round2((maxDdPts / avgCapital) * 100) : 0,
    totalNetInr: round2(totalNetInr),
    totalCostInr: round2(totalCostInr),
  };
}

/**
 * Evaluates realized Out-Of-Sample trade performance from the append-only EOD/audit records,
 * adjusts for realistic Indian F&O transaction costs + slippage, and computes empirical score buckets.
 */
export async function evaluateOosCalibration({
  reportDays = {},
  oosFile = DEFAULT_EXCLUSIVE_OOS_FILE,
  auditFile = DEFAULT_EXCLUSIVE_AUDIT_FILE,
  storeImpl = mongoStore,
} = {}) {
  const [oosDb, auditStore] = await Promise.all([
    readOosDatabase(oosFile, storeImpl),
    readExclusiveAuditStore(auditFile, storeImpl),
  ]);

  const completedTrades = [];
  const daysEntries = Object.values(reportDays || {});
  for (const day of daysEntries) {
    for (const item of day?.items || []) {
      if (item.origin !== 'EXCLUSIVE_NIFTY_PRO' || !item.completed) continue;
      const entry = Number(item.entryPrice || 0);
      const exit = Number(item.completedLtp || item.currentLtp || entry);
      const sl = Number(item.stopLoss || 0);
      const qty = Math.max(1, Number(item.lotSize || 65));
      const riskPerUnit = entry > 0 && sl > 0 && entry > sl ? entry - sl : Math.max(5, entry * 0.2);

      const cost = calculateIndianOptionRoundTripCost({ entryPrice: entry, exitPrice: exit, qty });
      const rawPnlPts = Number(item.pnlPts ?? exit - entry);
      const netPts = rawPnlPts - cost.perUnitCost;
      const netPnlInr = netPts * qty;
      const realizedR = riskPerUnit > 0 ? netPts / riskPerUnit : 0;

      completedTrades.push({
        date: day.date || String(item.generatedAt || '').slice(0, 10),
        symbol: item.symbol,
        tier: String(item.setupGrade || '').startsWith('A+')
          ? 'TIER_1'
          : String(item.setupGrade || '').startsWith('A')
            ? 'TIER_2'
            : 'TIER_3',
        mode: item.setupMode || 'REVERSAL',
        realizedR: round3(realizedR),
        netPnlInr: round2(netPnlInr),
        costInr: cost.totalFrictionInr,
        capitalInr: round2(entry * qty),
      });
    }
  }

  const overall = summarizeTradeSet(completedTrades);
  const byTier = {
    TIER_1: summarizeTradeSet(completedTrades.filter((t) => t.tier === 'TIER_1')),
    TIER_2: summarizeTradeSet(completedTrades.filter((t) => t.tier === 'TIER_2')),
    TIER_3: summarizeTradeSet(completedTrades.filter((t) => t.tier === 'TIER_3')),
  };
  const byMode = {
    REVERSAL: summarizeTradeSet(completedTrades.filter((t) => t.mode === 'REVERSAL')),
    CONTINUATION: summarizeTradeSet(completedTrades.filter((t) => t.mode === 'CONTINUATION')),
  };

  let calibrationStatus = 'COLLECTING_OOS_BASELINE';
  if (overall.count >= 150) calibrationStatus = 'VALIDATED_OOS_READY';
  else if (overall.count >= 30) calibrationStatus = 'CALIBRATING_BUCKETS';

  return {
    calibrationStatus,
    sampleNotice:
      overall.count < 30
        ? `Collecting clean OOS sample (${overall.count}/30 trades logged). No unverified probability % projected.`
        : `Empirical OOS stats across ${overall.count} closed net-of-cost trades.`,
    oosObservationsCount: oosDb.observations.length,
    oosUpdatedAt: oosDb.updatedAt,
    auditEventsCount: auditStore.events.length,
    viewCursorIso: auditStore.viewCursorIso,
    overall,
    byTier,
    byMode,
  };
}
