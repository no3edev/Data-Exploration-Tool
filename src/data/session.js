/**
 * session.js — Save, load, and export explorer session state
 *
 * Persists to localStorage, one session per channel and field. The state
 * carries a version so future schema changes can migrate or discard it.
 * A session from the earlier single-slot format is moved to its field's
 * own slot the first time that field is loaded.
 *
 * Session state shape:
 * {
 *   version:       number,
 *   savedAt:       string (ISO),
 *   channelId:     number,
 *   fieldNo:       number,
 *   dateRange: {
 *     preset:      string | null,   e.g. '24h', '7d'
 *     start:       string (ISO) | null,
 *     end:         string (ISO) | null,
 *   },
 *   analysisLayers: [
 *     { id: string, enabled: boolean, params: object }
 *   ],
 *   annotations: [
 *     { id, t, label, category, color, comment }
 *   ],
 *   zoomTransform: { k: number, x: number, y: number } | null,
 *   displayMode:    string,
 *   rawDataVisible: boolean,
 *   minMax:         boolean,
 * }
 */

// ── Constants ─────────────────────────────────────────────────────────────────

const LEGACY_KEY      = 'ts-explorer-session';   // single slot, before per-field
const CURRENT_VERSION = 1;

const sessionKey = (channelId, fieldNo) => `${LEGACY_KEY}:${channelId}:${fieldNo}`;

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Write a value to localStorage, silently ignoring storage errors.
 * @param {string} key
 * @param {string} value
 * @returns {boolean} true if saved successfully
 */
function storageSave(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (_) {
    // Quota exceeded or storage unavailable
    return false;
  }
}

/**
 * Read a value from localStorage, returning null on any error.
 * @param {string} key
 * @returns {string|null}
 */
function storageLoad(key) {
  try {
    return localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

/**
 * Delete a key from localStorage silently.
 * @param {string} key
 */
function storageDelete(key) {
  try {
    localStorage.removeItem(key);
  } catch (_) {}
}

// ── Serialisation ─────────────────────────────────────────────────────────────

/**
 * Prepare a session state object for storage.
 * Converts Date objects to ISO strings and stamps the save time.
 * @param {object} state
 * @returns {object}  Plain JSON-safe object
 */
function serialiseState(state) {
  return {
    version:        CURRENT_VERSION,
    savedAt:        new Date().toISOString(),
    channelId:      state.channelId      ?? null,
    fieldNo:        state.fieldNo        ?? 1,
    dateRange: {
      preset: state.dateRange?.preset ?? null,
      start:  state.dateRange?.start instanceof Date
                ? state.dateRange.start.toISOString()
                : (state.dateRange?.start ?? null),
      end:    state.dateRange?.end instanceof Date
                ? state.dateRange.end.toISOString()
                : (state.dateRange?.end ?? null),
    },
    analysisLayers: (state.analysisLayers ?? []).map((layer) => ({
      id:      layer.id,
      enabled: Boolean(layer.enabled),
      params:  { ...layer.params },
    })),
    annotations: (state.annotations ?? []).map((ann) => ({
      id:       ann.id,
      t:        ann.t instanceof Date ? ann.t.toISOString() : ann.t,
      label:    ann.label    ?? '',
      category: ann.category ?? 'Note',
      color:    ann.color    ?? '#a78bfa',
      comment:  ann.comment  ?? '',
    })),
    zoomTransform: state.zoomTransform
      ? {
          k: state.zoomTransform.k,
          x: state.zoomTransform.x,
          y: state.zoomTransform.y,
        }
      : null,
    displayMode:    state.displayMode ?? 'realtime',
    rawDataVisible: state.rawDataVisible !== false,
    minMax:         Boolean(state.minMax),
  };
}

/**
 * Restore a serialised session object back to live types.
 * Converts ISO strings to Date objects.
 * Returns null if the data is missing or from an incompatible version.
 * @param {object} raw   Parsed JSON object
 * @returns {object|null}
 */
function deserialiseState(raw) {
  if (!raw || typeof raw !== 'object') return null;

  // Version check — discard sessions from future or incompatible versions
  if (raw.version !== CURRENT_VERSION) {
    console.warn(
      `[session] Discarding session v${raw.version} (expected v${CURRENT_VERSION})`
    );
    return null;
  }

  return {
    version:   raw.version,
    savedAt:   raw.savedAt,
    channelId: raw.channelId ?? null,
    fieldNo:   raw.fieldNo   ?? 1,
    dateRange: {
      preset: raw.dateRange?.preset ?? null,
      start:  raw.dateRange?.start  ? new Date(raw.dateRange.start) : null,
      end:    raw.dateRange?.end    ? new Date(raw.dateRange.end)   : null,
    },
    analysisLayers: (raw.analysisLayers ?? []).map((layer) => ({
      id:      layer.id,
      enabled: Boolean(layer.enabled),
      params:  { ...layer.params },
    })),
    annotations: (raw.annotations ?? []).map((ann) => ({
      id:       ann.id,
      t:        ann.t ? new Date(ann.t) : null,
      label:    ann.label    ?? '',
      category: ann.category ?? 'Note',
      color:    ann.color    ?? '#a78bfa',
      comment:  ann.comment  ?? '',
    })),
    zoomTransform: raw.zoomTransform ?? null,
    displayMode:    raw.displayMode   ?? 'realtime',
    rawDataVisible: raw.rawDataVisible !== false,
    minMax:         Boolean(raw.minMax),
  };
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Save the explorer state for its channel and field.
 *
 * @param {object} state   Current explorer state (see shape above)
 * @returns {boolean}      true if saved successfully
 */
export function saveSession(state) {
  const serialised = serialiseState(state);
  const json       = JSON.stringify(serialised, null, 0); // compact for storage
  const ok         = storageSave(sessionKey(serialised.channelId, serialised.fieldNo), json);

  return ok;
}

/**
 * Load the saved session of one field.
 * Returns null if no session exists or it cannot be deserialised.
 *
 * @param {number} channelId
 * @param {number} fieldNo
 * @returns {object|null}
 */
export function loadSession(channelId, fieldNo) {
  const key   = sessionKey(channelId, fieldNo);
  const state = readState(key) ?? moveLegacy(key, channelId, fieldNo);
  return state;
}

/** Read and check the state under a key; unreadable entries are deleted. */
function readState(key) {
  const raw = storageLoad(key);
  if (!raw) return null;

  let state = null;
  try {
    state = deserialiseState(JSON.parse(raw));
  } catch (_) {
    console.warn('[session] Could not parse stored session — discarding.');
  }
  if (!state) storageDelete(key);
  return state;
}

/** Move an old single-slot session to this field's key, if it is this field's. */
function moveLegacy(key, channelId, fieldNo) {
  const state = readState(LEGACY_KEY);
  if (!state || state.channelId !== channelId || state.fieldNo !== fieldNo) return null;
  // Delete the old copy only once the new one is safely written
  if (storageSave(key, JSON.stringify(serialiseState(state)))) storageDelete(LEGACY_KEY);
  return state;
}

/**
 * Erase everything saved for a channel: view settings and annotations of
 * all its fields, including an old single-slot session.
 * @param {number} channelId
 */
export function deleteSessions(channelId) {
  const prefix = `${LEGACY_KEY}:${channelId}:`;
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix))
      .forEach(storageDelete);
  } catch (_) {
    return;   // storage unavailable: nothing was saved
  }
  if (readState(LEGACY_KEY)?.channelId === Number(channelId)) storageDelete(LEGACY_KEY);
}

// ── JSON Export ───────────────────────────────────────────────────────────────

/**
 * Build the full export payload and trigger a file download.
 *
 * The exported JSON contains:
 *   - Channel metadata
 *   - Raw samples for the visible range
 *   - All active analysis layer outputs
 *   - Annotations
 *   - Computed statistics for the visible range
 *   - Active filter configuration
 *   - App metadata (zoom, mode, timestamp)
 *
 * @param {object} opts
 * @param {object}   opts.channelInfo      From thingspeak.getChannelInfo()
 * @param {number}   opts.fieldNo
 * @param {object}   opts.dateRange        { start: Date, end: Date, preset: string|null }
 * @param {Sample[]} opts.rawSamples       Full loaded sample array
 * @param {Sample[]} opts.visibleSamples   Samples within current zoom window
 * @param {object}   opts.analysisLayers   { [id]: { label, params, samples } }
 * @param {object[]} opts.annotations
 * @param {object}   opts.statistics       { min, max, mean, stddev, count }
 * @param {object}   opts.zoomTransform    { k, x, y } | null
 * @param {string}   opts.displayMode
 */
export function exportJSON(opts) {
  const {
    channelInfo,
    fieldNo,
    dateRange,
    rawSamples       = [],
    visibleSamples   = [],
    analysisLayers   = {},
    annotations      = [],
    statistics       = {},
    zoomTransform    = null,
    displayMode      = 'realtime',
  } = opts;

  const fieldKey   = `field${fieldNo}`;
  const fieldLabel = channelInfo?.fields?.[fieldKey] ?? fieldKey;

  // Serialise analysis layers — include samples for active layers only
  const layersOut = {};
  for (const [id, layer] of Object.entries(analysisLayers)) {
    if (!layer.enabled) continue;
    layersOut[id] = {
      label:   layer.label,
      params:  layer.params,
      samples: (layer.samples ?? []).map((d) => ({
        t: d.t.toISOString(),
        v: d.v,
      })),
    };
  }

  const payload = {
    export_version: '1.0',
    generated_at:   new Date().toISOString(),

    channel: {
      id:          channelInfo?.id    ?? null,
      name:        channelInfo?.name  ?? 'Unknown',
      field:       fieldNo,
      field_label: fieldLabel,
    },

    query: {
      start:   dateRange?.start instanceof Date
                 ? dateRange.start.toISOString()
                 : (dateRange?.start ?? null),
      end:     dateRange?.end instanceof Date
                 ? dateRange.end.toISOString()
                 : (dateRange?.end ?? null),
      preset:  dateRange?.preset ?? null,
      results: rawSamples.length,
    },

    raw_samples: rawSamples.map((d) => ({
      t: d.t.toISOString(),
      v: d.v,
    })),

    analysis_layers: layersOut,

    annotations: annotations.map((ann) => ({
      id:       ann.id,
      t:        ann.t instanceof Date ? ann.t.toISOString() : ann.t,
      label:    ann.label,
      category: ann.category,
      color:    ann.color,
      comment:  ann.comment,
    })),

    statistics: {
      visible_range: {
        start: visibleSamples[0]?.t.toISOString()                     ?? null,
        end:   visibleSamples[visibleSamples.length - 1]?.t.toISOString() ?? null,
      },
      count:  statistics.count  ?? visibleSamples.length,
      min:    statistics.min    ?? null,
      max:    statistics.max    ?? null,
      mean:   statistics.mean   ?? null,
      stddev: statistics.stddev ?? null,
    },

    filters: {
      active_layers: Object.keys(layersOut),
      display_mode:  displayMode,
    },

    metadata: {
      zoom_transform: zoomTransform,
      app_version:    '1.0.0',
    },
  };

  // Trigger download
  const json     = JSON.stringify(payload, null, 2);
  const blob     = new Blob([json], { type: 'application/json' });
  const url      = URL.createObjectURL(blob);
  const filename = [
    channelInfo?.name ?? `channel-${channelInfo?.id}`,
    fieldLabel,
    new Date().toISOString().slice(0, 10),
  ]
    .join('-')
    .replace(/[^a-z0-9-_]/gi, '_')
    .toLowerCase() + '.json';

  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Default state factory ─────────────────────────────────────────────────────

/**
 * Return a blank session state — used when no saved session exists
 * or after the user resets.
 *
 * @param {object} [overrides]
 * @returns {object}
 */
export function defaultState(overrides = {}) {
  return {
    version:        CURRENT_VERSION,
    channelId:      null,
    fieldNo:        1,
    dateRange:      { preset: '30d', start: null, end: null },
    analysisLayers: [],
    annotations:    [],
    zoomTransform:  null,
    displayMode:    'realtime',
    rawDataVisible: true,
    minMax:         false,
    ...overrides,
  };
}