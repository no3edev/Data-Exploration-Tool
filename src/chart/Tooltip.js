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
 * Mouse wheel and mousedown events on the overlay rect are forwarded
 * to the chart SVG so D3 zoom continues to work underneath.
 *
 * Usage:
 *   const tooltip = new Tooltip(chart, overlayContainerEl);
 *   tooltip.setLayers(layerMap);   // call after layer changes
 *   tooltip.destroy();
 */

import { events, EVENTS }                               from '../utils/events.js';
import { formatTimestamp, formatWithUnit }              from '../utils/format.js';

// ── Constants ─────────────────────────────────────────────────────────────────

const HAIRLINE_COLOR = '#5a6278';
const DOT_RADIUS     = 4;
const DOT_STROKE     = 2;
const PANEL_OFFSET_X = 14;   // px right of cursor
const PANEL_OFFSET_Y = -12;  // px above cursor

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
    if (this._overlayRect) this._overlayRect.remove();
    if (this._gCursor)     this._gCursor.remove();
    if (this._panel)       this._panel.remove();
  }

  // ── Build ──────────────────────────────────────────────────────────────────

  _build() {
    const svg    = this._chart.getSVG();
    const margin = this._chart.getMargin();
    const { iW, iH } = this._chart.getInnerDims();

    // Group inside the SVG for cursor elements (hairline + dots)
    svg.select('g.tooltip-cursor').remove();
    this._gCursor = svg.append('g')
      .attr('class', 'tooltip-cursor')
      .attr('transform', `translate(${margin.left},${margin.top})`)
      .style('pointer-events', 'none')
      .style('display', 'none');

    // Hairline
    this._hairline = this._gCursor.append('line')
      .attr('class', 'tooltip-hairline')
      .attr('y1', 0)
      .attr('y2', iH)
      .attr('stroke', HAIRLINE_COLOR)
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3 3');

    // Dots group — populated dynamically in _onMove()
    this._gDots = this._gCursor.append('g').attr('class', 'tooltip-dots');

    // Transparent overlay rect — on top to capture mouse events
    svg.select('rect.tooltip-overlay').remove();
    this._overlayRect = svg.append('rect')
      .attr('class', 'tooltip-overlay')
      .attr('transform', `translate(${margin.left},${margin.top})`)
      .attr('width',  iW)
      .attr('height', iH)
      .attr('fill',   'transparent')
      .style('cursor', 'crosshair');

    // HTML panel — floats over the chart via absolute positioning
    if (this._panel) this._panel.remove();
    this._panel = document.createElement('div');
    this._panel.className = 'tooltip-panel';
    this._panel.style.cssText = [
      'position:absolute',
      'pointer-events:none',
      'display:none',
      'z-index:20',
      'background:var(--bg1)',
      'border:1px solid var(--border2)',
      'border-radius:6px',
      'padding:8px 12px',
      'font-size:12px',
      'color:var(--text0)',
      'min-width:160px',
      'box-shadow:0 4px 16px rgba(0,0,0,.4)',
      'white-space:nowrap',
    ].join(';');
    this._wrapEl.style.position = 'relative';
    this._wrapEl.appendChild(this._panel);

    this._attachEvents(iW, iH, margin);
  }

  // ── Event wiring ───────────────────────────────────────────────────────────

  _attachEvents(iW, iH, margin) {
    this._overlayRect
      .on('mousemove',  (e) => this._onMove(e, iW, iH, margin))
      .on('mouseleave', ()  => this._onLeave())
      .on('mouseenter', ()  => this._show());

    // Forward wheel events through so D3 zoom still works
    this._overlayRect.on('wheel.tooltip', (e) => {
      const chartSvg = this._chart.getSVG().node();
      chartSvg.dispatchEvent(new WheelEvent('wheel', {
        bubbles:    true,
        cancelable: true,
        deltaX:     e.deltaX,
        deltaY:     e.deltaY,
        deltaMode:  e.deltaMode,
        clientX:    e.clientX,
        clientY:    e.clientY,
        shiftKey:   e.shiftKey,
        ctrlKey:    e.ctrlKey,
      }));
    }, { passive: true });

    // Forward mousedown so drag-to-pan still works
    this._overlayRect.on('mousedown.tooltip', (e) => {
      const chartSvg = this._chart.getSVG().node();
      chartSvg.dispatchEvent(new MouseEvent('mousedown', {
        bubbles:  true,
        clientX:  e.clientX,
        clientY:  e.clientY,
        button:   e.button,
        buttons:  e.buttons,
        shiftKey: e.shiftKey,
      }));
    });
  }

  // ── Mouse handlers ─────────────────────────────────────────────────────────

  _onMove(e, iW, iH, margin) {
    const samples = this._chart._samples;
    const xs      = this._chart.getXScale();
    const ys      = this._chart.getYScale();
    if (!samples?.length || !xs || !ys) return;

    const [mx, my] = d3.pointer(e, this._overlayRect.node());
    if (mx < 0 || mx > iW || my < 0 || my > iH) {
      this._onLeave();
      return;
    }

    // Bisect to nearest sample
    const tCursor  = xs.invert(mx);
    const idx      = this._bisect(samples, tCursor, 1);
    const s0       = samples[idx - 1];
    const s1       = samples[idx];
    const nearest  = !s1 || (tCursor - s0.t < s1.t - tCursor) ? s0 : s1;
    if (!nearest) return;

    const cx = xs(nearest.t);
    const cy = ys(nearest.v);

    // Hairline position
    this._hairline.attr('x1', cx).attr('x2', cx);

    // Rebuild dots
    this._gDots.selectAll('*').remove();
    this._addDot(cx, cy, '#4f8ef7');

    // Layer dots + values for panel
    const layerValues = {};
    for (const [id, layer] of Object.entries(this._layers)) {
      if (!layer.enabled || !layer.samples?.length) continue;
      const lIdx     = this._bisect(layer.samples, tCursor, 1);
      const l0       = layer.samples[lIdx - 1];
      const l1       = layer.samples[lIdx];
      if (!l0) continue;
      const lNearest = !l1 || (tCursor - l0.t < l1.t - tCursor) ? l0 : l1;
      const lx       = xs(lNearest.t);
      const ly       = ys(lNearest.v);
      if (isFinite(lx) && isFinite(ly)) {
        this._addDot(lx, ly, layer.color);
        layerValues[id] = { v: lNearest.v, label: layer.label, color: layer.color };
      }
    }

    this._updatePanel(e, nearest, layerValues);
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

  _onLeave() {
    this._hide();
    events.emit(EVENTS.CURSOR_LEAVE, null);
  }

  // ── Dot helper ─────────────────────────────────────────────────────────────

  _addDot(cx, cy, color) {
    if (!isFinite(cx) || !isFinite(cy)) return;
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
        <span class="tt-value">${formatWithUnit(lv.v, unit)}</span>
      </div>`
    ).join('');

    this._panel.innerHTML =
      `<div class="tt-time">${formatTimestamp(nearest.t)}</div>
       <div class="tt-row">
         <span class="tt-swatch" style="background:#4f8ef7"></span>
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
    if (this._visible) return;
    this._visible = true;
    this._gCursor.style('display', null);
    this._panel.style.display = 'block';
  }

  _hide() {
    if (!this._visible) return;
    this._visible = false;
    this._gCursor.style('display', 'none');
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