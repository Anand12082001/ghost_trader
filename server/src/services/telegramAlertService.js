import path from 'node:path';
import { config } from '../config/env.js';
import { docKeyFromFile, isDefaultStoragePath, mongoStore as defaultMongoStore } from './mongoStore.js';

export const DEFAULT_ALERT_OUTBOX_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'my-view-alert-outbox.json'
);

export const EDUCATIONAL_COMPLIANCE_DISCLAIMER =
  'Educational market research indicator only — not personalised investment advice or a guaranteed return. Derivatives carry high risk; consult a SEBI-registered adviser.';

const MAX_OUTBOX_RECORDS = 500;
let outboxWriteQueue = Promise.resolve();

function enqueueOutboxWrite(fn) {
  const next = outboxWriteQueue.then(fn, fn);
  outboxWriteQueue = next.catch(() => {});
  return next;
}

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

/**
 * Computes conservative position sizing from a client's capital and max risk % per setup.
 */
export function calculateClientPositionSize({
  capitalInr = 100000,
  riskPct = 1,
  riskPerUnitInr = 0,
  lotSize = 1,
}) {
  const cap = Number(capitalInr);
  const pct = Number(riskPct);
  const rpu = Number(riskPerUnitInr);
  const lot = Math.max(1, Number(lotSize || 1));

  if (!(cap > 0) || !(pct > 0) || !(rpu > 0)) {
    return {
      maxRiskInr: 0,
      units: 0,
      lots: 0,
      actualRiskInr: 0,
    };
  }

  const maxRiskInr = round2((cap * Math.min(5, pct)) / 100);
  const riskPerLot = rpu * lot;
  if (lot > 1) {
    const lots = Math.floor(maxRiskInr / riskPerLot);
    return {
      maxRiskInr,
      lots,
      units: lots * lot,
      actualRiskInr: round2(lots * riskPerLot),
    };
  }
  const units = Math.floor(maxRiskInr / rpu);
  return {
    maxRiskInr,
    lots: 0,
    units,
    actualRiskInr: round2(units * rpu),
  };
}

export function formatTelegramAlertMessage(event = {}) {
  const label = event.eventType || 'UPDATE';
  const sym = event.symbol || 'INSTRUMENT';
  const dir = event.direction || '';
  const px = event.price != null ? `₹${Number(event.price).toFixed(2)}` : '—';
  const validLine = event.validUntilIst ? `\nValid Until: ${event.validUntilIst}` : '';
  const riskLine =
    event.riskPerUnitInr > 0
      ? `\nRisk/Unit: ₹${Number(event.riskPerUnitInr).toFixed(2)} (Lot ${event.lotSize || 1})`
      : '';
  const levelsLine =
    event.entryZoneLow != null
      ? `\nZone: ₹${event.entryZoneLow}–₹${event.entryZoneHigh} | Chase Cap: ₹${event.doNotChaseBeyond}\nSL: ₹${event.stopLoss} | T1: ₹${event.target1} | T2: ₹${event.target2}`
      : '';

  return (
    `[Ghost Trader · Research Alert]\n` +
    `${label} — ${sym} (${dir}) @ ${px}\n` +
    `Origin ${event.originNumber || '—'}: ${event.originLabel || event.origin || ''}` +
    `${levelsLine}${riskLine}${validLine}\n` +
    `Note: ${event.note || 'State updated on 1m verification.'}\n\n` +
    `${EDUCATIONAL_COMPLIANCE_DISCLAIMER}`
  );
}

export async function readAlertOutbox({
  outboxFile = DEFAULT_ALERT_OUTBOX_FILE,
  storeImpl = null,
} = {}) {
  const activeMongo =
    storeImpl || (isDefaultStoragePath(outboxFile, config.dataDir) ? defaultMongoStore : null);
  try {
    let parsed = null;
    if (activeMongo?.isConfigured?.()) {
      parsed = await activeMongo.readJsonWithFallback(outboxFile, docKeyFromFile(outboxFile));
    } else {
      const fs = await import('node:fs/promises');
      parsed = JSON.parse(await fs.readFile(outboxFile, 'utf8'));
    }
    if (parsed && Array.isArray(parsed.items)) {
      return { updatedAt: parsed.updatedAt || null, items: parsed.items };
    }
  } catch {
    // Initialize fresh outbox
  }
  return { updatedAt: null, items: [] };
}

async function writeAlertOutbox(state, { outboxFile = DEFAULT_ALERT_OUTBOX_FILE, storeImpl = null } = {}) {
  const payload = {
    updatedAt: new Date().toISOString(),
    items: (state?.items || []).slice(-MAX_OUTBOX_RECORDS),
  };
  const activeMongo =
    storeImpl || (isDefaultStoragePath(outboxFile, config.dataDir) ? defaultMongoStore : null);
  if (activeMongo?.isConfigured?.()) {
    await activeMongo.writeJsonAndSync(outboxFile, payload, docKeyFromFile(outboxFile));
  } else {
    const fs = await import('node:fs/promises');
    const pathMod = await import('node:path');
    await fs.mkdir(pathMod.default.dirname(outboxFile), { recursive: true });
    await fs.writeFile(outboxFile, JSON.stringify(payload, null, 2), 'utf8');
  }
  return payload;
}

export async function dispatchTelegramText({
  text,
  botToken = config.telegram?.botToken,
  chatId = config.telegram?.chatId,
  fetchImpl = fetch,
} = {}) {
  const token = String(botToken || '').trim();
  const targetChat = String(chatId || '').trim();
  if (!token || !targetChat) {
    return { ok: false, skipped: true, reason: 'TELEGRAM_NOT_CONFIGURED' };
  }

  const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: targetChat,
      text: String(text || '').slice(0, 4000),
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(7000),
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    return {
      ok: false,
      skipped: false,
      statusCode: res.status,
      reason: `Telegram HTTP ${res.status}: ${bodyText.slice(0, 160)}`,
    };
  }
  const json = await res.json().catch(() => ({}));
  return { ok: true, skipped: false, messageId: json?.result?.message_id ?? null };
}

/**
 * Idempotently queues alert events keyed by `${tipId}:${eventType}:TELEGRAM`
 * and delivers via Telegram Bot API if configured.
 */
export async function queueAndDispatchTipAlerts(
  events = [],
  {
    outboxFile = DEFAULT_ALERT_OUTBOX_FILE,
    storeImpl = null,
    botToken = config.telegram?.botToken,
    chatId = config.telegram?.chatId,
    fetchImpl = fetch,
  } = {}
) {
  const list = Array.isArray(events) ? events.filter((e) => e?.tipId && e?.eventType) : [];
  if (list.length === 0) return { queuedCount: 0, sentCount: 0, items: [] };

  return enqueueOutboxWrite(async () => {
    const store = await readAlertOutbox({ outboxFile, storeImpl });
    const seenKeys = new Set(store.items.map((x) => x.dedupeKey));
    const newlyProcessed = [];
    let sentCount = 0;

    for (const ev of list) {
      const dedupeKey = `${ev.tipId}:${ev.eventType}:TELEGRAM`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const text = ev.customText || formatTelegramAlertMessage(ev);
      let deliveryStatus = 'QUEUED_NO_TOKEN';
      let deliveryError = null;
      let telegramMessageId = null;

      try {
        const result = await dispatchTelegramText({ text, botToken, chatId, fetchImpl });
        if (result.ok) {
          deliveryStatus = 'SENT';
          telegramMessageId = result.messageId;
          sentCount += 1;
        } else if (!result.skipped) {
          deliveryStatus = 'FAILED_RETRY';
          deliveryError = result.reason;
        }
      } catch (err) {
        deliveryStatus = 'FAILED_RETRY';
        deliveryError = err.message || 'Telegram dispatch error';
      }

      const record = {
        dedupeKey,
        tipId: ev.tipId,
        origin: ev.origin,
        originNumber: ev.originNumber ?? null,
        symbol: ev.symbol,
        direction: ev.direction || '',
        eventType: ev.eventType,
        channel: 'TELEGRAM',
        price: ev.price != null ? round2(ev.price) : null,
        note: ev.note || '',
        messagePreview: text,
        deliveryStatus,
        deliveryError,
        telegramMessageId,
        createdAt: new Date().toISOString(),
      };
      store.items.push(record);
      newlyProcessed.push(record);
    }

    if (newlyProcessed.length > 0) {
      await writeAlertOutbox(store, { outboxFile, storeImpl });
    }

    return {
      queuedCount: newlyProcessed.length,
      sentCount,
      items: newlyProcessed,
    };
  });
}
