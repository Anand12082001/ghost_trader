/**
 * Tiny bounded LRU + TTL in-memory cache so serverless instances (e.g. Vercel Fluid Compute)
 * never leak heap across hundreds of NSE/F&O symbols over warm container lifetimes.
 */
export function createBoundedCache({ maxEntries = 100, ttlMs = 15 * 60_000 } = {}) {
  const safeMax = Math.max(1, Number(maxEntries) || 100);
  const safeTtl = Math.max(1, Number(ttlMs) || 15 * 60_000);
  const store = new Map();

  function get(key, { ignoreTtl = false } = {}) {
    if (!store.has(key)) return undefined;
    const entry = store.get(key);
    if (!ignoreTtl && Date.now() - entry.ts > safeTtl) {
      store.delete(key);
      return undefined;
    }
    // Refresh insertion order (LRU)
    store.delete(key);
    store.set(key, entry);
    return entry.value;
  }

  function has(key, opts) {
    return get(key, opts) !== undefined;
  }

  function set(key, value) {
    if (store.has(key)) {
      store.delete(key);
    }
    store.set(key, { value, ts: Date.now() });
    while (store.size > safeMax) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
    return value;
  }

  function clear() {
    store.clear();
  }

  return {
    get,
    has,
    set,
    delete: (key) => store.delete(key),
    clear,
    get size() {
      return store.size;
    },
  };
}
