/**
 * connections.js — The ThingSpeak channels the user has connected
 *
 * Holds each channel's ID, Read API key, field list and which fields are
 * ticked. Draws nothing.
 *
 * Keys live in memory only, unless setRemember(true) is called, which
 * saves the connections to localStorage on this device. Keys are never
 * logged, exported or put into cache keys.
 *
 * Usage:
 *   await connections.add('3402648', '');          // public channel
 *   connections.setSelected(3402648, 1, true);
 *   connections.getFields();                       // ticked fields only
 *   connections.remove(3402648);
 */

import { getChannelInfo } from './thingspeak.js';
import { dataCache }      from './cache.js';

const STORAGE_KEY = 'ts-connections:v1';

const PALETTE = [
  '#4f8ef7', '#34d399', '#fbbf24', '#f472b6',
  '#a78bfa', '#fb923c', '#22d3ee', '#f87171',
];

const MAX_UNIT_LENGTH = 8;   // longer bracketed text is treated as part of the name

/**
 * Split "Temperature (°C)" into a label and a unit.
 * @param {string} name
 * @returns {{ label: string, unit: string }}
 */
export function splitUnit(name) {
  const match = /^(.*?)\s*[([]([^()[\]]+)[)\]]\s*$/.exec(name ?? '');
  if (match && match[1] && match[2].trim().length <= MAX_UNIT_LENGTH) {
    return { label: match[1].trim(), unit: match[2].trim() };
  }
  return { label: String(name ?? '').trim(), unit: '' };
}

export class ConnectionStore {
  /**
   * @param {object}   [deps]        Replaceable for testing
   * @param {function} [deps.fetchInfo]
   * @param {function} [deps.getStorage]
   * @param {object}   [deps.cache]
   */
  constructor({
    fetchInfo  = getChannelInfo,
    getStorage = () => globalThis.localStorage,
    cache      = dataCache,
  } = {}) {
    this._fetchInfo  = fetchInfo;
    this._getStorage = getStorage;
    this._cache      = cache;
    this._channels   = new Map();   // channelId → connection
    this._remember   = false;
    this._restore();
  }

  // ── Channels ───────────────────────────────────────────────────────────────

  /**
   * Check a channel with ThingSpeak and add it. Adding a connected channel
   * again updates its key and field names, keeping ticks and units.
   * @param {number|string} channelId
   * @param {string}        [apiKey]
   * @param {{signal?: AbortSignal}} [opts]
   * @returns {Promise<object>} The connection
   * @throws  if the ID is not a number, or ThingSpeak refuses the request
   */
  async add(channelId, apiKey = '', opts = {}) {
    const text = String(channelId ?? '').trim();
    if (!/^\d+$/.test(text)) throw new Error('The Channel ID must be a number.');
    const id  = Number(text);
    const key = String(apiKey ?? '').trim();

    const info  = await this._fetchInfo(id, key, opts);
    const names = Object.entries(info.fields ?? {});
    if (names.length === 0) throw new Error('This channel has no named fields.');

    const existing = this._channels.get(id);
    let colourNo = [...this._channels.values()]
      .reduce((n, c) => n + c.fields.length, 0);

    const fields = names.map(([fieldKey, name]) => {
      const fieldNo = Number(fieldKey.replace('field', ''));
      const old     = existing?.fields.find((f) => f.fieldNo === fieldNo);
      return {
        fieldNo,
        name,
        ...splitUnit(name),
        ...(old && { unit: old.unit }),
        color:    old?.color ?? PALETTE[colourNo++ % PALETTE.length],
        selected: old?.selected ?? false,
        latest:   info.latest?.[fieldKey] ?? null,
      };
    });

    if (existing && existing.apiKey !== key) this._cache.invalidate(id);
    this._channels.set(id, { channelId: id, apiKey: key, name: info.name, fields });
    this._save();
    return this.get(id);
  }

  /** Disconnect a channel: forget its key and its cached readings. */
  remove(channelId) {
    if (!this._channels.delete(Number(channelId))) return;
    this._cache.invalidate(Number(channelId));
    this._save();
  }

  /** @returns {object|null} A copy of one connection */
  get(channelId) {
    const channel = this._channels.get(Number(channelId));
    return channel ? structuredClone(channel) : null;
  }

  /** @returns {object[]} Copies of all connections, in the order added */
  list() {
    return structuredClone([...this._channels.values()]);
  }

  // ── Fields ─────────────────────────────────────────────────────────────────

  setSelected(channelId, fieldNo, selected) {
    this._update(channelId, fieldNo, { selected: Boolean(selected) });
  }

  setUnit(channelId, fieldNo, unit) {
    this._update(channelId, fieldNo, { unit: String(unit ?? '').trim() });
  }

  /**
   * The ticked fields of all channels, grouped by channel order. Each entry
   * has the same keys as an entry of CHANNELS in config.js, plus
   * channelName and color.
   */
  getFields() {
    return [...this._channels.values()].flatMap((c) =>
      c.fields.filter((f) => f.selected).map((f) => ({
        id:          c.channelId,
        apiKey:      c.apiKey,
        channelName: c.name,
        field:       f.fieldNo,
        label:       f.label,
        unit:        f.unit,
        color:       f.color,
      }))
    );
  }

  // ── Remember on this device ────────────────────────────────────────────────

  get remember() { return this._remember; }

  /**
   * Turn saving on or off. Turning it off erases the saved copy.
   * @returns {boolean} false if the browser would not save or erase
   */
  setRemember(on) {
    this._remember = Boolean(on);
    if (this._remember) return this._save();
    try {
      this._getStorage().removeItem(STORAGE_KEY);
      return true;
    } catch (_) {
      return false;
    }
  }

  // ── Private ────────────────────────────────────────────────────────────────

  _update(channelId, fieldNo, changes) {
    const field = this._channels.get(Number(channelId))
      ?.fields.find((f) => f.fieldNo === Number(fieldNo));
    if (!field) return;
    Object.assign(field, changes);
    this._save();
  }

  _save() {
    if (!this._remember) return true;
    try {
      // `latest` readings are not saved: they would be out of date
      const channels = [...this._channels.values()].map((c) => ({
        ...c,
        fields: c.fields.map(({ latest, ...field }) => field),
      }));
      this._getStorage().setItem(STORAGE_KEY, JSON.stringify(channels));
      return true;
    } catch (_) {
      this._remember = false;   // report the truth: nothing is being saved
      return false;
    }
  }

  _restore() {
    try {
      const saved = JSON.parse(this._getStorage().getItem(STORAGE_KEY));
      if (!Array.isArray(saved)) return;
      for (const c of saved) {
        if (!Number.isInteger(c?.channelId) || !Array.isArray(c.fields)) continue;
        this._channels.set(c.channelId, c);
      }
      this._remember = true;
    } catch (_) {
      // Storage unavailable or unreadable: start with nothing connected
    }
  }
}

export const connections = new ConnectionStore();
