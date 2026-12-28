/**
 * thingspeak.js — ThingSpeak REST API adapter
 *
 * The only module that makes network requests to api.thingspeak.com.
 * All other modules receive normalised Sample arrays:  { t: Date, v: number }
 *
 * Public surface:
 *   getChannelInfo(channelId, apiKey, opts)          → ChannelInfo
 *   getLastEntry(channelId, fieldNo, apiKey, opts)   → Sample | null
 *   loadRange(channelId, fieldNo, start, end, opts)  → Sample[]
 *   getChannelSamples(channelId, apiKey, entries, opts) → { fieldNo: Sample[] }
 *
 * Every function accepts opts.signal (AbortSignal). A cancelled call
 * rejects with an error whose name is 'AbortError'.
 *
 * Error messages never contain the request URL or the API key.
 *
 * Cache integration:
 *   getFeed and loadRange check dataCache before fetching and
 *   write results back on success. getChannelInfo is not cached
 *   here — callers cache channel metadata themselves.
 */

import { dataCache, makeCacheKey } from './cache.js';

// ── Constants ─────────────────────────────────────────────────────────────────

const BASE_URL    = 'https://api.thingspeak.com';
const MAX_RESULTS = 8000;   // ThingSpeak hard limit per request
const MAX_PAGES   = 30;     // Upper bound on requests per load (240,000 entries)
const PROBE_SIZE  = 100;    // Entries read when looking for recent values
const TIMEOUT_MS  = 15_000; // Abort fetch after 15 s

// Explicit lower bound for open-ended searches, so ThingSpeak's default
// "last 24 hours" window never applies.
const EARLIEST    = new Date(Date.UTC(2010, 0, 1));

const REFUSED_MSG = 'ThingSpeak refused the request. Check the Channel ID and Read API key.';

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
 * @property {Object}   latest       - { field1: Sample|null, ... } from the newest
 *                                     100 entries; null if the field is blank in all of them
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
 * @property {AbortSignal} [signal]
 */

// ── Internal helpers ──────────────────────────────────────────────────────────

/** The error thrown when the caller cancels a request. */
function abortError() {
  const err = new Error('Request cancelled');
  err.name = 'AbortError';
  return err;
}

/**
 * GET a URL and return parsed JSON. The timeout covers the whole
 * response, including the body.
 * @param {string}      url
 * @param {AbortSignal} [signal]  Caller's cancellation signal
 * @returns {Promise<*>}
 */
async function getJSON(url, signal) {
  if (signal?.aborted) throw abortError();

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TIMEOUT_MS);
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });

  try {
    const res = await fetch(url, { signal: controller.signal });

    if ([400, 401, 403, 404].includes(res.status)) throw new Error(REFUSED_MSG);
    if (res.status === 429) throw new Error('ThingSpeak rate limit reached. Try again shortly.');
    if (!res.ok) throw new Error(`ThingSpeak API error ${res.status}`);

    let data;
    try {
      data = await res.json();
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new Error('Invalid response from ThingSpeak');
    }

    // ThingSpeak signals some refusals in the body: -1, or a 4xx status field
    if (data === -1 || String(data?.status ?? '').startsWith('4')) {
      throw new Error(REFUSED_MSG);
    }
    return data;

  } catch (err) {
    if (signal?.aborted) throw abortError();
    if (timedOut) throw new Error(`ThingSpeak did not respond within ${TIMEOUT_MS / 1000}s`);
    if (err.name === 'TypeError') throw new Error('Network error: could not reach ThingSpeak');
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

/**
 * Convert a Date or ISO string to the format ThingSpeak expects:
 * "YYYY-MM-DD HH:MM:SS" (UTC). feedsUrl() does the URL encoding.
 * @param {Date|string} d
 * @returns {string}
 */
function toThingSpeakDate(d) {
  const date = d instanceof Date ? d : new Date(d);
  const pad  = (n) => String(n).padStart(2, '0');
  return (
    date.getUTCFullYear()        + '-' +
    pad(date.getUTCMonth() + 1)  + '-' +
    pad(date.getUTCDate())       + ' ' +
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
 * @param {number|string|null} fieldNo   null → all fields (feeds.json)
 * @param {object}        params    - Query string key/value pairs
 * @returns {string}
 */
function feedsUrl(channelId, fieldNo, params) {
  const id      = encodeURIComponent(channelId);
  const path    = fieldNo === null ? 'feeds' : `fields/${encodeURIComponent(fieldNo)}`;
  const base    = `${BASE_URL}/channels/${id}/${path}.json`;
  const qstring = Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return qstring ? `${base}?${qstring}` : base;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Fetch channel metadata and the latest value of each field.
 * Uses the feeds endpoint, which accepts a Read API key (the channel
 * settings endpoint needs the account's User API key).
 *
 * @param {number|string} channelId
 * @param {string}        [apiKey]
 * @param {{signal?: AbortSignal}} [opts]
 * @returns {Promise<ChannelInfo>}
 */
export async function getChannelInfo(channelId, apiKey = '', { signal } = {}) {
  const url = feedsUrl(channelId, null, { api_key: apiKey, results: PROBE_SIZE });
  const raw = await getJSON(url, signal);
  const ch  = raw?.channel;
  if (!ch) throw new Error(REFUSED_MSG);

  const feeds  = Array.isArray(raw.feeds) ? raw.feeds : [];
  const fields = {};
  const latest = {};
  for (let i = 1; i <= 8; i++) {
    const key = `field${i}`;
    if (!ch[key]) continue;
    fields[key] = ch[key];
    latest[key] = normaliseFeeds(feeds, i).pop() ?? null;
  }

  return {
    id:          ch.id,
    name:        ch.name        || `Channel ${channelId}`,
    description: ch.description || '',
    createdAt:   ch.created_at,
    updatedAt:   ch.updated_at,
    lastEntryAt: feeds.length ? feeds[feeds.length - 1].created_at : null,
    fields,
    entryCount:  ch.last_entry_id || 0,
    latest,
  };
}

/**
 * Find the most recent entry in which this field has a value.
 * Reads a small page first, then searches further back in full pages
 * if the newest entries are blank for this field.
 *
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {string}        [apiKey]
 * @param {{signal?: AbortSignal}} [opts]
 * @returns {Promise<Sample|null>}  null if no value was found
 */
export async function getLastEntry(channelId, fieldNo, apiKey = '', { signal } = {}) {
  let params = { api_key: apiKey, results: PROBE_SIZE };
  let previousOldest = Infinity;

  for (let page = 0; page < MAX_PAGES; page++) {
    const raw     = await getJSON(feedsUrl(channelId, fieldNo, params), signal);
    const feeds   = Array.isArray(raw?.feeds) ? raw.feeds : [];
    const samples = normaliseFeeds(feeds, fieldNo);

    if (samples.length > 0) return samples[samples.length - 1];
    if (feeds.length < params.results) return null;   // no older entries

    let oldest = new Date(feeds[0].created_at).getTime();
    // A full page within one second cannot be paged through; step past it
    if (params.end && oldest >= previousOldest) oldest = previousOldest - 1000;
    previousOldest = oldest;

    params = {
      api_key: apiKey,
      start:   toThingSpeakDate(EARLIEST),
      end:     toThingSpeakDate(new Date(oldest)),
      results: MAX_RESULTS,
    };
  }
  return null;
}

/**
 * Load all samples within a date/time range.
 *
 * ThingSpeak returns the NEWEST 8000 entries of a range, so pages are
 * requested from `end` backwards: each page's oldest timestamp becomes
 * the next page's end. The overlap is removed by entry_id.
 *
 * At most MAX_PAGES requests are made. If older data remains, the
 * returned array has `truncated === true` and is not cached.
 *
 * @param {number|string} channelId
 * @param {number|string} fieldNo
 * @param {Date}          start
 * @param {Date}          end
 * @param {RangeOptions}  [opts]
 * @returns {Promise<Sample[] & {truncated: boolean}>}
 */
export async function loadRange(channelId, fieldNo, start, end, opts = {}) {
  const {
    apiKey      = '',
    useCache    = true,
    onProgress  = null,
    signal,
  } = opts;

  if (signal?.aborted) throw abortError();

  const cacheKey = makeCacheKey(channelId, fieldNo, start, end);

  if (useCache) {
    const hit = dataCache.get(cacheKey);
    if (hit) return hit;
  }


  const startMs = new Date(start).getTime();
  const entries = new Map();   // entry_id → raw feed entry
  let   pageEnd = new Date(end).getTime();
  let   truncated = false;

  try {
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) {
        truncated = true;
        break;
      }

      const url = feedsUrl(channelId, fieldNo, {
        api_key:  apiKey,
        start:    toThingSpeakDate(new Date(startMs)),
        end:      toThingSpeakDate(new Date(pageEnd)),
        results:  MAX_RESULTS,
      });

      const raw   = await getJSON(url, signal);
      const feeds = Array.isArray(raw?.feeds) ? raw.feeds : [];
      const before = entries.size;
      for (const f of feeds) entries.set(f.entry_id ?? f.created_at, f);

      if (onProgress) onProgress(entries.size, null);

      // Count raw entries: blank values must not end pagination early
      if (feeds.length < MAX_RESULTS) break;

      const oldest = new Date(feeds[0].created_at).getTime();
      if (oldest <= startMs) break;

      if (entries.size === before) {
        // A full page within one second: step past it and report the gap
        truncated = true;
        pageEnd = oldest - 1000;
        if (pageEnd < startMs) break;
      } else {
        pageEnd = oldest;
      }
    }

    const ordered = [...entries.values()].sort(
      (a, b) => (new Date(a.created_at) - new Date(b.created_at)) || (a.entry_id - b.entry_id)
    );
    const samples = normaliseFeeds(ordered, fieldNo);
    samples.truncated = truncated;

    if (!truncated) dataCache.set(cacheKey, samples);

    return samples;

  } catch (err) {
    throw err;
  }
}

/**
 * Fetch the most recent entries of a channel with all fields, in one request.
 * A field that is blank in all of those entries gets an empty array.
 * Not cached.
 *
 * @param {number|string} channelId
 * @param {string}        [apiKey]
 * @param {number}        [entries=200]
 * @param {{signal?: AbortSignal}} [opts]
 * @returns {Promise<Object<number, Sample[]>>}  keyed by field number 1–8
 */
export async function getChannelSamples(channelId, apiKey = '', entries = 200, { signal } = {}) {
  const url   = feedsUrl(channelId, null, { api_key: apiKey, results: entries });
  const raw   = await getJSON(url, signal);
  const feeds = Array.isArray(raw?.feeds) ? raw.feeds : [];
  const byField = {};
  for (let i = 1; i <= 8; i++) byField[i] = normaliseFeeds(feeds, i);
  return byField;
}
