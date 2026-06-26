/**
 * cache.js — LRU cache for ThingSpeak feed data
 *
 * Keyed by: `${channelId}:${fieldNo}:${isoStart}:${isoEnd}`
 *
 * - In-memory Map ordered by access time (LRU eviction)
 * - Persists to sessionStorage so data survives same-tab page refresh
 * - Serialises Date objects to ISO strings for storage; restores them on read
 *
 * Usage:
 *   import { dataCache } from './cache.js';
 *   dataCache.set(key, samples);
 *   const hit = dataCache.get(key);   // null on miss
 *   dataCache.invalidate(channelId);  // drop all entries for a channel
 */

// ── Constants ─────────────────────────────────────────────────────────────────

/** Maximum number of cache entries kept in memory. */
const MAX_ENTRIES = 40;

/** sessionStorage key prefix — avoids collisions with other apps. */
const STORAGE_PREFIX = 'ts-cache:';

/** Maximum age of a cached entry before it is considered stale (ms). */
const MAX_AGE_MS = 5 * 60 * 1000; // 5 minutes

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Build a canonical cache key.
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {Date|string}   start
 * @param {Date|string}   end
 * @returns {string}
 */
export function makeCacheKey(channelId, fieldNo, start, end) {
  const s = start instanceof Date ? start.toISOString() : String(start);
  const e = end   instanceof Date ? end.toISOString()   : String(end);
  return `${channelId}:${fieldNo}:${s}:${e}`;
}

/**
 * Serialise a samples array for sessionStorage.
 * Converts Date objects to ISO strings to survive JSON.stringify.
 * @param {Array<{t: Date, v: number}>} samples
 * @returns {string}
 */
function serialise(samples) {
  return JSON.stringify(samples.map((d) => ({ t: d.t.toISOString(), v: d.v })));
}

/**
 * Deserialise a samples array from sessionStorage.
 * Restores ISO strings back to Date objects.
 * @param {string} raw
 * @returns {Array<{t: Date, v: number}>}
 */
function deserialise(raw) {
  return JSON.parse(raw).map((d) => ({ t: new Date(d.t), v: d.v }));
}

// ── Cache entry shape ─────────────────────────────────────────────────────────
//
// { samples: Sample[], fetchedAt: number (ms timestamp) }

// ── DataCache class ───────────────────────────────────────────────────────────

class DataCache {
  constructor({ maxEntries = MAX_ENTRIES, maxAgeMs = MAX_AGE_MS } = {}) {
    /** @type {Map<string, { samples: Array, fetchedAt: number }>} */
    this._map       = new Map();
    this._maxEntries = maxEntries;
    this._maxAgeMs   = maxAgeMs;

    this._loadFromStorage();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Retrieve cached samples for a key.
   * Returns null on a cache miss or if the entry is stale.
   * Promotes the entry to "most recently used" on a hit.
   *
   * @param {string} key   Result of makeCacheKey()
   * @returns {Array<{t: Date, v: number}>|null}
   */
  get(key) {
    if (!this._map.has(key)) return null;

    const entry = this._map.get(key);

    if (this._isStale(entry)) {
      this._delete(key);
      return null;
    }

    // Promote to MRU: delete then re-insert (Map preserves insertion order)
    this._map.delete(key);
    this._map.set(key, entry);

    return entry.samples;
  }

  /**
   * Store samples under a key.
   * Evicts the LRU entry if the cache is full.
   *
   * @param {string} key
   * @param {Array<{t: Date, v: number}>} samples
   */
  set(key, samples) {
    // If the key already exists, remove it first so it re-inserts as MRU
    if (this._map.has(key)) this._map.delete(key);

    // Evict LRU entry if at capacity
    if (this._map.size >= this._maxEntries) {
      const lruKey = this._map.keys().next().value;
      this._delete(lruKey);
    }

    const entry = { samples, fetchedAt: Date.now() };
    this._map.set(key, entry);
    this._saveToStorage(key, entry);
  }

  /**
   * Remove a specific entry.
   * @param {string} key
   */
  delete(key) {
    this._delete(key);
  }

  /**
   * Remove all cache entries whose key starts with a given channel ID.
   * Call this after a manual refresh to force re-fetch for that channel.
   *
   * @param {number|string} channelId
   */
  invalidate(channelId) {
    const prefix = String(channelId) + ':';
    for (const key of [...this._map.keys()]) {
      if (key.startsWith(prefix)) this._delete(key);
    }
  }

  /**
   * Wipe everything — memory and sessionStorage.
   */
  clear() {
    for (const key of [...this._map.keys()]) this._delete(key);
  }

  /**
   * Number of entries currently in the cache.
   * @returns {number}
   */
  get size() {
    return this._map.size;
  }

  /**
   * List all keys currently held (LRU → MRU order).
   * Primarily for debugging.
   * @returns {string[]}
   */
  keys() {
    return [...this._map.keys()];
  }

  // ── Private ────────────────────────────────────────────────────────────────

  _isStale(entry) {
    return Date.now() - entry.fetchedAt > this._maxAgeMs;
  }

  _delete(key) {
    this._map.delete(key);
    try {
      sessionStorage.removeItem(STORAGE_PREFIX + key);
    } catch (_) {
      // sessionStorage may be unavailable (private browsing, storage full)
    }
  }

  /**
   * Persist a single entry to sessionStorage.
   * Silently ignores storage errors (quota exceeded, private mode).
   */
  _saveToStorage(key, entry) {
    try {
      const payload = JSON.stringify({
        fetchedAt: entry.fetchedAt,
        samples:   JSON.parse(serialise(entry.samples)), // already-serialised form
      });
      sessionStorage.setItem(STORAGE_PREFIX + key, payload);
    } catch (_) {
      // Storage full or unavailable — in-memory cache still works
    }
  }

  /**
   * Populate the in-memory map from sessionStorage on construction.
   * Skips stale entries so they are not restored after a long idle.
   */
  _loadFromStorage() {
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const storageKey = sessionStorage.key(i);
        if (!storageKey.startsWith(STORAGE_PREFIX)) continue;

        const cacheKey = storageKey.slice(STORAGE_PREFIX.length);

        let payload;
        try {
          payload = JSON.parse(sessionStorage.getItem(storageKey));
        } catch (_) {
          sessionStorage.removeItem(storageKey);
          continue;
        }

        // Skip stale entries
        if (Date.now() - payload.fetchedAt > this._maxAgeMs) {
          sessionStorage.removeItem(storageKey);
          continue;
        }

        // Restore Date objects
        const samples = payload.samples.map((d) => ({
          t: new Date(d.t),
          v: d.v,
        }));

        this._map.set(cacheKey, { samples, fetchedAt: payload.fetchedAt });

        // Honour max entries during restore (drop oldest if storage had more)
        if (this._map.size >= this._maxEntries) break;
      }
    } catch (_) {
      // sessionStorage unavailable — start with empty in-memory cache
    }
  }
}

// ── Singleton export ──────────────────────────────────────────────────────────

/** Shared cache instance used by thingspeak.js */
export const dataCache = new DataCache();

/**
 * Create an isolated cache instance — useful for testing or
 * for a secondary cache with different size/age limits.
 *
 * @param {object} [opts]
 * @param {number} [opts.maxEntries]
 * @param {number} [opts.maxAgeMs]
 * @returns {DataCache}
 */
export function createCache(opts) {
  return new DataCache(opts);
}