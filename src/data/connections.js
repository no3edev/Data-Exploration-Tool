/**
 * connections.js — The ThingSpeak channels the user has connected
 *
 * Holds each channel's ID, Read API key, field list and which fields are
 * ticked. A disconnected channel is kept, with its key, ticks and units,
 * until it is forgotten. Draws nothing.
 *
 * Keys live in memory only, unless setRemember(true) is called, which
 * saves the connections to localStorage on this device. Keys are never
 * logged, exported or put into cache keys.
 *
 * Usage:
 *   await connections.add('3402648', '');          // public channel
 *   connections.setSelected(3402648, 1, true);
 *   connections.getFields();                       // ticked fields only
 *   connections.disconnect(3402648);               // kept as a past channel
 *   await connections.reconnect(3402648);
 *   connections.forget(3402648);                   // erased
 */

import { getChannelInfo } from './thingspeak.js';
import { dataCache }      from './cache.js';

const STORAGE_KEY = 'ts-connections:v1';

const PALETTE = [
  '#5aa2ff', '#3ddc97', '#ffc93c', '#ff6fae',
  '#b08cff', '#ff8f45', '#2fd6e0', '#ff6b6b',
];

// Earlier palettes, in the same order: saved copies are moved to the current colours
const OLD_PALETTES = [
  ['#4f8ef7', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb923c', '#22d3ee', '#f87171'],
  ['#8fb0d6', '#93bf9e', '#d4b26a', '#cf93a6', '#ab9fd0', '#d69470', '#77bdba', '#d4837a'],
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
   * Check a channel with ThingSpeak and add it. A new field starts ticked.
   * Adding a known channel again, connected or not, connects it and updates
   * its key and field names, keeping ticks and units.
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
        selected: old?.selected ?? true,
        latest:   info.latest?.[fieldKey] ?? null,
      };
    });

    if (existing && existing.apiKey !== key) this._cache.invalidate(id);
    this._channels.set(id, { channelId: id, apiKey: key, name: info.name, fields });
    this._save();
    return this.get(id);
  }

  /** Disconnect a channel: hide it and drop its cached readings. */
  disconnect(channelId) {
    const channel = this._channels.get(Number(channelId));
    if (!channel || channel.disconnected) return;
    channel.disconnected = true;
    channel.fields.forEach((f) => { delete f.latest; });
    this._cache.invalidate(channel.channelId);
    this._save();
  }

  /**
   * Connect a past channel again with its saved key.
   * @param {number|string} channelId
   * @param {{signal?: AbortSignal}} [opts]
   * @returns {Promise<object>} The connection
   * @throws  if the channel is unknown, or ThingSpeak refuses the request
   */
  async reconnect(channelId, opts = {}) {
    const channel = this._channels.get(Number(channelId));
    if (!channel) throw new Error('This channel is no longer saved.');
    return this.add(channel.channelId, channel.apiKey, opts);
  }

  /** Erase a channel: its key, field choices and cached readings. */
  forget(channelId) {
    if (!this._channels.delete(Number(channelId))) return;
    this._cache.invalidate(Number(channelId));
    this._save();
  }

  /** @returns {object|null} A copy of one connected channel */
  get(channelId) {
    const channel = this._channels.get(Number(channelId));
    return channel && !channel.disconnected ? structuredClone(channel) : null;
  }

  /** @returns {object[]} Copies of the connected channels, in the order added */
  list() {
    return structuredClone(this._connected());
  }

  /** @returns {object[]} Copies of the disconnected channels */
  listPrevious() {
    return structuredClone([...this._channels.values()].filter((c) => c.disconnected));
  }

  // ── Fields ─────────────────────────────────────────────────────────────────

  setSelected(channelId, fieldNo, selected) {
    this._update(channelId, fieldNo, { selected: Boolean(selected) });
  }

  setUnit(channelId, fieldNo, unit) {
    this._update(channelId, fieldNo, { unit: String(unit ?? '').trim() });
  }

  /**
   * The ticked fields of the connected channels, grouped by channel order. Each entry
   * has the same keys as an entry of CHANNELS in config.js, plus
   * channelName and color.
   */
  getFields() {
    return this._connected().flatMap((c) =>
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

  _connected() {
    return [...this._channels.values()].filter((c) => !c.disconnected);
  }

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
        for (const f of c.fields) {
          for (const old of OLD_PALETTES) {
            const i = old.indexOf(f.color);
            if (i >= 0) f.color = PALETTE[i];
          }
        }
        this._channels.set(c.channelId, c);
      }
      this._remember = true;
    } catch (_) {
      // Storage unavailable or unreadable: start with nothing connected
    }
  }
}

export const connections = new ConnectionStore();
