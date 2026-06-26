/**
 * Annotations.js — Render and interact with chart annotations
 *
 * Renders each annotation as:
 *   - A vertical dashed line at the annotation timestamp
 *   - A diamond marker (◆) at the intersection with the primary series
 *   - A label tag floating above the diamond
 *
 * Redraws after every zoom/pan by subscribing to ZOOM_CHANGE.
 * Annotations outside the current visible x domain are skipped.
 *
 * Emits no events itself — click interactions call the onEdit / onDelete
 * callbacks passed in opts, which the Explorer uses to open the editor modal.
 *
 * Usage:
 *   const ann = new Annotations(chart, { onEdit, onDelete });
 *   ann.setAnnotations(annotations);   // after session load or add/delete
 *   ann.destroy();
 */

import { events, EVENTS } from '../utils/events.js';
import { formatTimestamp } from '../utils/format.js';
import { throttleRaf }    from '../utils/dom.js';

// ── Visual constants ──────────────────────────────────────────────────────────

const DIAMOND_SIZE  = 5;    // half-width/height of the diamond shape
const LABEL_PADDING = { x: 6, y: 4 };
const LABEL_RADIUS  = 3;
const LINE_OPACITY  = 0.55;
const LABEL_FONT    = '11px system-ui, sans-serif';

// Category → default color mapping (used as fallback if ann.color is absent)
const CATEGORY_COLORS = {
  Event:       '#4f8ef7',
  Anomaly:     '#f76f6f',
  Maintenance: '#a78bfa',
  Note:        '#9aa3b8',
};

export class Annotations {
  /**
   * @param {object}   chart              ChartEngine instance
   * @param {object}   [opts]
   * @param {function} [opts.onEdit]      Called with annotation object when marker clicked
   * @param {function} [opts.onDelete]    Called with annotation id when delete triggered
   */
  constructor(chart, opts = {}) {
    this._chart       = chart;
    this._opts        = { onEdit: null, onDelete: null, ...opts };
    this._annotations = [];
    this._bisect      = d3.bisector((d) => d.t).left;
    this._renderRaf   = throttleRaf(() => this._render());

    // Subscribe to zoom/pan so we redraw with correct scale
    this._unsubZoom = events.on(EVENTS.ZOOM_CHANGE, () => this._renderRaf());

    this._buildGroup();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Replace the full annotations array and redraw.
   * @param {Array} annotations
   */
  setAnnotations(annotations) {
    this._annotations = Array.isArray(annotations) ? annotations : [];
    this._renderRaf();
  }

  /**
   * Add a single annotation without replacing the whole array.
   * @param {object} annotation
   */
  addAnnotation(annotation) {
    // Remove any existing annotation with the same id (edit case)
    this._annotations = this._annotations.filter((a) => a.id !== annotation.id);
    this._annotations.push(annotation);
    this._renderRaf();
  }

  /**
   * Remove an annotation by id.
   * @param {string} id
   */
  removeAnnotation(id) {
    this._annotations = this._annotations.filter((a) => a.id !== id);
    this._renderRaf();
  }

  /**
   * Force a redraw — call after chart resize.
   */
  resize() {
    this._buildGroup();
    this._renderRaf();
  }

  /**
   * Tear down the SVG group and event subscriptions.
   */
  destroy() {
    this._renderRaf.cancel();
    this._unsubZoom();
    if (this._gAnnotations) this._gAnnotations.remove();
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  _buildGroup() {
    const svg    = this._chart.getSVG();
    const margin = this._chart.getMargin();

    svg.select('g.annotations-root').remove();

    // Append after the curves group so annotations render on top of data
    this._gAnnotations = svg.append('g')
      .attr('class', 'annotations-root')
      .attr('transform', `translate(${margin.left},${margin.top})`);
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    if (!this._gAnnotations) return;

    const xs      = this._chart.getXScale();
    const ys      = this._chart.getYScale();
    const samples = this._chart._samples;
    const { iW, iH } = this._chart.getInnerDims();

    if (!xs || !ys) return;

    this._gAnnotations.selectAll('*').remove();

    if (!this._annotations.length) return;

    const [xMin, xMax] = xs.domain();

    for (const ann of this._annotations) {
      if (!ann.t) continue;
      const t = ann.t instanceof Date ? ann.t : new Date(ann.t);
      if (isNaN(t)) continue;

      // Skip annotations outside the current visible domain
      if (t < xMin || t > xMax) continue;

      const cx    = xs(t);
      if (!isFinite(cx) || cx < 0 || cx > iW) continue;

      const color = ann.color || CATEGORY_COLORS[ann.category] || '#9aa3b8';

      // Find the y value on the primary series at this timestamp
      const cy = this._seriesY(t, samples, ys, iH);

      const g = this._gAnnotations.append('g')
        .attr('class', 'annotation')
        .attr('data-id', ann.id)
        .style('cursor', 'pointer');

      // ── Vertical dashed line ──────────────────────────────────────────────
      g.append('line')
        .attr('class', 'ann-line')
        .attr('x1', cx).attr('x2', cx)
        .attr('y1', 0).attr('y2', iH)
        .attr('stroke', color)
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '4 3')
        .attr('opacity', LINE_OPACITY);

      // ── Diamond marker at series intersection ─────────────────────────────
      if (isFinite(cy)) {
        const ds = DIAMOND_SIZE;
        g.append('path')
          .attr('class', 'ann-diamond')
          .attr('d', `M${cx},${cy - ds} L${cx + ds},${cy} L${cx},${cy + ds} L${cx - ds},${cy} Z`)
          .attr('fill',   color)
          .attr('stroke', 'var(--bg1)')
          .attr('stroke-width', 1.5);
      }

      // ── Label tag ─────────────────────────────────────────────────────────
      this._drawLabel(g, cx, cy, ann, color, iH);

      // ── Click interaction ─────────────────────────────────────────────────
      g.on('click', (e) => {
        e.stopPropagation();
        if (this._opts.onEdit) this._opts.onEdit({ ...ann });
      });

      // ── Hover highlight ───────────────────────────────────────────────────
      g.on('mouseenter', function () {
        d3.select(this).select('.ann-line').attr('opacity', 1);
        d3.select(this).select('.ann-label-bg').attr('opacity', 1);
      });
      g.on('mouseleave', function () {
        d3.select(this).select('.ann-line').attr('opacity', LINE_OPACITY);
        d3.select(this).select('.ann-label-bg').attr('opacity', 0.88);
      });
    }
  }

  // ── Label drawing ──────────────────────────────────────────────────────────

  /**
   * Draw a pill-shaped label tag above the diamond (or at the top if no space).
   */
  _drawLabel(g, cx, cy, ann, color, iH) {
    const labelText = ann.label || ann.category || '●';

    // Measure text width with a temporary element approach using SVG text
    const tmpText = this._gAnnotations.append('text')
      .attr('font-size', LABEL_FONT.split('px')[0] + 'px')
      .attr('font-family', 'system-ui, sans-serif')
      .text(labelText);
    const textW = tmpText.node().getComputedTextLength?.() || labelText.length * 6.5;
    tmpText.remove();

    const bgW  = textW + LABEL_PADDING.x * 2;
    const bgH  = 16 + LABEL_PADDING.y;
    const bgX  = cx - bgW / 2;

    // Position label above the diamond if space allows, else below top edge
    const labelAnchorY = isFinite(cy)
      ? cy - DIAMOND_SIZE - 6
      : iH / 3;
    const bgY = Math.max(2, labelAnchorY - bgH);

    // Background pill
    g.append('rect')
      .attr('class', 'ann-label-bg')
      .attr('x',      bgX)
      .attr('y',      bgY)
      .attr('width',  bgW)
      .attr('height', bgH)
      .attr('rx',     LABEL_RADIUS)
      .attr('ry',     LABEL_RADIUS)
      .attr('fill',   color)
      .attr('opacity', 0.88);

    // Label text
    g.append('text')
      .attr('class', 'ann-label-text')
      .attr('x',            cx)
      .attr('y',            bgY + bgH - LABEL_PADDING.y - 1)
      .attr('text-anchor',  'middle')
      .attr('font-size',    '11px')
      .attr('font-family',  'system-ui, sans-serif')
      .attr('fill',         '#ffffff')
      .attr('font-weight',  '500')
      .attr('pointer-events', 'none')
      .text(labelText);

    // Connector line from label bottom to diamond
    if (isFinite(cy) && bgY + bgH < cy - DIAMOND_SIZE) {
      g.append('line')
        .attr('class', 'ann-connector')
        .attr('x1', cx).attr('x2', cx)
        .attr('y1', bgY + bgH)
        .attr('y2', cy - DIAMOND_SIZE - 1)
        .attr('stroke',       color)
        .attr('stroke-width', 1)
        .attr('opacity',      0.5);
    }
  }

  // ── Series Y lookup ────────────────────────────────────────────────────────

  /**
   * Find the y-pixel value on the primary series nearest to timestamp t.
   * Returns NaN if samples are empty or the bisected value is off-screen.
   *
   * @param {Date}   t
   * @param {Array}  samples
   * @param {function} ys      Rescaled y scale
   * @param {number} iH
   * @returns {number}
   */
  _seriesY(t, samples, ys, iH) {
    if (!samples || !samples.length) return NaN;
    const idx  = this._bisect(samples, t, 1);
    const s0   = samples[idx - 1];
    const s1   = samples[idx];
    let nearest;
    if (!s0)      nearest = s1;
    else if (!s1) nearest = s0;
    else nearest = Math.abs(t - s0.t) <= Math.abs(t - s1.t) ? s0 : s1;
    if (!nearest) return NaN;
    const py = ys(nearest.v);
    return isFinite(py) ? py : NaN;
  }
}