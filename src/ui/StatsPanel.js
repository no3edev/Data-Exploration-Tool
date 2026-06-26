/**
 * StatsPanel.js — Status bar statistics for the visible range
 *
 * Subscribes to ZOOM_CHANGE and recomputes statistics from the visible
 * slice of the primary series after every pan or zoom (throttled to RAF).
 *
 * Optionally highlights the value under the cursor on CURSOR_MOVE.
 *
 * Writes into pre-existing statusbar DOM elements by id — it does not
 * create or remove any DOM nodes.
 *
 * Expected statusbar elements (ids):
 *   #s-range    Visible time range duration  e.g. "24h 0m"
 *   #s-count    Sample count                 e.g. "1,442"
 *   #s-min      Minimum value
 *   #s-max      Maximum value
 *   #s-mean     Mean value
 *   #s-std      Standard deviation
 *
 * Usage:
 *   const stats = new StatsPanel(chart);
 *   stats.setData(samples);      // call after new data loads
 *   stats.setUnit('°C');         // optional unit suffix
 *   stats.destroy();
 */

import { events, EVENTS }                       from '../utils/events.js';
import { formatDurationShort, formatFixed,
         formatCount, formatWithUnit }           from '../utils/format.js';
import { throttleRaf }                          from '../utils/dom.js';

// ── Element id map ────────────────────────────────────────────────────────────

const EL = {
  range: '#s-range',
  count: '#s-count',
  min:   '#s-min',
  max:   '#s-max',
  mean:  '#s-mean',
  std:   '#s-std',
};

export class StatsPanel {
  /**
   * @param {object} chart   ChartEngine instance
   * @param {object} [opts]
   * @param {string} [opts.unit]   Value unit suffix e.g. '°C'
   */
  constructor(chart, opts = {}) {
    this._chart    = chart;
    this._opts     = { unit: '', ...opts };
    this._samples  = [];
    this._els      = {};

    // Resolve DOM elements — silently skip missing ones
    for (const [key, selector] of Object.entries(EL)) {
      this._els[key] = document.querySelector(selector);
    }

    this._computeRaf = throttleRaf(() => this._compute());

    this._unsubZoom   = events.on(EVENTS.ZOOM_CHANGE,  () => this._computeRaf());
    this._unsubReset  = events.on(EVENTS.ZOOM_RESET,   () => this._computeRaf());
    this._unsubCursor = events.on(EVENTS.CURSOR_MOVE,  ({ t, values }) => this._onCursor(t, values));
    this._unsubLeave  = events.on(EVENTS.CURSOR_LEAVE, () => this._onCursorLeave());

    this._cursorActive = false;
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Set the primary sample array.
   * Triggers an immediate recompute.
   * @param {Array<{t:Date,v:number}>} samples
   */
  setData(samples) {
    this._samples = Array.isArray(samples) ? samples : [];
    this._compute();
  }

  /**
   * Update the unit suffix displayed after numeric values.
   * @param {string} unit
   */
  setUnit(unit) {
    this._opts.unit = unit || '';
    this._compute();
  }

  /**
   * Tear down all event subscriptions.
   */
  destroy() {
    this._computeRaf.cancel();
    this._unsubZoom();
    this._unsubReset();
    this._unsubCursor();
    this._unsubLeave();
  }

  // ── Compute ────────────────────────────────────────────────────────────────

  _compute() {
    if (this._cursorActive) return;   // don't overwrite cursor display mid-hover

    const xs = this._chart.getXScale();
    if (!xs || !this._samples.length) {
      this._clear();
      return;
    }

    const [xMin, xMax] = xs.domain();

    // Slice to visible range
    const visible = this._samples.filter(
      (d) => d.t >= xMin && d.t <= xMax
    );

    if (visible.length === 0) {
      this._clear();
      return;
    }

    // Duration of visible range
    const spanMs = xMax - xMin;
    this._setText('range', formatDurationShort(spanMs));

    // Count
    this._setText('count', formatCount(visible.length));

    // Min / max / mean / std dev
    const stats = _computeStats(visible);
    const unit  = this._opts.unit;
    const dp    = _adaptiveDecimals(stats.max - stats.min);

    this._setText('min',  formatWithUnit(stats.min,    unit, 4));
    this._setText('max',  formatWithUnit(stats.max,    unit, 4));
    this._setText('mean', formatWithUnit(stats.mean,   unit, 4));
    this._setText('std',  formatFixed(stats.stddev, dp));
  }

  // ── Cursor highlight ───────────────────────────────────────────────────────

  /**
   * While the cursor is over the chart, briefly show the cursor value
   * in the mean slot and suppress normal stat updates.
   */
  _onCursor(t, values) {
    this._cursorActive = true;
    const unit = this._opts.unit;
    if (values?.raw !== undefined) {
      this._setText('mean', formatWithUnit(values.raw, unit, 4));
    }
  }

  _onCursorLeave() {
    this._cursorActive = false;
    this._compute();
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  _setText(key, text) {
    if (this._els[key]) this._els[key].textContent = text;
  }

  _clear() {
    Object.keys(EL).forEach((key) => this._setText(key, '—'));
  }
}

// ── Pure stat helpers ─────────────────────────────────────────────────────────

/**
 * Compute min, max, mean, and population std dev for a sample slice.
 * Single-pass Welford's algorithm for numerical stability.
 * @param {Array<{v:number}>} samples
 * @returns {{ min: number, max: number, mean: number, stddev: number, count: number }}
 */
function _computeStats(samples) {
  let min   =  Infinity;
  let max   = -Infinity;
  let mean  = 0;
  let m2    = 0;
  const n   = samples.length;

  for (let i = 0; i < n; i++) {
    const v   = samples[i].v;
    if (v < min) min = v;
    if (v > max) max = v;
    const delta = v - mean;
    mean += delta / (i + 1);
    m2   += delta * (v - mean);   // Welford update
  }

  const stddev = n > 1 ? Math.sqrt(m2 / n) : 0;
  return { min, max, mean, stddev, count: n };
}

/**
 * Choose decimal places for std dev based on the value range.
 * @param {number} range   max - min
 * @returns {number}
 */
function _adaptiveDecimals(range) {
  if (range >= 100)  return 1;
  if (range >= 1)    return 2;
  if (range >= 0.1)  return 3;
  return 4;
}