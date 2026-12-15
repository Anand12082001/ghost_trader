import fs from 'node:fs/promises';
import path from 'node:path';
import { MongoClient, ServerApiVersion } from 'mongodb';
import { config } from '../config/env.js';

export const CLIENTS_COLLECTION = 'gt_clients';
export const STATE_COLLECTION = 'gt_app_state';

export function maskMongoUri(rawUri = '') {
  const str = String(rawUri || '').trim();
  if (!str) return '';
  return str.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:***@');
}

export function extractMongoHost(rawUri = '') {
  const str = String(rawUri || '').trim();
  const match = str.match(/@([^/?]+)/);
  return match ? match[1] : '';
}

export function isDefaultStoragePath(targetPath, expectedDir = config.dataDir) {
  if (!targetPath || !expectedDir) return false;
  return path.resolve(path.dirname(targetPath)) === path.resolve(expectedDir);
}

export function docKeyFromFile(filePath) {
  return path.basename(String(filePath || 'state'), '.json');
}

export function createMongoStore({
  uri = process.env.NODE_TEST_CONTEXT || process.env.JEST_WORKER_ID ? '' : config.mongoUri,
  dbName = config.mongoDbName || 'ghost_trader',
  dataDir = config.dataDir,
  retryCooldownMs = 30_000,
  clientFactory = null,
} = {}) {
  const cleanUri = String(uri || '').trim();
  const cleanDbName = String(dbName || 'ghost_trader').trim() || 'ghost_trader';

  let client = null;
  let connectPromise = null;
  let indexesReady = false;
  let lastError = null;
  let lastConnectedAt = null;
  let lastFailedAtMs = 0;
  const RETRY_COOLDOWN_MS = Math.max(0, Number(retryCooldownMs ?? 30_000));

  function isConfigured() {
    return Boolean(cleanUri && /^mongodb(\+srv)?:\/\//i.test(cleanUri));
  }

  function isConnectionOrTimeoutError(err) {
    const name = String(err?.name || '');
    const msg = String(err?.message || '');
    return (
      /Mongo(Network|NetworkTimeout|ServerSelection|TopologyClosed|WaitQueueTimeout)Error/i.test(name) ||
      /timed out|timeout|secureConnect|ECONN|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|topology|closed|pool|socket|monitor/i.test(
        msg
      )
    );
  }

  function tripCooldownAndResetClient(err) {
    lastError = err?.message || 'MongoDB connection failed';
    lastFailedAtMs = Date.now();
    connectPromise = null;
    indexesReady = false;
    if (client) {
      const stale = client;
      client = null;
      stale.close().catch(() => {});
    }
  }

  async function ensureDb({ forceRetry = false } = {}) {
    if (!isConfigured()) {
      throw new Error('MONGO_URI is not configured.');
    }

    if (!forceRetry && lastFailedAtMs > 0 && Date.now() - lastFailedAtMs < RETRY_COOLDOWN_MS) {
      throw new Error(lastError || 'MongoDB temporarily unavailable (cooldown active)');
    }

    if (!connectPromise) {
      connectPromise = (async () => {
        const clientOpts = {
          serverApi: {
            version: ServerApiVersion.v1,
            strict: true,
            deprecationErrors: true,
          },
          maxPoolSize: 10,
          serverSelectionTimeoutMS: 5000,
          connectTimeoutMS: 6000,
          socketTimeoutMS: 10000,
        };
        const nextClient =
          typeof clientFactory === 'function'
            ? clientFactory(cleanUri, clientOpts)
            : new MongoClient(cleanUri, clientOpts);
        await nextClient.connect();
        const db = nextClient.db(cleanDbName);
        await db.command({ ping: 1 });
        client = nextClient;
        lastError = null;
        lastFailedAtMs = 0;
        lastConnectedAt = new Date().toISOString();

        if (!indexesReady) {
          indexesReady = true;
          try {
            await db.collection(CLIENTS_COLLECTION).createIndex({ id: 1 }, { unique: true });
            await db.collection(CLIENTS_COLLECTION).createIndex({ email: 1 }, { unique: true });
          } catch {
            // Index creation best-effort on already populated clusters
          }
        }
        return db;
      })().catch((err) => {
        tripCooldownAndResetClient(err);
        throw err;
      });
    }

    return connectPromise;
  }

  async function withMongoOp(opFn) {
    const db = await ensureDb();
    try {
      return await opFn(db);
    } catch (err) {
      if (isConnectionOrTimeoutError(err)) {
        tripCooldownAndResetClient(err);
      }
      throw err;
    }
  }

  async function verifyConnection() {
    if (!isConfigured()) {
      return {
        configured: false,
        connected: false,
        dbName: cleanDbName,
        host: '',
        uriMasked: '',
        error: null,
      };
    }

    try {
      const db = await ensureDb({ forceRetry: true });
      await db.command({ ping: 1 });
      lastError = null;
      lastConnectedAt = new Date().toISOString();
      return {
        configured: true,
        connected: true,
        dbName: cleanDbName,
        host: extractMongoHost(cleanUri),
        uriMasked: maskMongoUri(cleanUri),
        lastConnectedAt,
        error: null,
      };
    } catch (err) {
      tripCooldownAndResetClient(err);
      return {
        configured: true,
        connected: false,
        dbName: cleanDbName,
        host: extractMongoHost(cleanUri),
        uriMasked: maskMongoUri(cleanUri),
        lastConnectedAt,
        error: lastError,
      };
    }
  }

  function getCachedStatus() {
    return {
      configured: isConfigured(),
      connected: Boolean(client && !lastError),
      dbName: cleanDbName,
      host: extractMongoHost(cleanUri),
      lastConnectedAt,
      error: lastError,
    };
  }

  async function listClients() {
    return withMongoOp(async (db) => {
      const docs = await db
        .collection(CLIENTS_COLLECTION)
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .toArray();
      return docs;
    });
  }

  async function saveClients(users = []) {
    return withMongoOp(async (db) => {
      const col = db.collection(CLIENTS_COLLECTION);
      const list = Array.isArray(users) ? users.filter((u) => u && u.id) : [];

      if (list.length === 0) {
        await col.deleteMany({});
        return;
      }

      const ops = list.map((user) => ({
        replaceOne: {
          filter: { id: user.id },
          replacement: { ...user },
          upsert: true,
        },
      }));
      await col.bulkWrite(ops, { ordered: false });

      const validIds = list.map((u) => u.id);
      await col.deleteMany({ id: { $nin: validIds } });
    });
  }

  async function readStateDoc(key) {
    return withMongoOp(async (db) => {
      const doc = await db.collection(STATE_COLLECTION).findOne({ _id: String(key) });
      return doc ? doc.data : null;
    });
  }

  async function writeStateDoc(key, data) {
    return withMongoOp(async (db) => {
      await db.collection(STATE_COLLECTION).updateOne(
        { _id: String(key) },
        {
          $set: {
            data,
            updatedAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
    });
  }

  async function readJsonWithFallback(filePath, docKey = docKeyFromFile(filePath)) {
    const canUseMongo = isConfigured() && isDefaultStoragePath(filePath, dataDir);
    if (canUseMongo) {
      try {
        const remote = await readStateDoc(docKey);
        if (remote !== null && remote !== undefined) {
          return remote;
        }
      } catch (err) {
        console.warn(`[Ghost Trader MongoDB] read fallback (${docKey}):`, err.message);
      }
    }

    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (canUseMongo && parsed !== null && parsed !== undefined) {
        writeStateDoc(docKey, parsed).catch(() => {});
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async function writeJsonAndSync(filePath, data, docKey = docKeyFromFile(filePath)) {
    const canSyncMongo = isConfigured() && isDefaultStoragePath(filePath, dataDir);
    let mongoSaved = false;

    if (canSyncMongo) {
      try {
        await writeStateDoc(docKey, data);
        mongoSaved = true;
      } catch (err) {
        console.warn(`[Ghost Trader MongoDB] write sync fallback (${docKey}):`, err.message);
      }
    }

    // Store large multi-hundred-KB Gann payloads compactly so disk & serialization stay lean
    const serialized = String(docKey || '').startsWith('gann-')
      ? JSON.stringify(data)
      : JSON.stringify(data, null, 2);

    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, serialized, 'utf8');
    } catch (diskErr) {
      // On read-only serverless environments, durable persistence already succeeded in MongoDB
      if (!mongoSaved) {
        throw diskErr;
      }
    }
  }

  async function close() {
    connectPromise = null;
    indexesReady = false;
    if (client) {
      const target = client;
      client = null;
      await target.close().catch(() => {});
    }
  }

  return {
    dbName: cleanDbName,
    isConfigured,
    ensureDb,
    verifyConnection,
    getCachedStatus,
    listClients,
    saveClients,
    readStateDoc,
    writeStateDoc,
    readJsonWithFallback,
    writeJsonAndSync,
    close,
  };
}

export const mongoStore = createMongoStore();
