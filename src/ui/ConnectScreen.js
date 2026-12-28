/**
 * ConnectScreen.js — Connect ThingSpeak channels and choose fields
 *
 * A view over the connection store: every change is written to the store
 * at once, and the store decides what is saved on the device.
 *
 * Usage:
 *   const screen = new ConnectScreen(viewEl);
 *   screen.destroy();
 */

import { connections } from '../data/connections.js';
import { el }          from '../utils/dom.js';
import { formatWithUnit } from '../utils/format.js';

export class ConnectScreen {
  /**
   * @param {HTMLElement} root
   * @param {object} [opts]
   * @param {object} [opts.store]  ConnectionStore (replaceable for testing)
   */
  constructor(root, { store = connections } = {}) {
    this._root     = root;
    this._store    = store;
    this._requests = new Set();   // { channelId, controller }
    this._formOpen = store.list().length === 0;

    this._build();
    this._render();
    this._refreshSaved();
  }

  destroy() {
    this._requests.forEach((r) => r.controller.abort());
    this._requests.clear();
    this._root.textContent = '';
  }

  // ── Build ──────────────────────────────────────────────────────────────────

  _build() {
    this._listEl = el('div', { cls: 'connect-list' });

    this._idInput = el('input', {
      cls: 'connect-input',
      attrs: { type: 'text', inputmode: 'numeric', autocomplete: 'off', id: 'connect-id' },
    });
    this._keyInput = el('input', {
      cls: 'connect-input',
      attrs: { type: 'password', autocomplete: 'off', id: 'connect-key' },
    });
    this._submitBtn = el('button', { cls: 'tbtn connect-primary', attrs: { type: 'submit' }, text: 'Connect' });
    this._formError = el('p', { cls: 'connect-error', attrs: { role: 'alert' } });

    this._form = el('form', {
      cls: 'connect-card connect-form',
      children: [
        el('label', { cls: 'connect-label', attrs: { for: 'connect-id' }, text: 'Channel ID' }),
        this._idInput,
        el('label', { cls: 'connect-label', attrs: { for: 'connect-key' },
          text: 'Read API key (leave empty for a public channel)' }),
        this._keyInput,
        this._submitBtn,
        this._formError,
      ],
    });
    this._form.addEventListener('submit', (e) => {
      e.preventDefault();
      this._connect();
    });

    this._addBtn = el('button', { cls: 'tbtn', attrs: { type: 'button' }, text: '+ Add another channel' });
    this._addBtn.addEventListener('click', () => {
      this._formOpen = true;
      this._render();
      this._idInput.focus();
    });

    this._rememberBox = el('input', { attrs: { type: 'checkbox', id: 'connect-remember' } });
    this._rememberBox.checked = this._store.remember;
    this._rememberError = el('p', { cls: 'connect-error', attrs: { role: 'alert' } });
    this._rememberBox.addEventListener('change', () => {
      const ok = this._store.setRemember(this._rememberBox.checked);
      this._rememberBox.checked = this._store.remember;
      this._rememberError.textContent = ok ? '' : 'This browser would not change the saved copy.';
    });

    this._openBtn = el('button', { cls: 'tbtn connect-primary', attrs: { type: 'button' } });
    this._openBtn.addEventListener('click', () => { location.hash = '#dashboard'; });

    const footer = el('div', {
      cls: 'connect-footer',
      children: [
        el('label', {
          cls: 'connect-remember',
          children: [this._rememberBox, el('span', {
            text: 'Remember on this device (saves your keys in this browser)',
          })],
        }),
        this._rememberError,
        this._openBtn,
      ],
    });

    this._root.textContent = '';
    this._root.appendChild(el('div', {
      cls: 'connect-scroll',
      children: [el('div', {
        cls: 'connect-inner',
        children: [
          el('h1', { cls: 'dash-title', text: 'Connect your channels' }),
          el('p', { cls: 'dash-subtitle', text: 'Then tick the fields to show on the dashboard.' }),
          this._listEl,
          this._addBtn,
          this._form,
          footer,
        ],
      })],
    }));
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    const channels = this._store.list();
    const showForm = this._formOpen || channels.length === 0;

    this._listEl.textContent = '';
    channels.forEach((c) => this._listEl.appendChild(this._channelCard(c)));

    this._form.hidden   = !showForm;
    this._addBtn.hidden = showForm;
    this._updateOpenButton();
  }

  _channelCard(channel) {
    const remove = el('button', { cls: 'tbtn', attrs: { type: 'button' }, text: 'Disconnect' });
    remove.addEventListener('click', () => {
      this._requests.forEach((r) => {
        if (r.channelId === channel.channelId) r.controller.abort();
      });
      this._store.remove(channel.channelId);
      this._render();
    });

    const head = el('div', {
      cls: 'connect-card-head',
      children: [
        el('div', {
          children: [
            el('h2', { cls: 'connect-name', text: channel.name }),
            el('p', { cls: 'dash-subtitle',
              text: `Channel ${channel.channelId} · ${channel.apiKey ? 'with Read key' : 'public'}` }),
          ],
        }),
        remove,
      ],
    });

    return el('section', {
      cls: 'connect-card',
      dataset: { channel: channel.channelId },
      children: [head, ...channel.fields.map((f) => this._fieldRow(channel, f))],
    });
  }

  _fieldRow(channel, field) {
    const box = el('input', { attrs: { type: 'checkbox' } });
    box.checked = field.selected;
    box.addEventListener('change', () => {
      this._store.setSelected(channel.channelId, field.fieldNo, box.checked);
      this._updateOpenButton();
    });

    const unit = el('input', {
      cls: 'connect-input connect-unit',
      attrs: { type: 'text', placeholder: 'unit', 'aria-label': `Unit for ${field.label}` },
    });
    unit.value = field.unit;
    const latest = el('span', { cls: 'connect-latest', text: _latestText(field, field.unit) });
    unit.addEventListener('change', () => {
      this._store.setUnit(channel.channelId, field.fieldNo, unit.value);
      latest.textContent = _latestText(field, unit.value.trim());
    });

    return el('div', {
      cls: 'connect-field',
      children: [
        el('label', {
          cls: 'connect-field-name',
          children: [
            box,
            el('span', { cls: 'connect-dot', style: { background: field.color } }),
            el('span', { text: field.label }),
          ],
        }),
        unit,
        latest,
      ],
    });
  }

  _updateOpenButton() {
    const n = this._store.getFields().length;
    this._openBtn.disabled    = n === 0;
    this._openBtn.textContent = n === 0
      ? 'Open dashboard'
      : `Open dashboard (${n} field${n === 1 ? '' : 's'})`;
  }

  // ── Requests ───────────────────────────────────────────────────────────────

  async _connect() {
    const request = { channelId: Number(this._idInput.value), controller: new AbortController() };
    this._requests.add(request);
    this._submitBtn.disabled    = true;
    this._submitBtn.textContent = 'Connecting…';
    this._formError.textContent = '';

    try {
      await this._store.add(this._idInput.value, this._keyInput.value,
        { signal: request.controller.signal });
      this._idInput.value  = '';
      this._keyInput.value = '';
      this._formOpen       = false;
      this._render();
    } catch (err) {
      if (err.name !== 'AbortError') this._formError.textContent = err.message;
    } finally {
      this._requests.delete(request);
      this._submitBtn.disabled    = false;
      this._submitBtn.textContent = 'Connect';
    }
  }

  /** Saved channels carry no latest readings: fetch them again. */
  _refreshSaved() {
    this._store.list()
      .filter((c) => c.fields.some((f) => f.latest === undefined))
      .forEach(async (c) => {
        const request = { channelId: c.channelId, controller: new AbortController() };
        this._requests.add(request);
        try {
          await this._store.add(c.channelId, c.apiKey, { signal: request.controller.signal });
          this._render();
        } catch (err) {
          if (err.name === 'AbortError') return;
          this._listEl.querySelector(`[data-channel="${c.channelId}"]`)
            ?.appendChild(el('p', { cls: 'connect-error', text: `Could not refresh: ${err.message}` }));
        } finally {
          this._requests.delete(request);
        }
      });
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function _latestText(field, unit) {
  if (field.latest === undefined) return '…';
  if (field.latest === null)      return 'no recent value';
  const date = field.latest.t.toLocaleDateString(undefined,
    { day: 'numeric', month: 'short', year: 'numeric' });
  return `${formatWithUnit(field.latest.v, unit)} · ${date}`;
}
