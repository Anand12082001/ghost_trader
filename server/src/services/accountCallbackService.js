import crypto from 'node:crypto';
import path from 'node:path';
import { config } from '../config/env.js';
import {
  normalizeEmail,
  normalizeMobile,
  normalizeRequiredText,
} from './clientAuthService.js';
import {
  isDefaultStoragePath,
  mongoStore as defaultMongoStore,
} from './mongoStore.js';

export const DEFAULT_ACCOUNT_CALLBACKS_FILE = path.join(
  config.dataDir,
  'account-callbacks.json'
);

export const CALLBACK_STATUSES = ['PENDING', 'CALLED', 'ACCOUNT_OPENED', 'CLOSED'];

export class AccountCallbackError extends Error {
  constructor(message, { statusCode = 400, code = 'ACCOUNT_CALLBACK_ERROR' } = {}) {
    super(message);
    this.name = 'AccountCallbackError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function normalizeFreeHours(raw) {
  const clean = String(raw || '').trim().replace(/\s+/g, ' ');
  if (clean.length < 2 || clean.length > 120) {
    throw new AccountCallbackError(
      'Please specify your free hours to contact (e.g. Morning 9 AM - 12 PM or 6 PM - 8 PM).',
      { statusCode: 400, code: 'INVALID_FREE_HOURS' }
    );
  }
  return clean;
}

export function normalizeOpeningUrl(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new AccountCallbackError(
      'Please enter a valid http:// or https:// account opening link URL.',
      { statusCode: 400, code: 'INVALID_OPENING_URL' }
    );
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new AccountCallbackError(
      'Account opening link URL must start with http:// or https://.',
      { statusCode: 400, code: 'INVALID_OPENING_URL' }
    );
  }
  return parsed.toString();
}

function sanitizePublicReceipt(record) {
  return {
    id: record.id,
    fullName: record.fullName,
    mobile: record.mobile,
    email: record.email,
    freeHours: record.freeHours,
    status: record.status,
    createdAt: record.createdAt,
  };
}

export function createAccountCallbackService({
  dataFile = DEFAULT_ACCOUNT_CALLBACKS_FILE,
  mongoStore: explicitMongoStore = null,
  clientAuthService = null,
  notifyAdminEmail = null,
} = {}) {
  let writeQueue = Promise.resolve();

  const activeMongo =
    explicitMongoStore ||
    (isDefaultStoragePath(dataFile, config.dataDir) ? defaultMongoStore : null);
  const canUseMongo = Boolean(activeMongo?.isConfigured?.());

  function enqueue(fn) {
    const next = writeQueue.then(fn, fn);
    writeQueue = next.catch(() => {});
    return next;
  }

  async function readStore() {
    let parsed = null;
    if (canUseMongo) {
      parsed = await activeMongo.readJsonWithFallback(dataFile, 'account-callbacks');
    } else {
      const fsMod = await import('node:fs/promises');
      try {
        const raw = await fsMod.readFile(dataFile, 'utf8');
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }

    if (parsed && typeof parsed === 'object') {
      return {
        openingLinkUrl: typeof parsed.openingLinkUrl === 'string' ? parsed.openingLinkUrl : '',
        requests: Array.isArray(parsed.requests) ? parsed.requests : [],
      };
    }
    return {
      openingLinkUrl: '',
      requests: [],
    };
  }

  async function writeStore(state) {
    const cleanState = {
      openingLinkUrl: state.openingLinkUrl || '',
      requests: Array.isArray(state.requests) ? state.requests.slice(0, 1000) : [],
      updatedAt: new Date().toISOString(),
    };
    if (canUseMongo) {
      await activeMongo.writeJsonAndSync(dataFile, cleanState, 'account-callbacks');
    } else {
      const fsMod = await import('node:fs/promises');
      await fsMod.mkdir(path.dirname(dataFile), { recursive: true });
      await fsMod.writeFile(dataFile, JSON.stringify(cleanState, null, 2), 'utf8');
    }
    return cleanState;
  }

  async function dispatchAdminEmailAlert(record) {
    const subject = `Ghost Trader — Free Trading Account Callback (${record.fullName})`;
    const text = [
      'New Free Trading Account Opening Callback Request:',
      `Name: ${record.fullName}`,
      `Mobile to Link: ${record.mobile}`,
      `Mail ID to Link: ${record.email}`,
      `Free Hours to Contact: ${record.freeHours}`,
      record.notes ? `Notes: ${record.notes}` : null,
      '',
      'Account opening clients get all Ghost Trader Pro features free of cost.',
      'Open the Ghost Trader Admin Panel to follow up and update callback status.',
    ]
      .filter(Boolean)
      .join('\n');

    if (typeof notifyAdminEmail === 'function') {
      await notifyAdminEmail({ subject, text, record });
      return true;
    }

    if (clientAuthService && typeof clientAuthService.sendNotificationEmail === 'function') {
      await clientAuthService.sendNotificationEmail({ subject, text });
      return true;
    }
    return false;
  }

  return {
    async getPublicConfig() {
      const state = await readStore();
      return {
        openingLinkUrl: state.openingLinkUrl || '',
      };
    },

    async submitRequest(payload = {}, clientUser = null) {
      const cleanName = normalizeRequiredText(
        payload.fullName || payload.name || clientUser?.name || '',
        'Full Name',
        2
      );
      const mobile = normalizeMobile(
        payload.mobile || payload.mobileNumber || clientUser?.mobile
      );
      const email = normalizeEmail(
        payload.email || payload.mailId || clientUser?.email
      );
      const freeHours = normalizeFreeHours(
        payload.freeHours || payload.contactHours
      );
      const notes = String(payload.notes || '').trim().slice(0, 400);

      const saved = await enqueue(async () => {
        const state = await readStore();
        const nowIso = new Date().toISOString();
        const record = {
          id: `cb_${crypto.randomBytes(6).toString('hex')}`,
          fullName: cleanName,
          mobile,
          email,
          freeHours,
          notes,
          status: 'PENDING',
          adminNotes: '',
          submittedByUserId: clientUser?.id || null,
          submittedByEmail: clientUser?.email || null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        state.requests.unshift(record);
        await writeStore(state);
        return {
          record,
          openingLinkUrl: state.openingLinkUrl || '',
        };
      });

      let adminNotified = false;
      try {
        adminNotified = await dispatchAdminEmailAlert(saved.record);
      } catch {
        // Non-blocking best-effort alert: never fail callback capture if mail isn't configured
      }

      return {
        ok: true,
        id: saved.record.id,
        adminNotified,
        openingLinkUrl: saved.openingLinkUrl,
        request: sanitizePublicReceipt(saved.record),
        message: `Callback request submitted! Our desk will call ${saved.record.mobile} during ${saved.record.freeHours}. Account opening clients can use all Pro features at free of cost.`,
      };
    },

    async listRequests() {
      const state = await readStore();
      const requests = [...(state.requests || [])].sort(
        (a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0)
      );
      return {
        openingLinkUrl: state.openingLinkUrl || '',
        requests,
        stats: {
          totalRequests: requests.length,
          pendingCount: requests.filter((r) => (r.status || 'PENDING') === 'PENDING').length,
          calledCount: requests.filter((r) => r.status === 'CALLED').length,
          openedCount: requests.filter((r) => r.status === 'ACCOUNT_OPENED').length,
          closedCount: requests.filter((r) => r.status === 'CLOSED').length,
        },
      };
    },

    async updateRequestStatus(id, { status, adminNotes } = {}) {
      const cleanStatus = String(status || '').trim().toUpperCase();
      if (!CALLBACK_STATUSES.includes(cleanStatus)) {
        throw new AccountCallbackError(
          `Status must be one of: ${CALLBACK_STATUSES.join(', ')}.`,
          { statusCode: 400, code: 'INVALID_STATUS' }
        );
      }

      return enqueue(async () => {
        const state = await readStore();
        const target = state.requests.find((r) => r.id === id);
        if (!target) {
          throw new AccountCallbackError('Callback request not found.', {
            statusCode: 404,
            code: 'CALLBACK_NOT_FOUND',
          });
        }
        target.status = cleanStatus;
        if (adminNotes !== undefined) {
          target.adminNotes = String(adminNotes || '').trim().slice(0, 400);
        }
        target.updatedAt = new Date().toISOString();
        await writeStore(state);
        return { ok: true, request: target };
      });
    },

    async updatePublicConfig({ openingLinkUrl } = {}) {
      const normalizedUrl = normalizeOpeningUrl(openingLinkUrl);
      return enqueue(async () => {
        const state = await readStore();
        state.openingLinkUrl = normalizedUrl;
        await writeStore(state);
        return { ok: true, openingLinkUrl: state.openingLinkUrl };
      });
    },
  };
}
