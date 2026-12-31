/**
 * MinMaxMarkers.js — Visible-range min and max reference lines
 *
 * After every zoom/pan, scans the primary series samples that fall
 * within the current x domain and draws:
 *   - A dashed horizontal line at the min value
 *   - A dashed horizontal line at the max value
 *   - A dot on the series at the exact min/max sample
 *   - A small label callout at the left edge (value + timestamp)
 *
 * Markers reflect only what is visible — they update live as the
 * user pans or zooms.
 *
 * Usage:
 *   const markers = new MinMaxMarkers(chart);
 *   markers.setEnabled(true);
 *   markers.setData(samples);   // call after new data loads
 *   markers.destroy();
 */

import { events, EVENTS }              from '../utils/events.js';
import { formatWithUnit, formatTime }  from '../utils/format.js';
import { throttleRaf }                 from '../utils/dom.js';

// ── Visual constants ──────────────────────────────────────────────────────────

const COLOR_MIN    = '#93bf9e';   // green
const COLOR_MAX    = '#dc8f86';   // red
const DASH         = '5 3';
const LINE_OPACITY = 0.7;
const DOT_R        = 4;
const LABEL_FONT_SIZE = 11;
const LABEL_PAD    = { x: 6, y: 3 };
const LABEL_RADIUS = 3;
const LABEL_OFFSET = 8;   // px from left edge of plot

export class MinMaxMarkers {
  /**
   * @param {object} chart   ChartEngine instance
   * @param {object} [opts]
   * @param {string} [opts.unit]   Value unit for label text e.g. '°C'
   */
  constructor(chart, opts = {}) {
    this._chart    = chart;
    this._opts     = { unit: '', ...opts };
    this._samples  = [];
    this._enabled  = false;
    this._renderRaf = throttleRaf(() => this._render());

    this._unsubZoom = events.on(EVENTS.ZOOM_CHANGE, () => {
      if (this._enabled) this._renderRaf();
    });

    this._buildGroup();
    // Hide or show with the raw line
    this._unsubRender = this._chart.onRender(() => {
      if (this._enabled) this._renderRaf();
    });
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Show or hide the markers without destroying the instance.
   * @param {boolean} enabled
   */
  setEnabled(enabled) {
    this._enabled = Boolean(enabled);
    if (!this._enabled) {
      this._clear();
    } else {
      this._renderRaf();
    }
  }

  /**
   * Update the sample array used to find min/max.
   * Call this after new data loads; the visible slice is
   * computed fresh on every render from the current x domain.
   * @param {Array<{t:Date,v:number}>} samples
   */
  setData(samples) {
    this._samples = Array.isArray(samples) ? samples : [];
    if (this._enabled) this._renderRaf();
  }

  /**
   * Update the unit displayed in labels.
   * @param {string} unit
   */
  setUnit(unit) {
    this._opts.unit = unit || '';
    if (this._enabled) this._renderRaf();
  }

  /**
   * Rebuild SVG group after a chart resize.
   */
  resize() {
    this._buildGroup();
    if (this._enabled) this._renderRaf();
  }

  /**
   * Tear down SVG group and event subscriptions.
   */
  destroy() {
    this._renderRaf.cancel();
    this._unsubZoom();
    this._unsubRender();
    if (this._gMarkers) this._gMarkers.remove();
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  _buildGroup() {
    const svg    = this._chart.getSVG();
    const margin = this._chart.getMargin();

    svg.select('g.minmax-root').remove();

    // Insert after the layers group, before annotations
    this._gMarkers = svg.append('g')
      .attr('class', 'minmax-root')
      .attr('transform', `translate(${margin.left},${margin.top})`)
      .style('pointer-events', 'none');
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    this._clear();
    if (!this._chart.isDataVisible()) return;   // they mark raw values
    if (!this._enabled || !this._samples.length) return;

    const xs     = this._chart.getXScale();
    const ys     = this._chart.getYScale();
    const { iW } = this._chart.getInnerDims();
    if (!xs || !ys) return;

    // Find the visible slice
    const [xMin, xMax] = xs.domain();
    const visible = this._samples.filter(
      (d) => d.t >= xMin && d.t <= xMax
    );
    if (visible.length < 2) return;

    // Find min and max samples in the visible slice
    let minSample = visible[0];
    let maxSample = visible[0];
    for (const d of visible) {
      if (d.v < minSample.v) minSample = d;
      if (d.v > maxSample.v) maxSample = d;
    }

    // Skip if min === max (flat line — markers would overlap)
    if (minSample.v === maxSample.v) return;

    this._drawMarker(minSample, COLOR_MIN, 'MIN', iW, xs, ys);
    this._drawMarker(maxSample, COLOR_MAX, 'MAX', iW, xs, ys);
  }

  // ── Marker drawing ─────────────────────────────────────────────────────────

  /**
   * Draw one horizontal marker (line + dot + label).
   * @param {object}   sample   { t: Date, v: number }
   * @param {string}   color
   * @param {string}   tag      'MIN' or 'MAX'
   * @param {number}   iW       Inner plot width
   * @param {function} xs       Current x scale
   * @param {function} ys       Current y scale
   */
  _drawMarker(sample, color, tag, iW, xs, ys) {
    const cy = ys(sample.v);
    const cx = xs(sample.t);
    if (!isFinite(cy) || !isFinite(cx)) return;

    const g = this._gMarkers.append('g').attr('class', `marker-${tag.toLowerCase()}`);

    // ── Horizontal dashed line ────────────────────────────────────────────────
    g.append('line')
      .attr('x1', 0).attr('x2', iW)
      .attr('y1', cy).attr('y2', cy)
      .attr('stroke',       color)
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', DASH)
      .attr('opacity',      LINE_OPACITY);

    // ── Dot on the series ─────────────────────────────────────────────────────
    if (cx >= 0 && cx <= iW) {
      g.append('circle')
        .attr('cx',           cx)
        .attr('cy',           cy)
        .attr('r',            DOT_R)
        .attr('fill',         color)
        .attr('stroke',       'var(--bg1)')
        .attr('stroke-width', 1.5);
    }

    // ── Label callout at left edge ────────────────────────────────────────────
    const valText  = formatWithUnit(sample.v, this._opts.unit);
    const timeText = formatTime(sample.t);
    const fullText = `${tag}  ${valText}  ${timeText}`;

    // Measure text to size the background rect
    const tmp   = this._gMarkers.append('text')
      .attr('font-size',   LABEL_FONT_SIZE)
      .attr('font-family', "'IBM Plex Sans', system-ui, sans-serif")
      .text(fullText);
    const textW = tmp.node().getComputedTextLength?.() || fullText.length * 6;
    tmp.remove();

    const bgW = textW + LABEL_PAD.x * 2;
    const bgH = LABEL_FONT_SIZE + LABEL_PAD.y * 2;

    // Offset label above the line for MAX, below for MIN
    const isMax   = tag === 'MAX';
    const bgY     = isMax ? cy - bgH - 3 : cy + 3;
    const textY   = bgY + bgH - LABEL_PAD.y - 1;

    // Background pill
    g.append('rect')
      .attr('x',      LABEL_OFFSET)
      .attr('y',      bgY)
      .attr('width',  bgW)
      .attr('height', bgH)
      .attr('rx',     LABEL_RADIUS)
      .attr('fill',   color)
      .attr('opacity', 0.18);

    g.append('rect')
      .attr('x',      LABEL_OFFSET)
      .attr('y',      bgY)
      .attr('width',  bgW)
      .attr('height', bgH)
      .attr('rx',     LABEL_RADIUS)
      .attr('fill',   'none')
      .attr('stroke', color)
      .attr('stroke-width', 0.75)
      .attr('opacity', 0.5);

    // Label text
    g.append('text')
      .attr('x',           LABEL_OFFSET + LABEL_PAD.x)
      .attr('y',           textY)
      .attr('font-size',   LABEL_FONT_SIZE)
      .attr('font-family', "'IBM Plex Sans', system-ui, sans-serif")
      .attr('fill',        color)
      .attr('font-weight', '500')
      .text(fullText);
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  _clear() {
    if (this._gMarkers) this._gMarkers.selectAll('*').remove();
  }
}