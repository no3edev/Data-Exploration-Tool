/**
 * Annotations.js — Render and interact with chart annotations
 *
 * Renders each annotation as:
 *   - A vertical dashed line at the annotation timestamp
 *   - A diamond marker at the intersection with the primary series
 *   - A label tag floating above the diamond
 *
 * Interactions:
 *   - Click on empty chart area (no drag)  → place new annotation at nearest sample
 *   - Click-drag on empty chart area       → pan the chart (unaffected, see below)
 *   - Scroll                               → zoom the chart (unaffected)
 *   - Single click on existing marker      → open editor (ANNOTATION_EDIT_REQUEST)
 *   - Drag on existing marker              → move along time axis, snap to nearest sample
 *   - Double-click on marker               → also opens editor
 *   - Hover on marker                      → highlight line + label
 *
 * Architecture: NO separate background rect. Click-to-place is attached
 * directly to ChartEngine's own zoom rect (chart.getZoomRect()), the same
 * element that drives pan/zoom — so there is only ever one hit-testing
 * surface for "empty chart area" and pan/zoom is never blocked.
 *
 * Click vs. drag on that shared rect is distinguished via
 * chart.wasLastGestureADrag(): if the pointer moved past a small threshold
 * between mousedown and mouseup, the click is treated as the tail end of a
 * pan and ignored for placement purposes.
 *
 * Marker <g> elements are appended into _gAnnotations, which sits above the
 * zoom rect in paint order, so clicks landing on a marker's own line/hit-area
 * are captured by the marker (via stopPropagation) before ever reaching the
 * zoom rect underneath. Clicks on empty space between markers have no
 * annotation element to hit, so they fall through naturally to the zoom rect.
 */

import { events, EVENTS } from '../utils/events.js';
import { throttleRaf }    from '../utils/dom.js';

// ── Visual constants ──────────────────────────────────────────────────────────

const DIAMOND_SIZE  = 6;
const LABEL_PADDING = { x: 6, y: 4 };
const LABEL_RADIUS  = 3;
const LINE_OPACITY  = 0.55;
const HIT_WIDTH     = 20;    // px wide invisible grab target per marker
const DRAG_THRESHOLD = 4;    // px movement before drag mode activates

const CATEGORY_COLORS = {
  Event:       '#8fb0d6',
  Anomaly:     '#dc8f86',
  Maintenance: '#ab9fd0',
  Note:        '#b9bbb5',
};

const DEFAULT_CATEGORY = 'Note';
const DEFAULT_COLOR    = '#b9bbb5';
const DEFAULT_LABEL    = 'New';

export class Annotations {
  /**
   * @param {object} chart   ChartEngine instance
   * @param {object} [opts]
   * @param {string} [opts.defaultColor]
   * @param {string} [opts.defaultCategory]
   * @param {string} [opts.defaultLabel]
   */
  constructor(chart, opts = {}) {
    this._chart       = chart;
    this._opts        = {
      defaultColor:    DEFAULT_COLOR,
      defaultCategory: DEFAULT_CATEGORY,
      defaultLabel:    DEFAULT_LABEL,
      ...opts,
    };
    this._annotations = [];
    this._selectedId  = null;
    this._bisect      = d3.bisector((d) => d.t).left;
    this._renderRaf   = throttleRaf(() => this._render());
    this._dragging    = false;

    this._unsubZoom = events.on(EVENTS.ZOOM_CHANGE, () => {
      if (!this._dragging) this._renderRaf();
    });

    this._buildGroup();
    // Follow the line when layers or raw visibility change
    this._unsubRender = this._chart.onRender(() => {
      if (!this._dragging) this._renderRaf();
    });
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  setAnnotations(annotations) {
    this._annotations = Array.isArray(annotations) ? annotations : [];
    this._renderRaf();
  }

  addAnnotation(annotation) {
    this._annotations = this._annotations.filter((a) => a.id !== annotation.id);
    this._annotations.push(annotation);
    this._renderRaf();
  }

  removeAnnotation(id) {
    this._annotations = this._annotations.filter((a) => a.id !== id);
    this._renderRaf();
  }

  /** Highlight one annotation; null clears the highlight. */
  setSelected(id) {
    this._selectedId = id;
    this._renderRaf();
  }

  setPlacementDefaults({ color, category, label } = {}) {
    if (color)    this._opts.defaultColor    = color;
    if (category) this._opts.defaultCategory = category;
    if (label && label !== DEFAULT_LABEL) this._opts.defaultLabel = label;
  }

  resize() {
    this._buildGroup();   // already calls _attachClickToPlace() internally
    this._renderRaf();
  }

  destroy() {
    this._renderRaf.cancel();
    this._unsubZoom();
    this._unsubRender();
    this._detachClickToPlace();
    if (this._gAnnotations) this._gAnnotations.remove();
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  _buildGroup() {
    const svg    = this._chart.getSVG();
    const margin = this._chart.getMargin();

    svg.select('g.annotations-root').remove();

    // Insert annotations group AFTER curves but BEFORE tooltip overlay
    // so markers render on top of data and below the cursor hairline.
    // No background rect here — click-to-place attaches to the chart's
    // own zoom rect instead (see _attachClickToPlace).
    this._gAnnotations = svg.insert('g', 'g.tooltip-cursor')
      .attr('class', 'annotations-root')
      .attr('transform', `translate(${margin.left},${margin.top})`);

    this._attachClickToPlace();
  }

  // ── Click-to-place (shares ChartEngine's zoom rect) ───────────────────────

  /**
   * Attach a click listener to the chart's own zoom/pan rect.
   * A namespaced listener avoids clobbering ChartEngine's internal
   * zoom/wheel/dblclick handlers on the same element.
   */
  _attachClickToPlace() {
    const zoomRect = this._chart.getZoomRect();
    if (!zoomRect) return;

    // Detach any previous listener first (resize rebuilds the rect)
    this._detachClickToPlace();
    this._zoomRectRef = zoomRect;

    zoomRect.on('click.annplace', (e) => {
      if (this._dragging) return;
      // A click that ends a pan gesture should not place a marker
      if (this._chart.wasLastGestureADrag()) return;
      this._placeAnnotationAtEvent(e);
    });
  }

  _detachClickToPlace() {
    if (this._zoomRectRef) {
      this._zoomRectRef.on('click.annplace', null);
      this._zoomRectRef = null;
    }
  }

  _placeAnnotationAtEvent(e) {
    const xs      = this._chart.getXScale();
    const samples = this._chart._samples;
    if (!xs || !samples?.length) return;

    // Coordinates relative to the zoom rect == relative to the plot area,
    // same frame the x scale expects (no margin offset needed here since
    // the zoom rect itself is already translated into plot space).
    const [mx]    = d3.pointer(e, this._chart.getZoomRect().node());
    const tCursor = xs.invert(mx);
    const snapped = this._snapToSample(tCursor, samples);
    if (!snapped) return;

    const annotation = {
      id:       _generateId(),
      t:        snapped.t,
      label:    this._opts.defaultLabel,
      category: this._opts.defaultCategory,
      color:    this._opts.defaultColor,
      comment:  '',
    };

    events.emit(EVENTS.ANNOTATION_ADD, { annotation });
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    if (!this._gAnnotations) return;

    const xs      = this._chart.getXScale();
    const series  = this._chart.getAnchorSeries();
    const { iW, iH } = this._chart.getInnerDims();
    if (!xs) return;

    // Remove all children except the background rect
    this._gAnnotations.selectAll('g.annotation').remove();

    if (!this._annotations.length) return;

    const [xMin, xMax] = xs.domain();

    for (const ann of this._annotations) {
      if (!ann.t) continue;
      const t = ann.t instanceof Date ? ann.t : new Date(ann.t);
      if (isNaN(t) || t < xMin || t > xMax) continue;

      const cx = xs(t);
      if (!isFinite(cx) || cx < 0 || cx > iW) continue;

      const color = ann.color || CATEGORY_COLORS[ann.category] || '#b9bbb5';
      const cy    = series ? this._seriesY(t, series.samples, series.yScale, iH) : NaN;
      const selected = ann.id === this._selectedId;

      const g = this._gAnnotations.append('g')
        .attr('class', selected ? 'annotation selected' : 'annotation')
        .attr('data-id', ann.id);

      // ── Vertical dashed line ──────────────────────────────────────────────
      g.append('line')
        .attr('class', 'ann-line')
        .attr('x1', cx).attr('x2', cx)
        .attr('y1', 0).attr('y2', iH)
        .attr('stroke', color)
        .attr('stroke-width', selected ? 2.5 : 1)
        .attr('stroke-dasharray', selected ? null : '4 3')
        .attr('opacity', selected ? 1 : LINE_OPACITY);

      // ── Wide invisible hit area ───────────────────────────────────────────
      // Must be before diamond/label in DOM so it underlies them and
      // receives the full-height click/drag target
      g.append('rect')
        .attr('class', 'ann-hit')
        .attr('x', cx - HIT_WIDTH / 2)
        .attr('y', 0)
        .attr('width',  HIT_WIDTH)
        .attr('height', iH)
        .attr('fill',   'transparent');

      // ── Diamond marker ────────────────────────────────────────────────────
      if (isFinite(cy)) {
        const ds = DIAMOND_SIZE;
        g.append('path')
          .attr('class', 'ann-diamond')
          .attr('d', `M${cx},${cy-ds} L${cx+ds},${cy} L${cx},${cy+ds} L${cx-ds},${cy} Z`)
          .attr('fill',   color)
          .attr('stroke', 'var(--bg1)')
          .attr('stroke-width', 1.5)
          .style('pointer-events', 'none');
      }

      // ── Label tag ─────────────────────────────────────────────────────────
      this._drawLabel(g, cx, cy, ann, color, iH);
      if (selected) {
        g.select('.ann-label-bg').attr('stroke', 'var(--text0)').attr('stroke-width', 2).attr('opacity', 1);
        g.raise();
      }

      // ── All interactions on the group ─────────────────────────────────────
      this._attachMarkerInteractions(g, ann, iH);
    }
  }

  // ── Marker interactions ────────────────────────────────────────────────────

  _attachMarkerInteractions(g, ann, iH) {
    const self = this;
    let startX  = 0;
    let didDrag = false;

    // Note: no stopPropagation needed for bubbling concerns. The annotations
    // group and the chart's zoom rect are sibling SVG elements (not
    // ancestor/descendant), so a click can only ever land on one of them —
    // there is nothing to bubble into.

    // ── Single click → open editor ────────────────────────────────────────────
    g.on('click', (e) => {
      e.stopPropagation();   // prevent native double-click text selection
      if (didDrag) return;   // drag just ended — don't open editor
      events.emit(EVENTS.ANNOTATION_EDIT_REQUEST, { annotation: { ...ann } });
    });

    // ── Hover highlight ───────────────────────────────────────────────────────
    g.on('mouseenter', function () {
      if (self._dragging) return;
      d3.select(this).style('cursor', 'grab');
      d3.select(this).select('.ann-line').attr('opacity', 1);
      d3.select(this).select('.ann-label-bg').attr('opacity', 1);
    });
    g.on('mouseleave', function () {
      if (self._dragging) return;
      const selected = this.classList.contains('selected');
      d3.select(this).select('.ann-line').attr('opacity', selected ? 1 : LINE_OPACITY);
      d3.select(this).select('.ann-label-bg').attr('opacity', selected ? 1 : 0.88);
    });

    // ── Drag to reposition ────────────────────────────────────────────────────
    const drag = d3.drag()
      .on('start', (e) => {
        e.sourceEvent.stopPropagation();
        startX  = e.x;
        didDrag = false;
        self._chart.setInteractionLocked(true);
        g.style('cursor', 'grabbing');
      })
      .on('drag', (e) => {
        const xs      = self._chart.getXScale();
        const samples = self._chart._samples;
        if (!xs || !samples?.length) return;

        if (!didDrag && Math.abs(e.x - startX) < DRAG_THRESHOLD) return;
        didDrag        = true;
        self._dragging = true;

        const tCursor = xs.invert(e.x);
        const snapped = self._snapToSample(tCursor, samples);
        if (!snapped) return;

        const newX = xs(snapped.t);
        const series = self._chart.getAnchorSeries();
        const cy     = series ? self._seriesY(snapped.t, series.samples, series.yScale, iH) : NaN;
        const ds   = DIAMOND_SIZE;

        g.select('.ann-line').attr('x1', newX).attr('x2', newX);
        g.select('.ann-hit').attr('x', newX - HIT_WIDTH / 2);
        g.select('.ann-diamond').attr('d', isFinite(cy)
          ? `M${newX},${cy-ds} L${newX+ds},${cy} L${newX},${cy+ds} L${newX-ds},${cy} Z`
          : null);

        self._moveLabelGroup(g, newX, cy, iH);
        g.datum({ ...ann, _dragT: snapped.t });
      })
      .on('end', () => {
        self._chart.setInteractionLocked(false);
        g.style('cursor', 'grab');

        if (!didDrag) {
          self._dragging = false;
          return;
        }

        const datum = g.datum();
        const newT  = datum?._dragT ?? ann.t;
        events.emit(EVENTS.ANNOTATION_ADD, { annotation: { ...ann, t: newT } });
        setTimeout(() => { self._dragging = false; }, 50);
      });

    g.call(drag);
  }

  // ── Label drawing ──────────────────────────────────────────────────────────

  _drawLabel(g, cx, cy, ann, color, iH) {
    const labelText = ann.label || ann.category || '●';
    const { bgW, bgH, bgX, bgY } = this._labelGeometry(cx, cy, labelText, iH);

    g.append('rect')
      .attr('class', 'ann-label-bg')
      .attr('x', bgX).attr('y', bgY)
      .attr('width', bgW).attr('height', bgH)
      .attr('rx', LABEL_RADIUS).attr('ry', LABEL_RADIUS)
      .attr('fill', color)
      .attr('opacity', 0.88);

    g.append('text')
      .attr('class', 'ann-label-text')
      .attr('x', cx)
      .attr('y', bgY + bgH - LABEL_PADDING.y - 1)
      .attr('text-anchor', 'middle')
      .attr('font-size', '11px')
      .attr('font-family', "'IBM Plex Sans', system-ui, sans-serif")
      .attr('fill', '#1c1f21')
      .attr('font-weight', '500')
      .style('pointer-events', 'none')
      .text(labelText);

    if (isFinite(cy) && bgY + bgH < cy - DIAMOND_SIZE) {
      g.append('line')
        .attr('class', 'ann-connector')
        .attr('x1', cx).attr('x2', cx)
        .attr('y1', bgY + bgH)
        .attr('y2', cy - DIAMOND_SIZE - 1)
        .attr('stroke', color)
        .attr('stroke-width', 1)
        .attr('opacity', 0.5)
        .style('pointer-events', 'none');
    }
  }

  _moveLabelGroup(g, newX, cy, iH) {
    const labelText = g.select('.ann-label-text').text();
    const { bgW, bgH, bgX, bgY } = this._labelGeometry(newX, cy, labelText, iH);

    g.select('.ann-label-bg')
      .attr('x', bgX).attr('y', bgY).attr('width', bgW);
    g.select('.ann-label-text')
      .attr('x', newX).attr('y', bgY + bgH - LABEL_PADDING.y - 1);
    g.select('.ann-connector')
      .attr('x1', newX).attr('x2', newX)
      .attr('y1', bgY + bgH)
      .attr('y2', isFinite(cy) ? cy - DIAMOND_SIZE - 1 : bgY + bgH);
  }

  _labelGeometry(cx, cy, labelText, iH) {
    const tmp   = this._gAnnotations.append('text')
      .attr('font-size', '11px')
      .attr('font-family', "'IBM Plex Sans', system-ui, sans-serif")
      .text(labelText);
    const textW = tmp.node().getComputedTextLength?.() || labelText.length * 6.5;
    tmp.remove();

    const bgW          = textW + LABEL_PADDING.x * 2;
    const bgH          = 16 + LABEL_PADDING.y;
    const bgX          = cx - bgW / 2;
    const labelAnchorY = isFinite(cy) ? cy - DIAMOND_SIZE - 6 : iH / 3;
    const bgY          = Math.max(2, labelAnchorY - bgH);

    return { bgW, bgH, bgX, bgY };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  _snapToSample(t, samples) {
    if (!samples?.length) return null;
    const idx = this._bisect(samples, t, 1);
    const s0  = samples[idx - 1];
    const s1  = samples[idx];
    if (!s0) return s1 ?? null;
    if (!s1) return s0;
    return Math.abs(t - s0.t) <= Math.abs(t - s1.t) ? s0 : s1;
  }

  _seriesY(t, samples, ys, iH) {
    if (!samples?.length) return NaN;
    const snapped = this._snapToSample(t, samples);
    if (!snapped) return NaN;
    const py = ys(snapped.v);
    return isFinite(py) ? py : NaN;
  }
}

function _generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}