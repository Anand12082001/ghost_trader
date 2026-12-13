import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import {
  docKeyFromFile,
  isDefaultStoragePath,
  mongoStore as defaultMongoStore,
} from './mongoStore.js';

export const DEFAULT_NOTIFICATIONS_FILE = path.join(config.dataDir, 'notifications.json');
export const NOTIFICATION_TONES = ['amber', 'emerald', 'rose', 'info'];
export const MAX_STORED_NOTIFICATIONS = 200;

export class AdminNotificationError extends Error {
  constructor(message, { statusCode = 400, code = 'NOTIFICATION_ERROR' } = {}) {
    super(message);
    this.name = 'AdminNotificationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function createAdminNotificationService({
  dataFile = DEFAULT_NOTIFICATIONS_FILE,
  mongoStore: explicitMongoStore = null,
} = {}) {
  let writeQueue = Promise.resolve();

  const activeMongo =
    explicitMongoStore ||
    (isDefaultStoragePath(dataFile, config.dataDir) ? defaultMongoStore : null);
  const canUseMongo = Boolean(activeMongo?.isConfigured?.());
  const mongoDocKey = docKeyFromFile(dataFile, 'notifications');

  function enqueue(fn) {
    const next = writeQueue.then(fn, fn);
    writeQueue = next.catch(() => {});
    return next;
  }

  async function readStore() {
    let parsed = null;
    if (canUseMongo) {
      parsed = await activeMongo.readJsonWithFallback(dataFile, mongoDocKey);
    } else {
      try {
        const raw = await fs.readFile(dataFile, 'utf8');
        parsed = JSON.parse(raw);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
    }
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    return { items };
  }

  async function writeStore(state) {
    const payload = {
      updatedAt: new Date().toISOString(),
      items: Array.isArray(state?.items) ? state.items.slice(0, MAX_STORED_NOTIFICATIONS) : [],
    };
    if (canUseMongo) {
      await activeMongo.writeJsonAndSync(dataFile, payload, mongoDocKey);
      return;
    }
    await fs.mkdir(path.dirname(dataFile), { recursive: true });
    await fs.writeFile(dataFile, JSON.stringify(payload, null, 2), 'utf8');
  }

  async function createNotification(input = {}, adminUser = null) {
    const title = String(input.title || '').trim().replace(/\s+/g, ' ');
    const message = String(input.message || '').trim();
    if (title.length < 2 || title.length > 120) {
      throw new AdminNotificationError(
        'Notification title must be between 2 and 120 characters.',
        { statusCode: 400, code: 'INVALID_NOTIFICATION_TITLE' }
      );
    }
    if (message.length < 3 || message.length > 800) {
      throw new AdminNotificationError(
        'Notification message must be between 3 and 800 characters.',
        { statusCode: 400, code: 'INVALID_NOTIFICATION_MESSAGE' }
      );
    }

    const rawTone = String(input.tone || 'amber').trim().toLowerCase();
    const tone = NOTIFICATION_TONES.includes(rawTone) ? rawTone : 'amber';
    const rawTargetType = String(input.targetType || 'ALL').trim().toUpperCase();
    const targetType = rawTargetType === 'USER' ? 'USER' : 'ALL';
    const targetUserId = targetType === 'USER' ? String(input.targetUserId || '').trim() : '';
    const targetEmail =
      targetType === 'USER' ? String(input.targetEmail || '').trim().toLowerCase() : '';
    const targetName = targetType === 'USER' ? String(input.targetName || '').trim() : '';

    if (targetType === 'USER' && !targetUserId && !targetEmail) {
      throw new AdminNotificationError(
        'Please select a target user for a direct notification.',
        { statusCode: 400, code: 'MISSING_TARGET_USER' }
      );
    }

    const symbol = String(input.symbol || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9:&._-]/g, '')
      .slice(0, 24);
    const allowedTabs = ['bias', 'gann', 'oi', 'builder', 'market', 'scanner', 'overview'];
    const rawTab = String(input.targetTab || '').trim().toLowerCase();
    const targetTab = allowedTabs.includes(rawTab) ? rawTab : '';

    const record = {
      id: `ADM-NTF-${crypto.randomBytes(6).toString('hex')}`,
      title,
      message,
      tone,
      symbol,
      targetTab,
      targetType,
      targetUserId,
      targetEmail,
      targetName,
      sentBy: String(adminUser?.name || adminUser?.email || 'Admin').trim(),
      createdAt: new Date().toISOString(),
    };

    return enqueue(async () => {
      const store = await readStore();
      const nextItems = [record, ...store.items].slice(0, MAX_STORED_NOTIFICATIONS);
      await writeStore({ items: nextItems });
      return { ok: true, notification: record, total: nextItems.length };
    });
  }

  async function listAllAdminNotifications() {
    const store = await readStore();
    return {
      items: store.items,
      total: store.items.length,
    };
  }

  async function listNotificationsForUser(user = null) {
    const store = await readStore();
    if (!user) return { items: [], total: 0 };
    if (user.role === 'admin') {
      return { items: store.items, total: store.items.length };
    }
    const uid = String(user.id || '').trim();
    const uemail = String(user.email || '').trim().toLowerCase();
    const visible = store.items.filter((item) => {
      if (item.targetType !== 'USER') return true;
      if (uid && item.targetUserId && item.targetUserId === uid) return true;
      if (uemail && item.targetEmail && item.targetEmail.toLowerCase() === uemail) return true;
      return false;
    });
    return { items: visible, total: visible.length };
  }

  async function deleteNotification(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) {
      throw new AdminNotificationError('Notification ID is required.', {
        statusCode: 400,
        code: 'MISSING_NOTIFICATION_ID',
      });
    }
    return enqueue(async () => {
      const store = await readStore();
      const exists = store.items.some((item) => item.id === cleanId);
      if (!exists) {
        throw new AdminNotificationError('Notification not found.', {
          statusCode: 404,
          code: 'NOTIFICATION_NOT_FOUND',
        });
      }
      const nextItems = store.items.filter((item) => item.id !== cleanId);
      await writeStore({ items: nextItems });
      return { ok: true, deletedId: cleanId, total: nextItems.length };
    });
  }

  return {
    createNotification,
    listAllAdminNotifications,
    listNotificationsForUser,
    deleteNotification,
  };
}

