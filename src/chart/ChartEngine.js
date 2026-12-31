/**
 * ChartEngine.js — Core D3 interactive line chart
 *
 * Responsibilities:
 *   - Own and manage the SVG element inside a container div
 *   - Maintain base scales (xBase, yBase) and current rescaled scales (xs, ys)
 *   - Handle independent X and Y zoom/pan via D3 zoom behaviours
 *   - Draw the primary raw data series (path + area fill) beneath the
 *     overlays, faded while any overlay is shown
 *   - Draw overlays as lines or markers, on the left axis or their own
 *     right-hand scale
 *   - Thin long series to min/max per pixel column before drawing
 *   - Manage named overlay <g> layers for analysis series
 *   - Draw grid lines and labelled axes
 *   - Clip all data content to the inner plot area
 *   - Emit ZOOM_CHANGE on the event bus after every transform update
 *   - Expose a stable public API consumed by Brush, Tooltip, AnalysisLayer,
 *     MinMaxMarkers, Annotations, and Explorer
 *
 * Does NOT:
 *   - Fetch data
 *   - Import UI components
 *   - Know about analysis modules
 *   - Manage annotations (delegated to Annotations.js)
 */

import { gapLimit, gapMarker, breakAtGaps } from '../utils/series.js';
import { events, EVENTS } from '../utils/events.js';
import { throttleRaf }    from '../utils/dom.js';
import { axisTimeFormatter, formatFixed } from '../utils/format.js';

// ── Layout constants ──────────────────────────────────────────────────────────

const MARGIN = { top: 32, right: 28, bottom: 52, left: 64 };

// Colour of the primary data series
const PRIMARY_COLOR  = '#5aa2ff';
const PRIMARY_AREA_OPACITY = 0.08;
const PRIMARY_FADED_OPACITY = 0.75;   // raw series while any overlay is shown

const MARKER_SIZE = 70;              // d3.symbol area, px²

// ── ChartEngine ───────────────────────────────────────────────────────────────

export class ChartEngine {
  /**
   * @param {HTMLElement} containerEl  Wrapper div; chart fills it completely
   * @param {object}      [opts]
   * @param {string}      [opts.xLabel]
   * @param {string}      [opts.yLabel]
   * @param {string}      [opts.unit]       Value unit for y-axis tick labels
   * @param {function}    [opts.onZoom]     Called with { xs, ys, xDomain, yDomain }
   */
  constructor(containerEl, opts = {}) {
    this.color = opts.color ?? PRIMARY_COLOR;
    this._container = containerEl;
    this._opts      = {
      xLabel: 'Time',
      yLabel: 'Value',
      unit:   '',
      onZoom: null,
      ...opts,
    };

    // Raw data series
    this._samples     = [];

    // Whether the primary series is visible (can be hidden to show only overlays)
    this._dataVisible = true;

    // Named overlay layers:
    // Map<id, { samples, color, dash, label, axis, markers }>
    this._layers    = new Map();
    this._order     = [];          // layer ids, the last switched on at the end
    this._renderListeners = new Set();

    // Current D3 zoom transforms (X and Y tracked independently)
    this._ztX       = d3.zoomIdentity;
    this._ztY       = d3.zoomIdentity;

    // Click-vs-drag discrimination on the zoom rect.
    // Tracks pointer-down position so a subsequent click can be classified
    // as a true click (place marker) or the tail end of a pan (ignore).
    this._gestureStart   = null;   // [x, y] at mousedown, or null
    this._gestureWasDrag = false;  // true once movement exceeds threshold

    // Throttled render — collapses rapid zoom events to one frame
    this._renderRaf = throttleRaf(() => this._render());

    this._build();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Replace the primary data series and redraw.
   * @param {Array<{t:Date,v:number}>} samples
   */
  setData(samples) {
    this._samples = Array.isArray(samples) ? samples : [];
    this._ztX     = d3.zoomIdentity;
    this._ztY     = d3.zoomIdentity;
    this._syncZoomToTransforms();
    this._fitScales();
    this._renderRaf();
  }

  /**
   * Show or hide the primary data series without discarding data or
   * affecting scales, overlays, zoom, or any other chart state.
   * Useful for viewing analysis overlays in isolation.
   *
   * @param {boolean} visible
   */
  /**
   * Call `fn` after every redraw, for overlays drawn by other modules.
   * @returns {function} unsubscribe
   */
  onRender(fn) {
    this._renderListeners.add(fn);
    return () => this._renderListeners.delete(fn);
  }

  /** @returns {boolean} whether the raw series is shown */
  isDataVisible() { return this._dataVisible; }

  /**
   * The line that overlays such as annotations should sit on: the raw
   * series, or when that is hidden the overlay line switched on last.
   * @returns {{ samples: Array, yScale: function }|null} null if no line is shown
   */
  getAnchorSeries() {
    if (!this._ys) return null;
    if (this._dataVisible) return { samples: this._samples, yScale: this._ys };
    const id = [...this._order].reverse().find((key) => {
      const layer = this._layers.get(key);
      return layer && !layer.markers && layer.samples.length > 0;
    });
    return id ? { samples: this._layers.get(id).samples, yScale: this.getLayerYScale(id) } : null;
  }

  setDataVisible(visible) {
    this._dataVisible = Boolean(visible);
    this._renderRaf();
  }

  /**
   * Add or replace a named overlay layer.
   * @param {string}   id
   * @param {Array<{t:Date,v:number}>} samples
   * @param {object}   [style]
   * @param {string}   [style.color]
   * @param {string}   [style.dash]     SVG stroke-dasharray
   * @param {string}   [style.label]
   * @param {'left'|'right'} [style.axis]  'right' gives the layer its own
   *   scale. When given, the vertical range is refitted immediately;
   *   when omitted the layer is drawn on the current left scale.
   * @param {boolean}  [style.markers]  Draw a marker per sample, not a line
   */
  setLayer(id, samples, style = {}) {
    this._layers.set(id, {
      samples: Array.isArray(samples) ? samples : [],
      color:   style.color ?? '#ffffff',
      dash:    style.dash  ?? '',
      label:   style.label ?? id,
      axis:    style.axis,
      markers: Boolean(style.markers),
    });
    if (!this._order.includes(id)) this._order.push(id);
    if (style.axis) this._refit();
    this._renderRaf();
  }

  /**
   * Remove a named overlay layer.
   * @param {string} id
   */
  removeLayer(id) {
    const layer = this._layers.get(id);
    this._layers.delete(id);
    this._order = this._order.filter((key) => key !== id);
    // Remove its <g> from the SVG immediately
    this._gLayers.select(`#layer-${CSS.escape(id)}`).remove();
    if (layer?.axis) this._refit();
    this._renderRaf();
  }

  /**
   * Remove all overlay layers.
   */
  clearLayers({ keepOrder = false } = {}) {
    if (!keepOrder) this._order = [];   // kept when only the data is changing
    this._layers.clear();
    this._gLayers.selectAll('g').remove();
    this._renderRaf();
  }

  /**
   * Programmatically set the visible X domain.
   * Called by DateRangePicker and Brush.
   * @param {[Date, Date]} domain
   */
  setXDomain([t0, t1]) {
    if (!(t0 instanceof Date) || !(t1 instanceof Date)) return;
    if (t0 >= t1) return;
    // Convert the requested domain into a zoom transform
    const { iW }  = this._dims();
    const x0      = this._xBase(t0);
    const x1      = this._xBase(t1);
    const spanPx  = x1 - x0;
    if (spanPx <= 0) return;
    const k = iW / spanPx;
    const x = -x0 * k;
    this._ztX = d3.zoomIdentity.translate(x, 0).scale(k);
    this._syncZoomToTransforms();
    this._renderRaf();
  }

  /**
   * Reset both axes to the full data extent.
   */
  resetZoom() {
    this._ztX = d3.zoomIdentity;
    this._ztY = d3.zoomIdentity;
    this._syncZoomToTransforms();
    this._renderRaf();
    events.emit(EVENTS.ZOOM_RESET, null);
  }

  /**
   * Lock or unlock chart pan/zoom interaction.
   *
   * Pass true while a marker is being dragged so the zoom rect does not
   * compete with D3 drag handlers on the annotation markers.
   * Pass false on drag end to restore normal interaction.
   *
   * @param {boolean} locked
   */
  setInteractionLocked(locked) {
    if (!this._zoomRect) return;
    this._zoomRect.style('pointer-events', locked ? 'none' : null);
  }

  /**
   * Return the underlying D3 selection for the zoom/pan overlay rect.
   * Used by Annotations.js to attach a click-to-place handler on the
   * same element that drives pan/zoom, so click and drag can share
   * one hit-testing surface instead of stacking competing rects.
   *
   * @returns {d3.Selection|null}
   */
  getZoomRect() {
    return this._zoomRect ?? null;
  }

  /**
   * Whether the most recently completed pointer gesture on the zoom rect
   * involved movement past the drag threshold (i.e. was a pan, not a click).
   *
   * Call this from a 'click' handler attached to the same zoom rect to
   * distinguish "user clicked to place a marker" from "user just finished
   * panning and the click fired at gesture end".
   *
   * @returns {boolean}
   */
  wasLastGestureADrag() {
    return this._gestureWasDrag;
  }

  /**
   * Return the currently visible x domain as [Date, Date].
   * @returns {[Date, Date]|null}
   */
  getXDomain() {
    if (!this._xs) return null;
    return this._xs.domain();
  }

  /**
   * Return the currently visible y domain as [number, number].
   * @returns {[number, number]|null}
   */
  getYDomain() {
    if (!this._ys) return null;
    return this._ys.domain();
  }

  /**
   * Return the current rescaled X scale (for Brush and Tooltip use).
   * @returns {d3.ScaleTime|null}
   */
  getXScale() { return this._xs ?? null; }

  /**
   * Return the current rescaled Y scale.
   * @returns {d3.ScaleLinear|null}
   */
  getYScale() { return this._ys ?? null; }

  /**
   * Return the Y scale a layer is drawn against: its own scale for a
   * right-axis layer, otherwise the main (left) scale.
   * @param {string} id
   * @returns {d3.ScaleLinear|null}
   */
  getLayerYScale(id) {
    const layer = this._layers.get(id);
    if (layer?.axis !== 'right') return this._ys ?? null;
    const [lo, hi] = _paddedExtent([layer.samples]);
    return this._ztY.rescaleY(this._yBase.copy().domain([lo, hi]));
  }

  /**
   * Return the inner plot dimensions.
   * @returns {{ iW: number, iH: number }}
   */
  getInnerDims() {
    const { iW, iH } = this._dims();
    return { iW, iH };
  }

  /**
   * Return the margin object (for Brush positioning).
   * @returns {{ top, right, bottom, left }}
   */
  getMargin() { return { ...MARGIN }; }

  /**
   * Return the root SVG D3 selection (for Tooltip overlay attachment).
   * @returns {d3.Selection}
   */
  getSVG() { return this._svg; }

  /**
   * Return the clipped curves group (for Annotations and MinMaxMarkers).
   * @returns {d3.Selection}
   */
  getCurvesGroup() { return this._gCurves; }

  /**
   * Recalculate dimensions after a container resize and redraw.
   * Call this from a ResizeObserver.
   */
  resize() {
    this._build();
  }

  /**
   * Tear down the SVG and all event listeners.
   */
  destroy() {
    this._renderRaf.cancel();
    if (this._svg) this._svg.remove();
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  /**
   * (Re)build the entire SVG structure.
   * Called on construction and on resize.
   */
  _build() {
    const { W, H, iW, iH } = this._dims();

    // Remove previous SVG if rebuilding after resize
    d3.select(this._container).select('svg.chart-svg').remove();

    const svg = d3.select(this._container)
      .append('svg')
      .attr('class', 'chart-svg')
      .attr('width',  W)
      .attr('height', H);

    this._svg = svg;

    // Clip path — all data content is clipped to the inner plot area
    svg.append('defs')
      .append('clipPath')
      .attr('id', 'chart-clip')
      .append('rect')
      .attr('width',  iW)
      .attr('height', iH + 1);  // +1 to avoid clipping the baseline

    // Root group translated to plot origin
    const root = svg.append('g')
      .attr('transform', `translate(${MARGIN.left},${MARGIN.top})`);

    this._gGrid    = root.append('g').attr('class', 'g-grid');
    this._gArea    = root.append('g').attr('class', 'g-area')
                        .attr('clip-path', 'url(#chart-clip)');
    // Raw line sits below the overlays so they stay readable
    this._gRaw     = root.append('g').attr('class', 'g-raw')
                        .attr('clip-path', 'url(#chart-clip)');
    this._gLayers  = root.append('g').attr('class', 'g-layers')
                        .attr('clip-path', 'url(#chart-clip)');
    this._gAxes    = root.append('g').attr('class', 'g-axes');
    this._gCurves  = root.append('g').attr('class', 'g-curves')
                        .attr('clip-path', 'url(#chart-clip)');

    // Invisible overlay rect for zoom interaction (must be last / on top)
    this._zoomRect = root.append('rect')
      .attr('class', 'zoom-rect')
      .attr('width',  iW)
      .attr('height', iH)
      .attr('fill',   'transparent')
      .style('cursor', 'crosshair');

    this._buildScales(iW, iH);
    this._buildZoom(iW, iH);

    // Re-render if we already have data
    if (this._samples.length > 0) {
      this._fitScales();
      this._render();
    }
  }

  // ── Scales ─────────────────────────────────────────────────────────────────

  _buildScales(iW, iH) {
    this._xBase = d3.scaleTime().range([0, iW]);
    this._yBase = d3.scaleLinear().range([iH, 0]);
    // Start with identity rescaled copies
    this._xs    = this._xBase.copy();
    this._ys    = this._yBase.copy();
  }

  /**
   * Set xBase and yBase domains to fit the current data.
   * Preserves any active zoom transforms by reapplying them.
   */
  _fitScales() {
    if (this._samples.length === 0) {
      this._xBase.domain([new Date(Date.now() - 86400000), new Date()]);
      this._yBase.domain([0, 1]);
      this._applyTransforms();
      return;
    }

    const xExtent = d3.extent(this._samples, (d) => d.t);
    this._xBase.domain(xExtent);

    // Left Y domain: raw data plus every overlay that shares the left axis
    const series = [this._samples];
    for (const layer of this._layers.values()) {
      if (layer.axis !== 'right') series.push(layer.samples);
    }
    this._yBase.domain(_paddedExtent(series));

    this._applyTransforms();
  }

  /**
   * Refit after the overlays change, keeping the current zoom. Tells
   * listeners (annotations, markers) when the left scale has moved.
   */
  _refit() {
    if (!this._samples.length || !this._ys) return;
    const [lo, hi] = this._ys.domain();
    this._fitScales();
    const [newLo, newHi] = this._ys.domain();
    if (newLo !== lo || newHi !== hi) this._emitZoom();
  }

  // ── Zoom ───────────────────────────────────────────────────────────────────

  _buildZoom(iW, iH) {
    // X zoom
    this._zoomX = d3.zoom()
      .scaleExtent([0.5, 2000])
      .translateExtent([[-iW * 10, 0], [iW * 11, iH]])
      .on('zoom', (e) => {
        this._ztX = e.transform;
        this._applyTransforms();
        this._renderRaf();
        this._emitZoom();
      });

    // Attach X zoom to the overlay rect (default interaction). Shift+wheel is
    // left to the Y handler below; the rest matches D3's default filter.
    this._zoomX.filter((e) => e.type === 'wheel' ? !e.shiftKey : !e.ctrlKey && !e.button);
    this._zoomRect.call(this._zoomX);

    // Shift+wheel → Y zoom
    this._zoomRect.on('wheel.y', (e) => {
      if (!e.shiftKey) return;
      e.preventDefault();
      // Some browsers report Shift+wheel as horizontal scrolling
      const amount = e.deltaY || e.deltaX;
      if (!amount) return;
      const { k, y } = this._ztY;
      const newK     = Math.min(50, Math.max(0.2, k * (amount > 0 ? 0.8 : 1.25)));
      // Keep the value under the cursor where it is
      const mouseY   = d3.pointer(e)[1];
      const newY     = mouseY - (mouseY - y) * (newK / k);
      this._ztY      = d3.zoomIdentity.translate(0, newY).scale(newK);
      this._applyTransforms();
      this._renderRaf();
      this._emitZoom();
    }, { passive: false });

    // Double-click → reset zoom
    this._zoomRect.on('dblclick', () => this.resetZoom());

    // ── Click-vs-drag gesture tracking ──────────────────────────────────────
    // Runs alongside D3's own zoom/drag handling (does not call
    // preventDefault/stopPropagation) so panning is unaffected. Records
    // whether the pointer moved past DRAG_PX between mousedown and mouseup
    // so a 'click' listener elsewhere (Annotations.js) can tell a true
    // click apart from the click event that fires at the end of a pan.
    const DRAG_PX = 4;

    this._zoomRect.on('mousedown.gesture', (e) => {
      this._gestureStart   = [e.clientX, e.clientY];
      this._gestureWasDrag = false;
    });

    this._zoomRect.on('mousemove.gesture', (e) => {
      if (!this._gestureStart) return;
      const dx = e.clientX - this._gestureStart[0];
      const dy = e.clientY - this._gestureStart[1];
      if (Math.hypot(dx, dy) > DRAG_PX) this._gestureWasDrag = true;
    });

    this._zoomRect.on('mouseup.gesture', () => {
      this._gestureStart = null;
      // _gestureWasDrag intentionally left as-is here; the 'click' event
      // fires immediately after 'mouseup' for the same gesture, so the
      // consumer reads wasLastGestureADrag() during its click handler.
    });

    // Sync the D3 zoom behaviour's internal state with our stored transforms
    this._syncZoomToTransforms();
  }

  /**
   * Recompute xs and ys from the current zoom transforms.
   */
  _applyTransforms() {
    this._xs = this._ztX.rescaleX(this._xBase);
    this._ys = this._ztY.rescaleY(this._yBase);
  }

  /**
   * Push the current _ztX/_ztY back into D3 zoom's internal state
   * so wheel deltas are applied relative to the correct base.
   */
  _syncZoomToTransforms() {
    if (this._zoomRect && this._zoomX) {
      this._zoomRect.call(this._zoomX.transform, this._ztX);
    }
  }

  _emitZoom() {
    if (!this._xs || !this._ys) return;
    events.emit(EVENTS.ZOOM_CHANGE, {
      transform: { k: this._ztX.k, x: this._ztX.x, y: this._ztX.y },
      xDomain:   this._xs.domain(),
      yDomain:   this._ys.domain(),
    });
    if (this._opts.onZoom) {
      this._opts.onZoom({
        xs:      this._xs,
        ys:      this._ys,
        xDomain: this._xs.domain(),
        yDomain: this._ys.domain(),
      });
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    if (!this._svg || !this._xs || !this._ys) return;
    const { iW, iH } = this._dims();
    if (iW <= 0 || iH <= 0) return;

    this._drawGrid(iW, iH);
    this._drawAxes(iW, iH);
    this._drawArea(iW, iH);
    this._drawLayers(iW);
    this._drawRightAxis(iW, iH);
    this._renderListeners.forEach((fn) => fn());
  }

  // ── Grid ───────────────────────────────────────────────────────────────────

  _drawGrid(iW, iH) {
    this._gGrid.selectAll('*').remove();

    const xTicks = this._xs.ticks(iW < 800 ? Math.max(2, Math.floor(iW / 100)) : 10);
    const yTicks = this._ys.ticks(8);

    // Vertical grid lines
    this._gGrid.selectAll('line.vg')
      .data(xTicks)
      .join('line')
      .attr('class', 'grid-line')
      .attr('x1', (t) => this._xs(t))
      .attr('x2', (t) => this._xs(t))
      .attr('y1', 0)
      .attr('y2', iH);

    // Horizontal grid lines
    this._gGrid.selectAll('line.hg')
      .data(yTicks)
      .join('line')
      .attr('class', 'grid-line')
      .attr('x1', 0)
      .attr('x2', iW)
      .attr('y1', (v) => this._ys(v))
      .attr('y2', (v) => this._ys(v));
  }

  // ── Axes ───────────────────────────────────────────────────────────────────

  _drawAxes(iW, iH) {
    this._gAxes.selectAll('*').remove();

    // Axis baselines
    this._gAxes.append('line').attr('class', 'axis-line')
      .attr('x1', 0).attr('x2', iW).attr('y1', iH).attr('y2', iH);
    this._gAxes.append('line').attr('class', 'axis-line')
      .attr('x1', 0).attr('x2', 0).attr('y1', 0).attr('y2', iH);

    // X ticks
    const xDomain  = this._xs.domain();
    const xFmt     = axisTimeFormatter(xDomain[0], xDomain[1]);
    const xTicks   = this._xs.ticks(Math.max(2, Math.min(8, Math.floor(iW / 100))));

    xTicks.forEach((t) => {
      const x = this._xs(t);
      this._gAxes.append('line').attr('class', 'axis-tick')
        .attr('x1', x).attr('x2', x).attr('y1', iH).attr('y2', iH + 5);
      this._gAxes.append('text').attr('class', 'alabel')
        .attr('x', x).attr('y', iH + 18)
        .attr('text-anchor', 'middle')
        .text(xFmt(t));
    });

    // X axis label
    this._gAxes.append('text').attr('class', 'alabel axis-label')
      .attr('x', iW / 2).attr('y', iH + 42)
      .attr('text-anchor', 'middle')
      .attr('fill', '#9a9f9c')
      .text(this._opts.xLabel);

    // Y ticks
    const yTicks = this._ys.ticks(6);

    yTicks.forEach((v) => {
      const y = this._ys(v);
      this._gAxes.append('line').attr('class', 'axis-tick')
        .attr('x1', -5).attr('x2', 0).attr('y1', y).attr('y2', y);
      this._gAxes.append('text').attr('class', 'alabel')
        .attr('x', -10).attr('y', y + 4)
        .attr('text-anchor', 'end')
        .text(formatFixed(v, _decimalPlaces(yTicks)));
    });

    // Y axis label
    this._gAxes.append('text').attr('class', 'alabel axis-label')
      .attr('transform', `rotate(-90) translate(${-iH / 2}, -54)`)
      .attr('text-anchor', 'middle')
      .attr('fill', '#9a9f9c')
      .text(_axisTitle(this._opts.yLabel, this._opts.unit));
  }

  // ── Primary data series ────────────────────────────────────────────────────

  _drawArea(iW, iH) {
    this._gArea.selectAll('*').remove();
    this._gRaw.selectAll('*').remove();
    const opacity = this._layers.size > 0 ? PRIMARY_FADED_OPACITY : 1;
    this._gArea.attr('opacity', opacity);
    this._gRaw.attr('opacity', opacity);
    if (!this._dataVisible || this._samples.length < 2) return;

    const xs = this._xs;
    const ys = this._ys;
    const { points, curve } = this._pointsToDraw(this._samples, iW);

    const defined = (d) => isFinite(xs(d.t)) && isFinite(ys(d.v));

    // Area fill
    const areaGen = d3.area()
      .x((d) => xs(d.t))
      .y0(ys(ys.domain()[0]))
      .y1((d) => ys(d.v))
      .defined(defined)
      .curve(curve);

    const areaD = areaGen(points);
    if (areaD) {
      this._gArea.append('path')
        .attr('class', 'curve-area')
        .attr('d', areaD)
        .attr('fill', this.color)
        .attr('opacity', PRIMARY_AREA_OPACITY);
    }

    // Line
    const lineGen = d3.line()
      .x((d) => xs(d.t))
      .y((d) => ys(d.v))
      .defined(defined)
      .curve(curve);

    const lineD = lineGen(points);
    if (lineD) {
      this._gRaw.append('path')
        .attr('class', 'curve-path primary-line')
        .attr('d', lineD)
        .attr('stroke', this.color)
        .attr('stroke-width', 2)
        .attr('fill', 'none')
        .attr('stroke-linecap', 'round');
    }
  }

  /**
   * The points of a series worth drawing: those in view (plus one each
   * side). If there are more than two per pixel, keep only the lowest and
   * highest of each pixel column, so spikes remain visible.
   * @returns {{ points: Array, curve: function }}
   */
  _pointsToDraw(samples, iW) {
    const [t0, t1] = this._xs.domain();
    const bisect = d3.bisector((d) => d.t);
    const from   = Math.max(0, bisect.left(samples, t0) - 1);
    const to     = Math.min(samples.length, bisect.right(samples, t1) + 1);

    if (to - from <= iW * 2) {
      return { points: breakAtGaps(samples, from, to), curve: d3.curveCatmullRom.alpha(0.5) };
    }

    const points = [samples[from]];
    let column = null, lo = null, hi = null;
    const flush = () => {
      if (lo === null) return;
      const pair = lo.t <= hi.t ? [lo, hi] : [hi, lo];
      points.push(pair[0]);
      if (pair[1] !== pair[0]) points.push(pair[1]);
    };
    const limit = gapLimit(samples);
    for (let i = from; i < to; i++) {
      const d = samples[i];
      // Gaps are judged on the full series, before points are dropped
      if (i > from && d.t - samples[i - 1].t > limit) {
        flush();
        points.push(gapMarker(d));
        column = null;
        lo = hi = null;
      }
      const c = Math.floor(this._xs(d.t));
      if (c !== column) {
        flush();
        column = c;
        lo = hi = d;
      } else if (d.v < lo.v) {
        lo = d;
      } else if (d.v > hi.v) {
        hi = d;
      }
    }
    flush();
    points.push(samples[to - 1]);
    // Straight segments: a smoothed curve would overshoot the extremes
    return { points, curve: d3.curveLinear };
  }

  // ── Overlay layers ─────────────────────────────────────────────────────────

  _drawLayers(iW) {
    const xs = this._xs;

    for (const [id, layer] of this._layers) {
      const gId  = `layer-${id}`;
      let   gSel = this._gLayers.select(`#${gId}`);
      if (gSel.empty()) {
        gSel = this._gLayers.append('g').attr('id', gId);
      } else {
        gSel.selectAll('*').remove();
      }

      const ys      = this.getLayerYScale(id);
      const defined = (d) => isFinite(xs(d.t)) && isFinite(ys(d.v));

      if (layer.markers) {
        // Markers sit on raw values: without the raw line they would float
        if (!this._dataVisible) continue;
        const [t0, t1] = xs.domain();
        const triangle = d3.symbol(d3.symbolTriangle, MARKER_SIZE)();
        gSel.selectAll('path')
          .data(layer.samples.filter((d) => d.t >= t0 && d.t <= t1 && defined(d)))
          .join('path')
          .attr('class', 'layer-marker')
          .attr('d', triangle)
          // Point down at the sample from just above it
          .attr('transform', (d) => `translate(${xs(d.t)},${ys(d.v) - 10}) rotate(180)`)
          .attr('fill', layer.color);
        continue;
      }

      if (layer.samples.length < 2) continue;
      const { points, curve } = this._pointsToDraw(layer.samples, iW);
      const lineD = d3.line()
        .x((d) => xs(d.t))
        .y((d) => ys(d.v))
        .defined(defined)
        .curve(curve)(points);
      if (!lineD) continue;

      gSel.append('path')
        .attr('class', 'curve-path layer-line')
        .attr('d', lineD)
        .attr('stroke', layer.color)
        .attr('stroke-width', 1.5)
        .attr('stroke-dasharray', layer.dash || null)
        .attr('fill', 'none')
        .attr('opacity', 0.85)
        .attr('stroke-linecap', 'round');
    }
  }

  // ── Right-hand axis ────────────────────────────────────────────────────────

  /**
   * Axis for the most recently added right-axis layer, drawn just inside
   * the plot edge so the chart margins do not change.
   */
  _drawRightAxis(iW, iH) {
    const entry = this._order
      .map((key) => [key, this._layers.get(key)])
      .filter(([, l]) => l && l.axis === 'right' && l.samples.length)
      .pop();
    if (!entry) return;

    const [id, layer] = entry;
    const ys    = this.getLayerYScale(id);
    const ticks = ys.ticks(6);
    const g     = this._gAxes.append('g').attr('class', 'right-axis');

    g.append('line').attr('x1', iW).attr('x2', iW).attr('y1', 0).attr('y2', iH)
      .attr('stroke', layer.color);

    for (const v of ticks) {
      const y = ys(v);
      g.append('line').attr('x1', iW - 5).attr('x2', iW).attr('y1', y).attr('y2', y)
        .attr('stroke', layer.color);
      g.append('text').attr('class', 'alabel')
        .attr('x', iW - 8).attr('y', y + 4)
        .attr('text-anchor', 'end')
        .style('fill', layer.color)
        .text(formatFixed(v, _decimalPlaces(ticks)));
    }

    g.append('text').attr('class', 'alabel axis-label')
      .attr('x', iW).attr('y', -10)
      .attr('text-anchor', 'end')
      .style('fill', layer.color)
      .text(`${layer.label} (right axis)`);
  }

  // ── Dimensions ─────────────────────────────────────────────────────────────

  _dims() {
    const W  = this._container.clientWidth  || 800;
    const H  = this._container.clientHeight || 500;
    const iW = Math.max(1, W - MARGIN.left - MARGIN.right);
    const iH = Math.max(1, H - MARGIN.top  - MARGIN.bottom);
    return { W, H, iW, iH };
  }
}

// ── Module helpers ────────────────────────────────────────────────────────────

/** The unit is shown once, in the title, not on every tick. */
function _axisTitle(label, unit) {
  return !unit || label.includes(unit) ? label : `${label} (${unit})`;
}

/**
 * [min, max] of the values in several series, padded by 10%.
 * @param {Array<Array<{v:number}>>} series
 * @returns {[number, number]}
 */
function _paddedExtent(series) {
  let lo = Infinity, hi = -Infinity;
  for (const samples of series) {
    for (const d of samples) {
      if (d.v < lo) lo = d.v;
      if (d.v > hi) hi = d.v;
    }
  }
  if (lo > hi) return [0, 1];
  const pad = (hi - lo) * 0.1 || 0.5;
  return [lo - pad, hi + pad];
}

/**
 * Determine sensible decimal places for y-axis tick labels
 * based on the tick step size.
 * @param {number[]} ticks
 * @returns {number}
 */
function _decimalPlaces(ticks) {
  if (ticks.length < 2) return 2;
  const step = Math.abs(ticks[1] - ticks[0]);
  if (step === 0)    return 2;
  if (step >= 100)   return 0;
  if (step >= 1)     return 1;
  if (step >= 0.1)   return 2;
  return 3;
}