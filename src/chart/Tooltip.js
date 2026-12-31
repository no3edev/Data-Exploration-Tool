/**
 * Tooltip.js — Synchronized cursor, hairline, and value tooltip
 *
 * Attaches to a ChartEngine instance after construction.
 * Renders:
 *   - A vertical hairline at the cursor x position
 *   - A dot on the primary series at the bisected timestamp
 *   - A dot on each active overlay layer at the same timestamp
 *   - A floating HTML panel showing time + all values
 *
 * Emits CURSOR_MOVE and CURSOR_LEAVE on the event bus so other
 * components (e.g. StatsPanel) can react to hover position.
 *
 * Pointer events are read from the chart's container element, which
 * outlives the SVG the chart rebuilds on resize. Nothing is laid over
 * the chart, so zoom, pan and annotation clicks reach it directly.
 *
 * Usage:
 *   const tooltip = new Tooltip(chart, overlayContainerEl);
 *   tooltip.setLayers(layerMap);   // call after layer changes
 *   tooltip.destroy();
 */

import { events, EVENTS }                               from '../utils/events.js';
import { formatTimestamp, formatWithUnit }              from '../utils/format.js';

// ── Constants ─────────────────────────────────────────────────────────────────

const HAIRLINE_COLOR = '#9a9f9c';
const DOT_RADIUS     = 4;
const DOT_STROKE     = 2;
const PANEL_OFFSET_X = 14;   // px right of cursor
const PANEL_OFFSET_Y = -12;  // px above cursor
const MARKER_REACH   = 8;    // px: how close the cursor must be to a marker

export class Tooltip {
  /**
   * @param {object}      chart          ChartEngine instance
   * @param {HTMLElement} wrapEl         The div that wraps the chart SVG.
   *                                     The HTML tooltip panel is appended here.
   * @param {object}      [opts]
   * @param {string}      [opts.unit]    Value unit string e.g. '°C'
   * @param {string}      [opts.label]   Primary series label e.g. 'Temperature'
   */
  constructor(chart, wrapEl, opts = {}) {
    this._chart   = chart;
    this._wrapEl  = wrapEl;
    this._opts    = { unit: '', label: 'Value', ...opts };

    // Layer map: { [id]: { samples, color, label, enabled } }
    this._layers  = {};

    // Bisector on the primary series
    this._bisect  = d3.bisector((d) => d.t).left;

    this._visible = false;
    this._pointer = null;   // { clientX, clientY } while hovering
    this._frame   = null;
    this._gCursor = null;

    this._build();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Update the set of overlay layers shown in the tooltip panel.
   * Call this whenever Explorer adds or removes an analysis layer.
   *
   * @param {object} layerMap  { [id]: { samples, color, label, enabled } }
   */
  setLayers(layerMap) {
    this._layers = layerMap || {};
  }

  /**
   * Update the primary series label and unit (e.g. after channel switch).
   * @param {string} label
   * @param {string} unit
   */
  setMeta(label, unit) {
    this._opts.label = label;
    this._opts.unit  = unit;
  }

  /**
   * Tear down all DOM elements and event listeners.
   */
  destroy() {
    cancelAnimationFrame(this._frame);
    this._unsubscribe();
    for (const [type, handler] of this._listeners) {
      this._wrapEl.removeEventListener(type, handler);
    }
    this._gCursor?.remove();
    this._panel.remove();
  }

  // ── Build ──────────────────────────────────────────────────────────────────

  _build() {
    // HTML panel — floats over the chart via absolute positioning
    this._panel = document.createElement('div');
    this._panel.className = 'tooltip-panel';
    this._panel.style.cssText = [
      'position:absolute',
      'pointer-events:none',
      'display:none',
      'z-index:20',
      'background:var(--bg2)',
      'border:1px solid var(--border2)',
      'border-radius:var(--r)',
      'padding:8px 12px',
      'font-size:12px',
      'color:var(--text0)',
      'min-width:160px',
      'white-space:nowrap',
    ].join(';');
    this._wrapEl.style.position = 'relative';
    this._wrapEl.appendChild(this._panel);

    this._attachEvents();
  }

  /** The cursor group, recreated whenever the chart has rebuilt its SVG. */
  _ensureCursor() {
    const svg    = this._chart.getSVG();
    const margin = this._chart.getMargin();

    if (!this._gCursor || this._gCursor.node().parentNode !== svg.node()) {
      this._gCursor = svg.append('g')
        .attr('class', 'tooltip-cursor')
        .style('pointer-events', 'none')
        .style('display', this._visible ? null : 'none');

      this._hairline = this._gCursor.append('line')
        .attr('class', 'tooltip-hairline')
        .attr('y1', 0)
        .attr('stroke', HAIRLINE_COLOR)
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '3 3');

      // Dots group — populated dynamically in _update()
      this._gDots = this._gCursor.append('g').attr('class', 'tooltip-dots');
    }

    this._gCursor.attr('transform', `translate(${margin.left},${margin.top})`);
    this._hairline.attr('y2', this._chart.getInnerDims().iH);
  }

  // ── Event wiring ───────────────────────────────────────────────────────────

  _attachEvents() {
    const move = (e) => {
      // A held button means panning or dragging: stay out of the way
      if (e.buttons) { this._onLeave(); return; }
      this._pointer = { clientX: e.clientX, clientY: e.clientY };
      this._update();
    };
    const leave = () => this._onLeave();

    this._listeners = [
      ['pointermove',  move],
      ['pointerup',    move],
      ['pointerdown',  leave],
      ['pointerleave', leave],
    ];
    for (const [type, handler] of this._listeners) {
      this._wrapEl.addEventListener(type, handler);
    }

    // Zooming moves the data under a still cursor: redraw after the chart has
    this._unsubscribe = events.on(EVENTS.ZOOM_CHANGE, () => {
      if (!this._visible) return;
      cancelAnimationFrame(this._frame);
      this._frame = requestAnimationFrame(() => this._update());
    });
  }

  // ── Mouse handlers ─────────────────────────────────────────────────────────

  _update() {
    const samples = this._chart._samples;
    const xs      = this._chart.getXScale();
    const ys      = this._chart.getYScale();
    const svgNode = this._chart.getSVG()?.node();
    if (!this._pointer || !samples?.length || !xs || !ys || !svgNode) {
      this._onLeave();
      return;
    }

    const margin     = this._chart.getMargin();
    const { iW, iH } = this._chart.getInnerDims();
    const box        = svgNode.getBoundingClientRect();
    const mx         = this._pointer.clientX - box.left - margin.left;
    const my         = this._pointer.clientY - box.top  - margin.top;
    if (mx < 0 || mx > iW || my < 0 || my > iH) {
      this._onLeave();
      return;
    }

    const tCursor = xs.invert(mx);
    const nearest = this._nearest(samples, tCursor);
    const cx      = xs(nearest.t);

    this._ensureCursor();
    this._hairline.attr('x1', cx).attr('x2', cx);

    // Rebuild dots
    this._gDots.selectAll('*').remove();
    if (this._chart._dataVisible) this._addDot(cx, ys(nearest.v), this._chart.color, iW);

    // Layer dots + values for panel
    const layerValues = {};
    for (const [id, layer] of Object.entries(this._layers)) {
      if (!layer.enabled || !layer.samples?.length) continue;
      // Hidden markers are not reported either
      if (this._chart._layers.get(id)?.markers && !this._chart.isDataVisible()) continue;
      const point = this._nearest(layer.samples, tCursor);
      const lx    = xs(point.t);
      // Markers are isolated events: report one only when the cursor is on it
      if (this._chart._layers.get(id)?.markers && Math.abs(lx - mx) > MARKER_REACH) continue;

      // A layer with its own scale is not in the raw data's unit
      const lScale = this._chart.getLayerYScale(id);
      const ly     = lScale(point.v);
      if (!isFinite(lx) || !isFinite(ly)) continue;

      this._addDot(lx, ly, layer.color, iW);
      layerValues[id] = {
        v:     point.v,
        unit:  lScale === ys ? this._opts.unit : '',
        label: layer.label,
        color: layer.color,
      };
    }

    this._updatePanel(this._pointer, nearest, layerValues);
    this._show();

    events.emit(EVENTS.CURSOR_MOVE, {
      t:      nearest.t,
      values: {
        raw: nearest.v,
        ...Object.fromEntries(
          Object.entries(layerValues).map(([id, lv]) => [id, lv.v])
        ),
      },
    });
  }

  /** The sample closest in time to t. `samples` must be non-empty. */
  _nearest(samples, t) {
    const i      = this._bisect(samples, t);
    const before = samples[i - 1];
    const after  = samples[i];
    if (!before) return after;
    if (!after)  return before;
    return t - before.t < after.t - t ? before : after;
  }

  _onLeave() {
    this._pointer = null;
    if (!this._visible) return;
    this._hide();
  }

  // ── Dot helper ─────────────────────────────────────────────────────────────

  _addDot(cx, cy, color, iW) {
    if (!isFinite(cx) || !isFinite(cy) || cx < 0 || cx > iW) return;
    this._gDots.append('circle')
      .attr('cx',           cx)
      .attr('cy',           cy)
      .attr('r',            DOT_RADIUS)
      .attr('fill',         color)
      .attr('stroke',       'var(--bg1)')
      .attr('stroke-width', DOT_STROKE);
  }

  // ── Tooltip panel ──────────────────────────────────────────────────────────

  _updatePanel(mouseEvent, nearest, layerValues) {
    const unit     = this._opts.unit;
    const rawLabel = this._opts.label;

    const layerRows = Object.values(layerValues).map((lv) =>
      `<div class="tt-row">
        <span class="tt-swatch" style="background:${lv.color}"></span>
        <span class="tt-label">${_esc(lv.label)}</span>
        <span class="tt-value">${formatWithUnit(lv.v, lv.unit)}</span>
      </div>`
    ).join('');

    this._panel.innerHTML =
      `<div class="tt-time">${formatTimestamp(nearest.t)}</div>
       <div class="tt-row">
         <span class="tt-swatch" style="background:${this._chart.color}"></span>
         <span class="tt-label">${_esc(rawLabel)}</span>
         <span class="tt-value">${formatWithUnit(nearest.v, unit)}</span>
       </div>
       ${layerRows}`;

    // Position panel, flipping if it would overflow edges
    const wrapRect = this._wrapEl.getBoundingClientRect();
    const panelW   = this._panel.offsetWidth  || 180;
    const panelH   = this._panel.offsetHeight || 80;
    const wrapW    = this._wrapEl.clientWidth;
    const wrapH    = this._wrapEl.clientHeight;

    let left = mouseEvent.clientX - wrapRect.left + PANEL_OFFSET_X;
    let top  = mouseEvent.clientY - wrapRect.top  + PANEL_OFFSET_Y;

    if (left + panelW > wrapW - 8)  left = left - panelW - PANEL_OFFSET_X * 2;
    if (top < 4)                     top  = top  + panelH + Math.abs(PANEL_OFFSET_Y) * 2;
    if (top + panelH > wrapH - 4)   top  = wrapH - panelH - 4;

    this._panel.style.left = `${Math.max(4, left)}px`;
    this._panel.style.top  = `${Math.max(4, top)}px`;
  }

  // ── Visibility ─────────────────────────────────────────────────────────────

  _show() {
    this._visible = true;
    this._gCursor.style('display', null);
    this._panel.style.display = 'block';
  }

  _hide() {
    if (!this._visible) return;
    this._visible = false;
    this._gCursor?.style('display', 'none');
    this._panel.style.display = 'none';
  }
}

// ── Module helpers ────────────────────────────────────────────────────────────

function _esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}