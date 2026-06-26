/**
 * thingspeak.js — ThingSpeak REST API adapter
 *
 * The only module that makes network requests to api.thingspeak.com.
 * All other modules receive normalised Sample arrays:  { t: Date, v: number }
 *
 * Public surface:
 *   getChannelInfo(channelId, apiKey)                → ChannelInfo
 *   getLastEntry(channelId, fieldNo, apiKey)         → Sample | null
 *   getFeed(channelId, fieldNo, opts)                → Sample[]
 *   loadRange(channelId, fieldNo, start, end, opts)  → Sample[]
 *
 * Cache integration:
 *   getFeed and loadRange check dataCache before fetching and
 *   write results back on success. getChannelInfo is not cached
 *   here — callers cache channel metadata themselves.
 */

import { dataCache, makeCacheKey } from './cache.js';
import { events, EVENTS }         from '../utils/events.js';

// ── Constants ─────────────────────────────────────────────────────────────────

const BASE_URL    = 'https://api.thingspeak.com';
const MAX_RESULTS = 8000;   // ThingSpeak hard limit per request
const TIMEOUT_MS  = 15_000; // Abort fetch after 15 s

// ── Types (JSDoc only) ────────────────────────────────────────────────────────

/**
 * @typedef {Object} Sample
 * @property {Date}   t  - Timestamp
 * @property {number} v  - Numeric value (NaN entries are filtered out)
 */

/**
 * @typedef {Object} ChannelInfo
 * @property {number}   id
 * @property {string}   name
 * @property {string}   description
 * @property {string}   createdAt
 * @property {string}   updatedAt
 * @property {string}   lastEntryAt
 * @property {Object}   fields       - { field1: 'Label', field2: 'Label', ... }
 * @property {number}   entryCount
 */

/**
 * @typedef {Object} FeedOptions
 * @property {string}  [apiKey]   - Channel read API key
 * @property {number}  [results]  - Max entries to return (≤ 8000)
 * @property {boolean} [useCache] - Default true
 */

/**
 * @typedef {Object} RangeOptions
 * @property {string}   [apiKey]
 * @property {boolean}  [useCache]
 * @property {function} [onProgress]  - Called with (loaded, total) during pagination
 */

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Fetch with a timeout. Throws on network error or timeout.
 * @param {string} url
 * @param {number} [timeoutMs]
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Perform a GET request and return parsed JSON.
 * Throws a descriptive Error on HTTP errors or non-JSON responses.
 * @param {string} url
 * @returns {Promise<*>}
 */
async function getJSON(url) {
  let res;
  try {
    res = await fetchWithTimeout(url);
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Request timed out after ${TIMEOUT_MS / 1000}s: ${url}`);
    }
    throw new Error(`Network error: ${err.message}`);
  }

  if (!res.ok) {
    throw new Error(`ThingSpeak API error ${res.status} for: ${url}`);
  }

  let data;
  try {
    data = await res.json();
  } catch (_) {
    throw new Error(`Invalid JSON response from: ${url}`);
  }

  // ThingSpeak returns { "status": "400 Bad Request", ... } for some errors
  if (data && typeof data.status === 'string' && data.status.startsWith('4')) {
    throw new Error(`ThingSpeak error: ${data.status}`);
  }

  return data;
}

/**
 * Convert a Date or ISO string to the format ThingSpeak expects:
 * "YYYY-MM-DD%20HH:MM:SS" (URL-encoded space).
 * @param {Date|string} d
 * @returns {string}
 */
function toThingSpeakDate(d) {
  const date = d instanceof Date ? d : new Date(d);
  const pad  = (n) => String(n).padStart(2, '0');
  return (
    date.getUTCFullYear()        + '-' +
    pad(date.getUTCMonth() + 1)  + '-' +
    pad(date.getUTCDate())       + '%20' +
    pad(date.getUTCHours())      + ':' +
    pad(date.getUTCMinutes())    + ':' +
    pad(date.getUTCSeconds())
  );
}

/**
 * Normalise a raw feeds array from the ThingSpeak API into Sample[].
 * Filters out entries where the value is missing or non-numeric.
 * @param {Array}          feeds
 * @param {number|string}  fieldNo   e.g. 1 → reads entry.field1
 * @returns {Sample[]}
 */
function normaliseFeeds(feeds, fieldNo) {
  if (!Array.isArray(feeds)) return [];
  const key = `field${fieldNo}`;
  return feeds
    .map((entry) => ({
      t: new Date(entry.created_at),
      v: parseFloat(entry[key]),
    }))
    .filter((d) => d.t instanceof Date && !isNaN(d.t) && isFinite(d.v));
}

/**
 * Build a ThingSpeak feeds URL.
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {object}        params    - Query string key/value pairs
 * @returns {string}
 */
function feedsUrl(channelId, fieldNo, params) {
  const base    = `${BASE_URL}/channels/${channelId}/fields/${fieldNo}.json`;
  const qstring = Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  return qstring ? `${base}?${qstring}` : base;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Fetch channel metadata (name, field labels, entry count, etc.).
 * Not cached here — callers decide whether to store the result.
 *
 * @param {number|string} channelId
 * @param {string}        [apiKey]
 * @returns {Promise<ChannelInfo>}
 */
export async function getChannelInfo(channelId, apiKey = '') {
  const params = apiKey ? `?api_key=${apiKey}` : '';
  const url    = `${BASE_URL}/channels/${channelId}.json${params}`;
  const raw    = await getJSON(url);

  // Extract field labels — ThingSpeak uses field1..field8
  const fields = {};
  for (let i = 1; i <= 8; i++) {
    const label = raw[`field${i}`];
    if (label) fields[`field${i}`] = label;
  }

  return {
    id:          raw.id,
    name:        raw.name        || `Channel ${channelId}`,
    description: raw.description || '',
    createdAt:   raw.created_at,
    updatedAt:   raw.updated_at,
    lastEntryAt: raw.last_entry_id ? raw.updated_at : null,
    fields,
    entryCount:  raw.last_entry_id || 0,
  };
}

/**
 * Fetch the single most recent entry for a field.
 * Used by Dashboard cards for the "last value" display.
 *
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {string}        [apiKey]
 * @returns {Promise<Sample|null>}
 */
export async function getLastEntry(channelId, fieldNo, apiKey = '') {
  const url = feedsUrl(channelId, fieldNo, {
    api_key: apiKey || undefined,
    results: 1,
  });

  const raw     = await getJSON(url);
  const samples = normaliseFeeds(raw.feeds, fieldNo);
  return samples.length > 0 ? samples[samples.length - 1] : null;
}

/**
 * Fetch up to `results` most recent entries for a field.
 * Results are cached; pass useCache: false to force a fresh fetch.
 *
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {FeedOptions}   [opts]
 * @returns {Promise<Sample[]>}
 */
export async function getFeed(channelId, fieldNo, opts = {}) {
  const {
    apiKey   = '',
    results  = MAX_RESULTS,
    useCache = true,
  } = opts;

  const cacheKey = makeCacheKey(channelId, fieldNo, 'latest', String(results));

  if (useCache) {
    const hit = dataCache.get(cacheKey);
    if (hit) return hit;
  }

  events.emit(EVENTS.DATA_LOADING, { channelId });

  try {
    const url = feedsUrl(channelId, fieldNo, {
      api_key: apiKey || undefined,
      results: Math.min(results, MAX_RESULTS),
    });

    const raw     = await getJSON(url);
    const samples = normaliseFeeds(raw.feeds, fieldNo);

    dataCache.set(cacheKey, samples);
    return samples;
  } catch (err) {
    events.emit(EVENTS.DATA_ERROR, { channelId, error: err });
    throw err;
  }
}

/**
 * Load all samples within a date/time range, paginating automatically
 * when the range would exceed ThingSpeak's 8000-point limit.
 *
 * Strategy: fetch the first 8000 points starting at `start`. If the
 * response is exactly 8000 entries, the range may have more — advance
 * the window start to the last received timestamp and fetch again.
 * Merge and deduplicate until the response is smaller than the page size
 * or we reach `end`.
 *
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {Date}          start
 * @param {Date}          end
 * @param {RangeOptions}  [opts]
 * @returns {Promise<Sample[]>}
 */
export async function loadRange(channelId, fieldNo, start, end, opts = {}) {
  const {
    apiKey      = '',
    useCache    = true,
    onProgress  = null,
  } = opts;

  const cacheKey = makeCacheKey(channelId, fieldNo, start, end);

  if (useCache) {
    const hit = dataCache.get(cacheKey);
    if (hit) return hit;
  }

  events.emit(EVENTS.DATA_LOADING, { channelId });

  const allSamples = [];
  let   windowStart = new Date(start);
  let   page        = 0;

  try {
    while (true) {
      const url = feedsUrl(channelId, fieldNo, {
        api_key:  apiKey   || undefined,
        start:    toThingSpeakDate(windowStart),
        end:      toThingSpeakDate(end),
        results:  MAX_RESULTS,
      });

      const raw     = await getJSON(url);
      const samples = normaliseFeeds(raw.feeds, fieldNo);

      if (samples.length === 0) break;

      // On subsequent pages skip the first entry — it duplicates the
      // last timestamp of the previous page used as the window start.
      const newSamples = page === 0 ? samples : samples.slice(1);
      allSamples.push(...newSamples);

      page++;
      if (onProgress) onProgress(allSamples.length, null);

      // If fewer than MAX_RESULTS came back, we have everything
      if (samples.length < MAX_RESULTS) break;

      // Advance the window to just after the last received timestamp
      const lastT = samples[samples.length - 1].t;
      if (lastT >= end) break;

      // Guard: if the window didn't advance (all same timestamp), stop
      if (lastT <= windowStart) break;
      windowStart = new Date(lastT.getTime() + 1000); // +1 s
    }

    // Final deduplication by timestamp (safety net for edge cases)
    const seen    = new Set();
    const unique  = allSamples.filter((d) => {
      const key = d.t.getTime();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    // Sort ascending — ThingSpeak always returns ascending but merges may not
    unique.sort((a, b) => a.t - b.t);

    dataCache.set(cacheKey, unique);

    events.emit(EVENTS.DATA_READY, { channelId, fieldNo, samples: unique });
    return unique;

  } catch (err) {
    events.emit(EVENTS.DATA_ERROR, { channelId, error: err });
    throw err;
  }
}

/**
 * Fetch a small window of recent samples for a sparkline.
 * Always returns at most `points` entries, newest first then reversed.
 * Not cached — sparklines refresh on their own polling cycle.
 *
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {string}        [apiKey]
 * @param {number}        [points=50]
 * @returns {Promise<Sample[]>}
 */
export async function getSparklineData(channelId, fieldNo, apiKey = '', points = 50) {
  const url = feedsUrl(channelId, fieldNo, {
    api_key: apiKey || undefined,
    results: points,
  });
  const raw = await getJSON(url);
  return normaliseFeeds(raw.feeds, fieldNo);
}