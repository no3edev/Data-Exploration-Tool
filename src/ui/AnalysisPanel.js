/**
 * AnalysisPanel.js — Analysis layer toggles and parameter sliders
 *
 * Reads all registered modules from analysis/registry.js and renders:
 *   - A checkbox toggle per module (enable / disable the overlay)
 *   - A collapsible parameter slider row per param (same .srow / .sval
 *     pattern as the existing Curve Explorer project)
 *
 * Emits:
 *   EVENTS.LAYER_TOGGLE  { id, enabled, params }   on checkbox change
 *   EVENTS.LAYER_PARAMS  { id, params }            on slider input
 *
 * Does not import ChartEngine, thingspeak, or session — pure UI.
 *
 * Usage:
 *   const panel = new AnalysisPanel(containerEl);
 *   panel.setLayerState({ ma: { enabled: true, params: { window: 30 } } });
 *   panel.destroy();
 */

import { events, EVENTS }   from '../utils/events.js';
import { list, defaultParams } from '../analysis/registry.js';
import { el, div, listen }  from '../utils/dom.js';

export class AnalysisPanel {
  /**
   * @param {HTMLElement} containerEl  Element to render the panel section into
   */
  constructor(containerEl) {
    this._container = containerEl;
    this._cleanups  = [];

    // Whether the primary raw data series is visible
    this._rawDataVisible = true;

    // Local state: { [id]: { enabled: boolean, params: object } }
    this._state = {};

    // Initialise state from registry defaults (all disabled)
    for (const mod of list()) {
      this._state[mod.id] = {
        enabled: false,
        params:  defaultParams(mod.id),
      };
    }

    this._render();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Restore layer state from session (e.g. after session load).
   * Only updates layers that are registered — ignores unknown ids.
   * Re-renders sliders to reflect restored param values.
   *
   * @param {object} layerState  { [id]: { enabled, params } }
   */
  setLayerState(layerState) {
    for (const [id, saved] of Object.entries(layerState)) {
      if (!this._state[id]) continue;
      this._state[id] = {
        enabled: Boolean(saved.enabled),
        params:  { ...defaultParams(id), ...saved.params },
      };
    }
    this._syncToDOM();
  }

  /**
   * Return a snapshot of the current layer state.
   * Used by Explorer when building session save payload.
   * @returns {object}  { [id]: { enabled, params } }
   */
  getLayerState() {
    return JSON.parse(JSON.stringify(this._state));
  }

  /**
   * Programmatically set the raw data toggle state.
   * Used by session restore.
   * @param {boolean} visible
   */
  setRawDataVisible(visible) {
    this._rawDataVisible = Boolean(visible);
    if (this._rawCheckEl) {
      this._rawCheckEl.checked = this._rawDataVisible;
      this._rawSwatch.style.opacity = this._rawDataVisible ? '1' : '0.35';
      this._rawCheckEl.closest('.analysis-module')
        .classList.toggle('enabled', this._rawDataVisible);
    }
    events.emit(EVENTS.RAW_DATA_TOGGLE, { visible: this._rawDataVisible });
  }

  /**
   * Return current raw data visibility — for session save.
   * @returns {boolean}
   */
  getRawDataVisible() {
    return this._rawDataVisible;
  }

  /**
   * Remove event listeners and clear the container.
   */
  destroy() {
    this._cleanups.forEach((fn) => fn());
    this._cleanups = [];
    this._container.innerHTML = '';
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    this._container.innerHTML = '';
    this._rows = {};   // { [id]: { checkEl, swatch, paramRows: [{sliderEl, valEl, def}] } }

    this._container.appendChild(el('p', {
      cls:  'analysis-note',
      text: 'Calculations use all loaded readings, not only the zoomed view. '
          + 'Window and distance settings count readings, not minutes.',
    }));

    // ── Raw data toggle (always first) ────────────────────────────────────────
    const rawRoot   = div('analysis-module' + (this._rawDataVisible ? ' enabled' : ''));
    const rawHeader = div('analysis-header');

    this._rawSwatch = el('span', {
      cls:   'analysis-swatch',
      style: { background: 'var(--field, #5aa2ff)', opacity: this._rawDataVisible ? '1' : '0.35' },
    });

    const rawCheckId   = 'analysis-toggle-raw';
    this._rawCheckEl   = el('input', { attrs: { type: 'checkbox', id: rawCheckId } });
    this._rawCheckEl.checked = this._rawDataVisible;

    const rawLabel = el('label', {
      cls:   'analysis-label',
      attrs: { for: rawCheckId },
      text:  'Raw data',
      title: 'Show or hide the original sensor readings',
    });

    this._cleanups.push(
      listen(this._rawCheckEl, 'change', () => {
        this._rawDataVisible = this._rawCheckEl.checked;
        rawRoot.classList.toggle('enabled', this._rawDataVisible);
        this._rawSwatch.style.opacity = this._rawDataVisible ? '1' : '0.35';
        events.emit(EVENTS.RAW_DATA_TOGGLE, { visible: this._rawDataVisible });
      })
    );

    rawHeader.appendChild(this._rawSwatch);
    rawHeader.appendChild(this._rawCheckEl);
    rawHeader.appendChild(rawLabel);
    rawRoot.appendChild(rawHeader);
    this._container.appendChild(rawRoot);

    // ── Divider ───────────────────────────────────────────────────────────────
    this._container.appendChild(div('analysis-divider'));

    // ── Analysis modules ──────────────────────────────────────────────────────
    const modules = list();
    if (modules.length === 0) {
      this._container.appendChild(
        el('p', { cls: 'analysis-empty', text: 'No analysis modules registered.' })
      );
      return;
    }

    modules.forEach((mod) => {
      const state   = this._state[mod.id];
      const rowData = this._buildModuleRow(mod, state);
      this._rows[mod.id] = rowData;
      this._container.appendChild(rowData.rootEl);
    });
  }

  // ── Module row ─────────────────────────────────────────────────────────────

  /**
   * Build the full DOM structure for one analysis module:
   *   [color swatch] [checkbox] Label        ← header row
   *   [slider row per param]                 ← collapsible params
   */
  _buildModuleRow(mod, state) {
    const rootEl = div('analysis-module');
    if (state.enabled) rootEl.classList.add('enabled');

    // ── Header row ────────────────────────────────────────────────────────────
    const header = div('analysis-header');

    // Colour swatch
    const swatch = el('span', {
      cls:   'analysis-swatch',
      style: { background: mod.color, opacity: state.enabled ? '1' : '0.35' },
    });

    // Checkbox + label
    const checkId = `analysis-toggle-${mod.id}`;
    const checkEl = el('input', {
      attrs: { type: 'checkbox', id: checkId },
    });
    checkEl.checked = state.enabled;

    const labelEl = el('label', {
      cls:   'analysis-label',
      attrs: { for: checkId },
      text:  mod.label,
    });

    this._cleanups.push(
      listen(checkEl, 'change', () => this._onToggle(mod.id, checkEl.checked))
    );

    header.appendChild(swatch);
    header.appendChild(checkEl);
    header.appendChild(labelEl);
    rootEl.appendChild(header);
    if (mod.info) this._addInfo(mod, header, rootEl);

    // ── Parameter slider rows ─────────────────────────────────────────────────
    const paramRows = [];

    if (mod.params.length > 0) {
      const paramsWrap = div('analysis-params');
      // Collapse params when disabled
      paramsWrap.style.display = state.enabled ? '' : 'none';

      mod.params.forEach((def) => {
        const { rowEl, sliderEl, valEl } = this._buildParamRow(mod, def, state.params[def.key]);
        paramRows.push({ sliderEl, valEl, def });
        paramsWrap.appendChild(rowEl);
      });

      rootEl.appendChild(paramsWrap);
      this._cleanups.push(() => {}); // placeholder slot
      // Store reference so toggle can show/hide
      rootEl._paramsWrap = paramsWrap;
    }

    return { rootEl, checkEl, swatch, paramRows };
  }

  // ── Explanation ────────────────────────────────────────────────────────────

  /**
   * Add an ⓘ button that shows or hides the module's explanation. It works
   * whether or not the module is enabled.
   * mod.info: array of paragraphs (string) and bullet lists (string[]).
   */
  _addInfo(mod, header, rootEl) {
    const textId = `analysis-info-${mod.id}`;
    const textEl = el('div', {
      cls:   'analysis-info-text',
      attrs: { id: textId },
      children: mod.info.map((block) => Array.isArray(block)
        ? el('ul', { children: block.map((item) => el('li', { text: item })) })
        : el('p', { text: block })),
    });
    textEl.hidden = true;

    const button = el('button', {
      cls:   'analysis-info-btn',
      text:  'ⓘ',
      attrs: {
        type:            'button',
        'aria-label':    `About ${mod.label}`,
        'aria-expanded': 'false',
        'aria-controls': textId,
      },
    });
    this._cleanups.push(listen(button, 'click', () => {
      textEl.hidden = !textEl.hidden;
      button.setAttribute('aria-expanded', String(!textEl.hidden));
    }));

    header.appendChild(button);
    rootEl.appendChild(textEl);
  }

  // ── Slider row ─────────────────────────────────────────────────────────────

  _buildParamRow(mod, def, currentValue) {
    const rowEl   = div('srow');
    const label   = el('label', { text: def.label });
    const sliderEl = el('input', {
      cls:   'analysis-slider',
      attrs: {
        type: 'range',
        min:   def.min,
        max:   def.max,
        step:  def.step,
        value: currentValue ?? def.defaultValue,
      },
    });
    const fmt    = def.fmt ?? ((v) => `${v}${def.unit ? ' ' + def.unit : ''}`);
    const valEl  = el('span', {
      cls:  'sval',
      text: fmt(currentValue ?? def.defaultValue),
    });

    this._cleanups.push(
      listen(sliderEl, 'input', () => {
        const v = parseFloat(sliderEl.value);
        valEl.textContent = fmt(v);
        this._onParamChange(mod.id, def.key, v);
      })
    );

    rowEl.appendChild(label);
    rowEl.appendChild(sliderEl);
    rowEl.appendChild(valEl);
    return { rowEl, sliderEl, valEl };
  }

  // ── Interaction handlers ───────────────────────────────────────────────────

  _onToggle(id, enabled) {
    this._state[id].enabled = enabled;

    const rowData = this._rows[id];
    if (rowData) {
      rowData.rootEl.classList.toggle('enabled', enabled);
      rowData.swatch.style.opacity = enabled ? '1' : '0.35';

      // Show/hide params
      const paramsWrap = rowData.rootEl._paramsWrap;
      if (paramsWrap) paramsWrap.style.display = enabled ? '' : 'none';
    }

    events.emit(EVENTS.LAYER_TOGGLE, {
      id,
      enabled,
      params: { ...this._state[id].params },
    });
  }

  _onParamChange(id, key, value) {
    this._state[id].params[key] = value;

    events.emit(EVENTS.LAYER_PARAMS, {
      id,
      params: { ...this._state[id].params },
    });
  }

  // ── DOM sync (session restore) ─────────────────────────────────────────────

  /**
   * After setLayerState(), push the restored values back into the DOM
   * elements that were already rendered.
   */
  _syncToDOM() {
    for (const [id, state] of Object.entries(this._state)) {
      const rowData = this._rows[id];
      if (!rowData) continue;

      // Checkbox
      rowData.checkEl.checked = state.enabled;
      rowData.rootEl.classList.toggle('enabled', state.enabled);
      rowData.swatch.style.opacity = state.enabled ? '1' : '0.35';

      // Params visibility
      const paramsWrap = rowData.rootEl._paramsWrap;
      if (paramsWrap) paramsWrap.style.display = state.enabled ? '' : 'none';

      // Slider values
      rowData.paramRows.forEach(({ sliderEl, valEl, def }) => {
        const v   = state.params[def.key] ?? def.defaultValue;
        sliderEl.value    = v;
        const fmt = def.fmt ?? ((val) => `${val}${def.unit ? ' ' + def.unit : ''}`);
        valEl.textContent = fmt(v);
      });
    }
  }
}