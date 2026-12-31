/**
 * Brush.js — Overview timeline with D3 brush selection
 *
 * Renders a compact SVG below the main chart showing the full data
 * extent. A brush rectangle represents the currently visible window.
 *
 * Sync contract:
 *   - User drags brush  → calls chart.setXDomain() → ChartEngine zooms
 *   - ChartEngine zooms → emits ZOOM_CHANGE        → Brush updates rect
 *
 * The Brush never modifies ChartEngine internals directly — it only
 * calls the public setXDomain() method and listens on the event bus.
 *
 * Usage:
 *   const brush = new Brush(containerEl, chart);
 *   brush.setData(samples);
 *   // later:
 *   brush.destroy();
 */

import { events, EVENTS } from '../utils/events.js';
import { throttleRaf }    from '../utils/dom.js';
import { breakAtGaps }    from '../utils/series.js';

// ── Layout ────────────────────────────────────────────────────────────────────

const HEIGHT  = 64;   // total SVG height
const MARGIN  = { top: 8, right: 28, bottom: 20, left: 64 };
const PRIMARY = '#5aa2ff';

export class Brush {
  /**
   * @param {HTMLElement} containerEl  Div that will contain the overview SVG
   * @param {object}      chart        ChartEngine instance
   */
  constructor(containerEl, chart) {
    this._container = containerEl;
    this._chart     = chart;
    this._samples   = [];
    this._unsubZoom = null;
    this._suppress  = false;   // prevent feedback loop when brush updates programmatically

    this._renderRaf = throttleRaf(() => this._render());
    this._build();
    this._renderRaf();   // start in the empty state until data arrives
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Set the full dataset and redraw the overview.
   * An empty array clears the overview and disables the brush.
   * @param {Array<{t:Date,v:number}>} samples
   */
  setData(samples) {
    this._samples = Array.isArray(samples) ? samples : [];
    this._fitScales();
    this._renderRaf();
    // Reset brush to full extent
    this._moveBrushToFullExtent();
  }

  /**
   * Recalculate after a container resize.
   */
  resize() {
    this._build();
    this._fitScales();   // no-op without data
    this._renderRaf();
  }

  /**
   * Tear down SVG and event listeners.
   */
  destroy() {
    this._renderRaf.cancel();
    if (this._unsubZoom) this._unsubZoom();
    if (this._svg) this._svg.remove();
  }

  // ── Build ──────────────────────────────────────────────────────────────────

  _build() {
    const { W, iW, iH } = this._dims();

    d3.select(this._container).select('svg.brush-svg').remove();

    const svg = d3.select(this._container)
      .append('svg')
      .attr('class', 'brush-svg')
      .attr('width',  W)
      .attr('height', HEIGHT)
      .style('display', 'block');

    this._svg = svg;

    // Clip path
    svg.append('defs')
      .append('clipPath').attr('id', 'brush-clip')
      .append('rect').attr('width', iW).attr('height', iH);

    const root = svg.append('g')
      .attr('transform', `translate(${MARGIN.left},${MARGIN.top})`);

    this._gPath  = root.append('g').attr('clip-path', 'url(#brush-clip)');
    this._gBrush = root.append('g').attr('class', 'brush-g');
    this._gAxis  = root.append('g').attr('class', 'brush-axis')
                       .attr('transform', `translate(0,${iH})`);

    // Scales
    this._xScale = d3.scaleTime().range([0, iW]);
    this._yScale = d3.scaleLinear().range([iH, 0]);

    // D3 brush
    this._brushBehaviour = d3.brushX()
      .extent([[0, 0], [iW, iH]])
      .on('brush',  (e) => this._onBrush(e))
      .on('end',    (e) => this._onBrushEnd(e));

    this._gBrush.call(this._brushBehaviour);
    this._styleBrush();

    // Subscribe to main chart zoom changes
    if (this._unsubZoom) this._unsubZoom();
    this._unsubZoom = events.on(EVENTS.ZOOM_CHANGE, ({ xDomain }) => {
      this._onExternalZoom(xDomain);
    });
  }

  // ── Scales ─────────────────────────────────────────────────────────────────

  _fitScales() {
    if (!this._samples.length) return;
    this._xScale.domain(d3.extent(this._samples, (d) => d.t));
    const [lo, hi] = d3.extent(this._samples, (d) => d.v);
    const pad = Math.abs(hi - lo) * 0.1 || 0.5;
    this._yScale.domain([lo - pad, hi + pad]);
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  _render() {
    if (!this._svg) return;
    const { iH } = this._dims();
    const empty  = this._samples.length === 0;

    // Erase the previous drawing even when there is nothing new to draw
    this._gPath.selectAll('*').remove();
    this._gBrush.style('display', empty ? 'none' : null);
    if (empty) {
      this._gAxis.selectAll('*').remove();
      return;
    }

    const defined = (d) =>
      isFinite(this._xScale(d.t)) && isFinite(this._yScale(d.v));

    const points = breakAtGaps(this._samples);

    // Area fill
    const areaGen = d3.area()
      .x((d) => this._xScale(d.t))
      .y0(iH)
      .y1((d) => this._yScale(d.v))
      .defined(defined)
      .curve(d3.curveCatmullRom.alpha(0.5));

    const areaD = areaGen(points);
    if (areaD) {
      this._gPath.append('path')
        .attr('d', areaD)
        .attr('fill', this._chart.color)
        .attr('opacity', 0.12);
    }

    // Line
    const lineGen = d3.line()
      .x((d) => this._xScale(d.t))
      .y((d) => this._yScale(d.v))
      .defined(defined)
      .curve(d3.curveCatmullRom.alpha(0.5));

    const lineD = lineGen(points);
    if (lineD) {
      this._gPath.append('path')
        .attr('d', lineD)
        .attr('stroke', this._chart.color)
        .attr('stroke-width', 1)
        .attr('stroke-linecap', 'round')
        .attr('fill', 'none')
        .attr('opacity', 0.5);
    }

    // X axis (minimal — just ticks)
    const xAxis = d3.axisBottom(this._xScale)
      .ticks(5)
      .tickSize(3)
      .tickFormat((d) => {
        const [t0, t1] = this._xScale.domain();
        const spanMs   = t1 - t0;
        if (spanMs < 86_400_000) {
          return d3.timeFormat('%H:%M')(d);
        }
        return d3.timeFormat('%d %b')(d);
      });

    this._gAxis.call(xAxis);
    this._styleAxis();
  }

  // ── Brush interaction ──────────────────────────────────────────────────────

  _onBrush(e) {
    // Ignore programmatic brush moves (would cause feedback loop)
    if (this._suppress) return;
    if (!e.selection)   return;
    const [x0, x1] = e.selection;
    const t0 = this._xScale.invert(x0);
    const t1 = this._xScale.invert(x1);
    if (t0 >= t1) return;
    this._chart.setXDomain([t0, t1]);
  }

  _onBrushEnd(e) {
    // If user clears the brush (clicks without dragging), reset zoom
    if (!e.selection && !this._suppress) {
      this._chart.resetZoom();
    }
  }

  /**
   * Called when ChartEngine emits ZOOM_CHANGE.
   * Moves the brush rect to reflect the new visible domain.
   * @param {[Date, Date]} xDomain
   */
  _onExternalZoom(xDomain) {
    if (!xDomain || !this._xScale || !this._samples.length) return;
    const [t0, t1]  = xDomain;
    const fullDomain = this._xScale.domain();

    // If the zoomed domain covers the full extent, clear the brush
    const isFullExtent =
      Math.abs(t0 - fullDomain[0]) < 1000 &&
      Math.abs(t1 - fullDomain[1]) < 1000;

    this._suppress = true;
    if (isFullExtent) {
      this._gBrush.call(this._brushBehaviour.move, null);
    } else {
      const px0 = this._xScale(t0);
      const px1 = this._xScale(t1);
      this._gBrush.call(this._brushBehaviour.move, [px0, px1]);
    }
    this._suppress = false;
  }

  _moveBrushToFullExtent() {
    if (!this._brushBehaviour) return;
    this._suppress = true;
    this._gBrush.call(this._brushBehaviour.move, null);
    this._suppress = false;
  }

  // ── Styling ────────────────────────────────────────────────────────────────

  /**
   * Apply dark-theme styles to the D3 brush handles and selection rect.
   * D3 brush renders its own elements; we restyle them after each call.
   */
  _styleBrush() {
    // Selection rectangle
    this._gBrush.select('.selection')
      .attr('fill',           '#e9e6df')
      .attr('fill-opacity',   0.15)
      .attr('stroke',         '#e9e6df')
      .attr('stroke-width',   1)
      .attr('stroke-opacity', 0.6);

    // Handles (left / right resize grips)
    this._gBrush.selectAll('.handle')
      .attr('fill',    '#e9e6df')
      .attr('opacity', 0.7);

    // Overlay (the transparent background that captures events)
    this._gBrush.select('.overlay')
      .attr('fill', 'transparent');
  }

  _styleAxis() {
    this._gAxis.select('.domain').attr('stroke', 'var(--border2)');
    this._gAxis.selectAll('.tick line').attr('stroke', 'var(--border2)');
    this._gAxis.selectAll('.tick text')
      .attr('fill',      'var(--text2)')
      .attr('font-size', '10px')
      .attr('font-family', "'IBM Plex Sans', system-ui, sans-serif");
  }

  // ── Dimensions ─────────────────────────────────────────────────────────────

  _dims() {
    const W  = this._container.clientWidth || 800;
    const iW = Math.max(1, W   - MARGIN.left - MARGIN.right);
    const iH = Math.max(1, HEIGHT - MARGIN.top  - MARGIN.bottom);
    return { W, iW, iH };
  }
}