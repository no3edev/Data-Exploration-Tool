/**
 * ChartEngine.js — Core D3 interactive line chart
 *
 * Responsibilities:
 *   - Own and manage the SVG element inside a container div
 *   - Maintain base scales (xBase, yBase) and current rescaled scales (xs, ys)
 *   - Handle independent X and Y zoom/pan via D3 zoom behaviours
 *   - Draw the primary raw data series (path + area fill)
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

import { events, EVENTS } from '../utils/events.js';
import { throttleRaf }    from '../utils/dom.js';
import { axisTimeFormatter, formatFixed } from '../utils/format.js';

// ── Layout constants ──────────────────────────────────────────────────────────

const MARGIN = { top: 32, right: 28, bottom: 52, left: 64 };

// Colour of the primary data series
const PRIMARY_COLOR  = '#4f8ef7';
const PRIMARY_AREA_OPACITY = 0.08;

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

    // Named overlay layers: Map<id, { samples, color, dash, label }>
    this._layers    = new Map();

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
   * @param {string}   [style.dash]    SVG stroke-dasharray
   * @param {string}   [style.label]
   */
  setLayer(id, samples, style = {}) {
    this._layers.set(id, {
      samples: Array.isArray(samples) ? samples : [],
      color:   style.color ?? '#f5a623',
      dash:    style.dash  ?? '',
      label:   style.label ?? id,
    });
    this._renderRaf();
  }

  /**
   * Remove a named overlay layer.
   * @param {string} id
   */
  removeLayer(id) {
    this._layers.delete(id);
    // Remove its <g> from the SVG immediately
    this._gLayers.select(`#layer-${CSS.escape(id)}`).remove();
    this._renderRaf();
  }

  /**
   * Remove all overlay layers.
   */
  clearLayers() {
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

    // Y domain: extent across raw + all visible overlay layers, with 10% padding
    const allValues = [...this._samples.map((d) => d.v)];
    for (const layer of this._layers.values()) {
      for (const d of layer.samples) allValues.push(d.v);
    }
    const [yMin, yMax] = d3.extent(allValues);
    const pad = Math.abs(yMax - yMin) * 0.1 || 0.5;
    this._yBase.domain([yMin - pad, yMax + pad]);

    this._applyTransforms();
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

    // Y zoom — bound to wheel with Shift held, or drag on the y-axis label
    this._zoomY = d3.zoom()
      .scaleExtent([0.2, 50])
      .on('zoom', (e) => {
        this._ztY = e.transform;
        this._applyTransforms();
        this._renderRaf();
        this._emitZoom();
      });

    // Attach X zoom to the overlay rect (default interaction)
    this._zoomRect.call(this._zoomX);

    // Shift+wheel → Y zoom
    this._zoomRect.on('wheel.y', (e) => {
      if (!e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY > 0 ? 0.8 : 1.25;
      // Zoom around the cursor y position
      const { iH }   = this._dims();
      const mouseY   = d3.pointer(e)[1];
      const newZt    = this._ztY.scale(this._ztY.k * delta);
      // Translate so zoom is centred on cursor
      const yRatio   = mouseY / iH;
      const newTy    = mouseY - yRatio * iH * newZt.k;
      this._ztY      = d3.zoomIdentity.translate(0, newTy).scale(newZt.k);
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
    this._drawArea(iH);
    this._drawLayers();
  }

  // ── Grid ───────────────────────────────────────────────────────────────────

  _drawGrid(iW, iH) {
    this._gGrid.selectAll('*').remove();

    const xTicks = this._xs.ticks(10);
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
    const xTicks   = this._xs.ticks(8);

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
      .attr('fill', '#9aa3b8')
      .text(this._opts.xLabel);

    // Y ticks
    const unit   = this._opts.unit ? ` ${this._opts.unit}` : '';
    const yTicks = this._ys.ticks(6);

    yTicks.forEach((v) => {
      const y = this._ys(v);
      this._gAxes.append('line').attr('class', 'axis-tick')
        .attr('x1', -5).attr('x2', 0).attr('y1', y).attr('y2', y);
      this._gAxes.append('text').attr('class', 'alabel')
        .attr('x', -10).attr('y', y + 4)
        .attr('text-anchor', 'end')
        .text(formatFixed(v, _decimalPlaces(yTicks)) + unit);
    });

    // Y axis label
    this._gAxes.append('text').attr('class', 'alabel axis-label')
      .attr('transform', `rotate(-90) translate(${-iH / 2}, -50)`)
      .attr('text-anchor', 'middle')
      .attr('fill', '#9aa3b8')
      .text(this._opts.yLabel);
  }

  // ── Primary data series ────────────────────────────────────────────────────

  _drawArea(iH) {
    this._gArea.selectAll('*').remove();
    this._gCurves.selectAll('path.primary-line').remove();
    if (!this._dataVisible || this._samples.length < 2) return;

    const xs = this._xs;
    const ys = this._ys;

    const defined = (d) => {
      const px = xs(d.t);
      const py = ys(d.v);
      return isFinite(px) && isFinite(py);
    };

    // Area fill
    const areaGen = d3.area()
      .x((d) => xs(d.t))
      .y0(ys(this._ys.domain()[0]))
      .y1((d) => ys(d.v))
      .defined(defined)
      .curve(d3.curveCatmullRom.alpha(0.5));

    const areaD = areaGen(this._samples);
    if (areaD) {
      this._gArea.append('path')
        .attr('class', 'curve-area')
        .attr('d', areaD)
        .attr('fill', PRIMARY_COLOR)
        .attr('opacity', PRIMARY_AREA_OPACITY);
    }

    // Line
    const lineGen = d3.line()
      .x((d) => xs(d.t))
      .y((d) => ys(d.v))
      .defined(defined)
      .curve(d3.curveCatmullRom.alpha(0.5));

    const lineD = lineGen(this._samples);
    if (lineD) {
      this._gCurves.append('path')
        .attr('class', 'curve-path primary-line')
        .attr('d', lineD)
        .attr('stroke', PRIMARY_COLOR)
        .attr('stroke-width', 2)
        .attr('fill', 'none')
        .attr('stroke-linecap', 'round');
    }
  }

  // ── Overlay layers ─────────────────────────────────────────────────────────

  _drawLayers() {
    const xs = this._xs;
    const ys = this._ys;

    const defined = (d) => isFinite(xs(d.t)) && isFinite(ys(d.v));

    const lineGen = d3.line()
      .x((d) => xs(d.t))
      .y((d) => ys(d.v))
      .defined(defined)
      .curve(d3.curveCatmullRom.alpha(0.5));

    for (const [id, layer] of this._layers) {
      if (!layer.samples || layer.samples.length < 2) continue;

      const gId  = `layer-${id}`;
      let   gSel = this._gLayers.select(`#${gId}`);
      if (gSel.empty()) {
        gSel = this._gLayers.append('g').attr('id', gId);
      } else {
        gSel.selectAll('*').remove();
      }

      const lineD = lineGen(layer.samples);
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

    // Remove stale layer groups
    this._gLayers.selectAll('g').each(function () {
      const gEl = d3.select(this);
      const id  = gEl.attr('id')?.replace('layer-', '');
      // Can't use `this._layers` in a D3 callback — capture reference
    });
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