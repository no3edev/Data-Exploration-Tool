/**
 * ConnectScreen.js — Channels and their fields
 *
 * Connect, disconnect, reconnect and forget channels, and choose which of
 * their fields the dashboard shows. A view over the connection store: every change is written to the store
 * at once, and the store decides what is saved on the device.
 *
 * Usage:
 *   const screen = new ConnectScreen(viewEl);
 *   screen.destroy();
 */

import { connections } from '../data/connections.js';
import { deleteSessions } from '../data/session.js';
import { el }          from '../utils/dom.js';
import { formatWithUnit } from '../utils/format.js';

export class ConnectScreen {
  /**
   * @param {HTMLElement} root
   * @param {object} [opts]
   * @param {object} [opts.store]  ConnectionStore (replaceable for testing)
   */
  constructor(root, { store = connections } = {}) {
    this._expanded   = new Set();   // channel IDs showing their fields
    this._forgetting = null;        // channel ID awaiting confirmation
    this._root     = root;
    this._store    = store;
    this._requests = new Set();   // { channelId, controller }
    this._formOpen = store.list().length === 0;

    this._build();
    this._render();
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
      cls: 'connect-form',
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

    this._emptyEl = el('p', { cls: 'screen-lead', text: 'No channels connected yet.' });

    this._previousEl = el('div', { cls: 'connect-list' });
    this._previousSection = el('div', {
      cls: 'connect-previous',
      children: [el('h2', { cls: 'connect-name', text: 'Previously connected' }), this._previousEl],
    });

    const remember = el('div', {
      cls: 'connect-remember-block',
      children: [
        el('label', {
          cls: 'connect-remember',
          children: [this._rememberBox, el('span', {
            text: 'Remember on this device (saves your keys in this browser)',
          })],
        }),
        this._rememberError,
      ],
    });

    const footer = el('div', { cls: 'screen-actions is-pinned', children: [this._openBtn] });

    this._root.textContent = '';
    this._root.appendChild(el('div', {
      cls: 'screen-scroll',
      children: [el('div', {
        cls: 'screen',
        children: [
          el('h1', { cls: 'screen-title', text: 'Channels' }),
          el('p', { cls: 'screen-lead', text: 'Add a ThingSpeak channel by its ID. Use Fields to choose what the dashboard shows.' }),
          el('div', {
            cls: 'connect-layout',
            children: [
              el('div', { children: [this._form, this._addBtn, remember] }),
              el('div', { children: [this._emptyEl, this._listEl, this._previousSection] }),
            ],
          }),
          footer,
        ],
      })],
    }));
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    const channels = this._store.list();
    const previous = this._store.listPrevious();
    const showForm = this._formOpen || channels.length === 0;

    this._listEl.textContent = '';
    channels.forEach((c) => this._listEl.appendChild(this._channelCard(c)));
    this._previousEl.textContent = '';
    previous.forEach((c) => this._previousEl.appendChild(this._previousCard(c)));
    this._previousSection.hidden = previous.length === 0;

    this._form.hidden    = !showForm;
    this._addBtn.hidden  = showForm;
    this._emptyEl.hidden = channels.length > 0;
    this._updateOpenButton();
  }

  _updateOpenButton() {
    const n = this._store.getFields().length;
    this._openBtn.disabled    = n === 0;
    this._openBtn.textContent = n === 0 ? 'Explore' : `Explore (${n} field${n === 1 ? '' : 's'})`;
  }

  _button(text, onClick) {
    const button = el('button', { cls: 'tbtn', attrs: { type: 'button' }, text });
    button.addEventListener('click', onClick);
    return button;
  }

  _card(channel, buttons, children = []) {
    const count = channel.fields.length;
    return el('section', {
      cls: 'connect-card',
      dataset: { channel: channel.channelId },
      children: [
        el('div', {
          cls: 'connect-card-head',
          children: [
            el('div', {
              children: [
                el('h2', { cls: 'connect-name', text: channel.name }),
                el('p', { cls: 'screen-lead',
                  text: `Channel ${channel.channelId}, ${channel.apiKey ? 'with Read key' : 'public'}, ${count} field${count === 1 ? '' : 's'}` }),
              ],
            }),
            el('div', { cls: 'connect-card-actions', children: buttons }),
          ],
        }),
        ...children,
      ],
    });
  }

  _channelCard(channel) {
    const id = channel.channelId;
    const label = () => {
      const n = this._store.get(id).fields.filter((f) => f.selected).length;
      return `Fields (${n} of ${channel.fields.length})`;
    };

    const rows = el('div', { children: channel.fields.map((f) => this._fieldRow(channel, f, () => {
      toggle.textContent = label();
      this._updateOpenButton();
    })) });
    rows.hidden = !this._expanded.has(id);

    const toggle = this._button(label(), () => {
      rows.hidden = !rows.hidden;
      toggle.setAttribute('aria-expanded', String(!rows.hidden));
      if (rows.hidden) {
        this._expanded.delete(id);
      } else {
        this._expanded.add(id);
        this._refreshLatest(id);
      }
    });
    toggle.setAttribute('aria-expanded', String(!rows.hidden));

    const disconnect = this._button('Disconnect', () => {
      this._abortRequests(id);
      this._expanded.delete(id);
      this._store.disconnect(id);
      this._render();
    });

    return this._card(channel, [toggle, disconnect], [rows]);
  }

  _previousCard(channel) {
    const id = channel.channelId;

    if (this._forgetting === id) {
      const confirm = this._button('Forget', () => {
        this._abortRequests(id);
        this._forgetting = null;
        this._store.forget(id);
        deleteSessions(id);
        this._render();
      });
      const cancel = this._button('Cancel', () => {
        this._forgetting = null;
        this._render();
      });
      return this._card(channel, [confirm, cancel], [el('p', { cls: 'connect-error', attrs: { role: 'alert' },
        text: 'Forget this channel? Its key, field choices, annotations and saved views will be erased.' })]);
    }

    const error = el('p', { cls: 'connect-error', attrs: { role: 'alert' } });
    const reconnect = this._button('Reconnect', async () => {
      const request = { channelId: id, controller: new AbortController() };
      this._requests.add(request);
      reconnect.disabled    = true;
      reconnect.textContent = 'Connecting…';
      error.textContent     = '';
      try {
        await this._store.reconnect(id, { signal: request.controller.signal });
        this._render();
      } catch (err) {
        if (err.name !== 'AbortError') error.textContent = err.message;
        reconnect.disabled    = false;
        reconnect.textContent = 'Reconnect';
      } finally {
        this._requests.delete(request);
      }
    });
    const forget = this._button('Forget', () => {
      this._forgetting = id;
      this._render();
    });

    return this._card(channel, [reconnect, forget], [error]);
  }

  _fieldRow(channel, field, onToggle) {
    const box = el('input', { attrs: { type: 'checkbox' } });
    box.checked = field.selected;

    const unit = el('input', {
      cls: 'connect-input connect-unit',
      attrs: { type: 'text', placeholder: 'unit', 'aria-label': `Unit for ${field.label}` },
    });
    unit.value = field.unit;

    const row = el('div', {
      cls: 'connect-field',
      dataset: { field: field.fieldNo },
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
        el('div', { cls: 'field-latest', children: [
          el('span', { cls: 'field-value' }),
          el('span', { cls: 'field-date' }),
        ] }),
      ],
    });
    row.classList.toggle('selected', field.selected);
    _showLatest(row, field, field.unit);

    box.addEventListener('change', () => {
      this._store.setSelected(channel.channelId, field.fieldNo, box.checked);
      row.classList.toggle('selected', box.checked);
      onToggle();
    });
    unit.addEventListener('change', () => {
      this._store.setUnit(channel.channelId, field.fieldNo, unit.value);
      _showLatest(row, field, unit.value.trim());
    });
    // The rest of the row ticks the box too; the label and inputs act on their own
    row.addEventListener('click', (e) => {
      if (!e.target.closest('input, label')) box.click();
    });

    return row;
  }

  // ── Requests ───────────────────────────────────────────────────────────────

  _abortRequests(channelId) {
    this._requests.forEach((r) => {
      if (r.channelId === channelId) r.controller.abort();
    });
  }

  /** Saved channels carry no latest readings: fetch them when first shown. */
  async _refreshLatest(channelId) {
    const channel = this._store.get(channelId);
    if (!channel?.fields.some((f) => f.latest === undefined)) return;
    if ([...this._requests].some((r) => r.channelId === channelId)) return;

    const request = { channelId, controller: new AbortController() };
    this._requests.add(request);
    try {
      await this._store.add(channelId, channel.apiKey, { signal: request.controller.signal });
      this._render();
    } catch (err) {
      if (err.name === 'AbortError') return;
      this._listEl.querySelector(`[data-channel="${channelId}"]`)
        ?.appendChild(el('p', { cls: 'connect-error', text: `Could not refresh: ${err.message}` }));
    } finally {
      this._requests.delete(request);
    }
  }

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
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Write a field's latest reading and its date into its row. */
function _showLatest(row, field, unit) {
  const value = row.querySelector('.field-value');
  const date  = row.querySelector('.field-date');
  value.textContent = field.latest === undefined ? '…'
    : field.latest === null ? 'no recent value' : formatWithUnit(field.latest.v, unit);
  date.textContent = field.latest
    ? field.latest.t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : '';
}
