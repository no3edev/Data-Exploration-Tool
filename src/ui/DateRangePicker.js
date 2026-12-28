/**
 * DateRangePicker.js — Date/time range selector
 *
 * Renders two modes toggled by a segmented control:
 *
 *   Preset mode  — quick buttons: 1h / 6h / 24h / 7d / 30d / All
 *   Custom mode  — two <input type="datetime-local"> with a Load button
 *
 * On selection, resolves the range to { start: Date, end: Date, preset }
 * and emits EVENTS.RANGE_CHANGE. The caller (Explorer) handles the fetch.
 *
 * Presets count back from the anchor (the field's last entry) when one is
 * set with setAnchor(), otherwise from the current time.
 *
 * Also listens for ZOOM_RESET to restore the active preset highlight
 * when the chart double-clicks to reset.
 *
 * Usage:
 *   const picker = new DateRangePicker(containerEl);
 *   picker.setAnchor(lastEntry.t);
 *   picker.setPreset('30d');      // programmatic selection (e.g. from session)
 *   picker.setCustomRange(start, end);
 *   picker.destroy();
 */

import { events, EVENTS }                       from '../utils/events.js';
import { el, div, btn, listen }                 from '../utils/dom.js';
import { toDatetimeLocal, fromDatetimeLocal }   from '../utils/format.js';

// ── Preset definitions ────────────────────────────────────────────────────────

const PRESETS = [
  { key: '1h',  label: '1h',  ms: 60   * 60 * 1000 },
  { key: '6h',  label: '6h',  ms: 6    * 60 * 60 * 1000 },
  { key: '24h', label: '24h', ms: 24   * 60 * 60 * 1000 },
  { key: '7d',  label: '7d',  ms: 7    * 24 * 60 * 60 * 1000 },
  { key: '30d', label: '30d', ms: 30   * 24 * 60 * 60 * 1000 },
  { key: 'all', label: 'All', ms: null },  // ms: null → caller fetches all
];

const DEFAULT_SPAN_MS = 30 * 24 * 60 * 60 * 1000;   // custom input default

export class DateRangePicker {
  /**
   * @param {HTMLElement} containerEl  Element to render into
   * @param {object}      [opts]
   * @param {string}      [opts.defaultPreset]  Initial preset key (default '24h')
   */
  constructor(containerEl, opts = {}) {
    this._container    = containerEl;
    this._opts         = { defaultPreset: '24h', ...opts };
    this._activePreset = null;
    this._anchor       = null;       // Date presets count back from; null → now
    this._mode         = 'preset';   // 'preset' | 'custom'
    this._cleanups     = [];

    this._render();
    this._attachBusListeners();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Set the date that presets count back from, and default the custom
   * inputs to the 30 days up to it. Does not emit RANGE_CHANGE.
   * @param {Date|null} date  Last entry of the field; null → current time
   */
  setAnchor(date) {
    this._anchor = date instanceof Date && !isNaN(date) ? date : null;
    // Leave a custom range the user is working with untouched
    if (this._mode === 'preset') this._fillDefaultInputs();
  }

  /**
   * Programmatically activate a preset (e.g. restoring from session).
   * Switches back to preset mode if needed. Emits RANGE_CHANGE once.
   * @param {string} key  e.g. '24h', '7d', 'all'
   */
  setPreset(key) {
    const preset = PRESETS.find((p) => p.key === key);
    if (!preset) return;
    this._activatePreset(preset, { emit: false });
    if (this._mode === 'preset') this._emitPreset(preset);
    else this._switchMode('preset');   // emits the active preset
  }

  /**
   * Programmatically set a custom range (e.g. restoring from session).
   * Emits RANGE_CHANGE.
   * @param {Date} start
   * @param {Date} end
   */
  setCustomRange(start, end) {
    this._switchMode('custom');
    if (this._startInput) this._startInput.value = toDatetimeLocal(start);
    if (this._endInput)   this._endInput.value   = toDatetimeLocal(end);
    this._emitCustomRange();
  }

  /**
   * Return the currently resolved range without changing state.
   * @returns {{ start: Date, end: Date, preset: string|null }|null}
   */
  getRange() {
    if (this._mode === 'preset' && this._activePreset) {
      return _resolvePreset(this._activePreset, this._anchor);
    }
    if (this._mode === 'custom') {
      return this._resolveCustomInputs();
    }
    return null;
  }

  /**
   * Remove all event listeners and clear the container.
   */
  destroy() {
    this._cleanups.forEach((fn) => fn());
    this._cleanups = [];
    this._container.innerHTML = '';
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    this._container.innerHTML = '';

    // ── Mode toggle (Preset / Custom) ─────────────────────────────────────────
    const modeWrap = div('drp-mode-wrap');

    const presetTab = btn('Preset', {
      cls:   'drp-tab' + (this._mode === 'preset' ? ' active' : ''),
      attrs: { 'data-mode': 'preset' },
    });
    const customTab = btn('Custom', {
      cls:   'drp-tab' + (this._mode === 'custom' ? ' active' : ''),
      attrs: { 'data-mode': 'custom' },
    });

    this._cleanups.push(
      listen(presetTab, 'click', () => this._switchMode('preset')),
      listen(customTab, 'click', () => this._switchMode('custom')),
    );
    modeWrap.appendChild(presetTab);
    modeWrap.appendChild(customTab);
    this._presetTab = presetTab;
    this._customTab = customTab;

    // ── Preset strip ──────────────────────────────────────────────────────────
    this._presetStrip = div('drp-preset-strip');
    PRESETS.forEach((preset) => {
      const b = btn(preset.label, {
        cls:     'drp-preset-btn' + (this._activePreset?.key === preset.key ? ' active' : ''),
        dataset: { key: preset.key },
      });
      this._cleanups.push(
        listen(b, 'click', () => this._activatePreset(preset, { emit: true }))
      );
      this._presetStrip.appendChild(b);
    });

    // ── Custom range inputs ───────────────────────────────────────────────────
    this._customPanel = div('drp-custom-panel');

    const startLabel = el('label', { cls: 'drp-input-label', text: 'From' });
    this._startInput = el('input', {
      cls:   'drp-datetime-input',
      attrs: { type: 'datetime-local' },
    });

    const endLabel = el('label', { cls: 'drp-input-label', text: 'To' });
    this._endInput = el('input', {
      cls:   'drp-datetime-input',
      attrs: { type: 'datetime-local' },
    });

    this._fillDefaultInputs();

    this._loadBtn = btn('Load', { cls: 'drp-load-btn tbtn' });
    this._cleanups.push(
      listen(this._loadBtn, 'click', () => this._emitCustomRange())
    );

    // Allow Enter key in either input to trigger load
    [this._startInput, this._endInput].forEach((inp) => {
      this._cleanups.push(
        listen(inp, 'keydown', (e) => {
          if (e.key === 'Enter') this._emitCustomRange();
        })
      );
    });

    this._customPanel.appendChild(startLabel);
    this._customPanel.appendChild(this._startInput);
    this._customPanel.appendChild(endLabel);
    this._customPanel.appendChild(this._endInput);
    this._customPanel.appendChild(this._loadBtn);

    // ── Assemble ──────────────────────────────────────────────────────────────
    this._container.appendChild(modeWrap);
    this._container.appendChild(this._presetStrip);
    this._container.appendChild(this._customPanel);

    // Apply initial mode visibility
    this._applyModeVisibility();

    // Activate default preset if none already set
    if (!this._activePreset && this._mode === 'preset') {
      const def = PRESETS.find((p) => p.key === this._opts.defaultPreset) ?? PRESETS[2];
      this._activatePreset(def, { emit: false });
    }
  }

  // ── Custom input defaults ──────────────────────────────────────────────────

  _fillDefaultInputs() {
    const last = this._anchor ?? new Date();
    // The inputs hold whole minutes: round the end up so the last entry is kept
    const end = new Date(Math.ceil(last.getTime() / 60_000) * 60_000);
    this._endInput.value   = toDatetimeLocal(end);
    this._startInput.value = toDatetimeLocal(new Date(end - DEFAULT_SPAN_MS));
  }

  // ── Mode switching ─────────────────────────────────────────────────────────

  _switchMode(mode) {
    if (this._mode === mode) return;
    this._mode = mode;

    this._presetTab.classList.toggle('active', mode === 'preset');
    this._customTab.classList.toggle('active', mode === 'custom');

    this._applyModeVisibility();

    // Switching to preset re-emits the active preset range
    if (mode === 'preset' && this._activePreset) {
      this._emitPreset(this._activePreset);
    }
  }

  _applyModeVisibility() {
    this._presetStrip.style.display  = this._mode === 'preset' ? ''      : 'none';
    this._customPanel.style.display  = this._mode === 'custom' ? 'flex'  : 'none';
  }

  // ── Preset activation ──────────────────────────────────────────────────────

  _activatePreset(preset, { emit = true } = {}) {
    this._activePreset = preset;

    // Update button highlight
    this._presetStrip.querySelectorAll('.drp-preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.key === preset.key);
    });

    if (emit) this._emitPreset(preset);
  }

  _emitPreset(preset) {
    const range = _resolvePreset(preset, this._anchor);
    events.emit(EVENTS.RANGE_CHANGE, range);
  }

  // ── Custom range ───────────────────────────────────────────────────────────

  _emitCustomRange() {
    const range = this._resolveCustomInputs();
    if (!range) return;
    events.emit(EVENTS.RANGE_CHANGE, range);
  }

  _resolveCustomInputs() {
    const start = fromDatetimeLocal(this._startInput?.value);
    const end   = fromDatetimeLocal(this._endInput?.value);
    if (!start || !end) return null;
    if (start >= end) {
      this._showError('Start must be before end.');
      return null;
    }
    this._clearError();
    return { start, end, preset: null };
  }

  // ── Error display ──────────────────────────────────────────────────────────

  _showError(msg) {
    let errEl = this._container.querySelector('.drp-error');
    if (!errEl) {
      errEl = el('div', { cls: 'drp-error' });
      this._customPanel.appendChild(errEl);
    }
    errEl.textContent = msg;
  }

  _clearError() {
    const errEl = this._container.querySelector('.drp-error');
    if (errEl) errEl.remove();
  }

  // ── Bus listeners ──────────────────────────────────────────────────────────

  _attachBusListeners() {
    // When the chart resets zoom, restore the active preset highlight
    const unsubReset = events.on(EVENTS.ZOOM_RESET, () => {
      if (this._mode === 'preset' && this._activePreset) {
        this._activatePreset(this._activePreset, { emit: true });
      }
    });
    this._cleanups.push(unsubReset);
  }
}

// ── Module helpers ────────────────────────────────────────────────────────────

/**
 * Resolve a preset definition to a concrete { start, end, preset } range.
 * For 'all', start is null — the caller (thingspeak.getFeed) handles it.
 * @param {{ key: string, ms: number|null }} preset
 * @param {Date|null} anchor  End of the range; null → current time
 * @returns {{ start: Date|null, end: Date, preset: string }}
 */
function _resolvePreset(preset, anchor) {
  const end   = anchor ? new Date(anchor) : new Date();
  const start = preset.ms !== null ? new Date(end - preset.ms) : null;
  return { start, end, preset: preset.key };
}