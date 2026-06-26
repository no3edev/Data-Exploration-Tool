/**
 * Dashboard.js — Channel card grid (landing page)
 *
 * Reads CHANNELS from config.js, fetches sparkline + last-entry data
 * for each, and renders a responsive card grid.
 *
 * Each card shows:
 *   - Status badge (ONLINE / DELAYED / OFFLINE)
 *   - Channel label + field
 *   - D3 micro sparkline (no axes, just the shape)
 *   - Last value + trend arrow vs. value from 1/4 of the sparkline ago
 *   - 24 h statistics row: Min · Mean · Max
 *   - "Open" button → navigates to #channel/:id/:field
 *
 * Cards auto-refresh on REFRESH_INTERVAL_MS.
 * A global refresh can be triggered by clicking the topbar refresh button.
 *
 * Usage:
 *   const dash = new Dashboard(containerEl);
 *   dash.destroy();
 */

import { CHANNELS, REFRESH_INTERVAL_MS, SPARKLINE_POINTS } from '../config.js';
import { getSparklineData }   from '../data/thingspeak.js';
import { events, EVENTS }     from '../utils/events.js';
import { el, div, listen }    from '../utils/dom.js';
import {
  formatWithUnit, formatAge,
  channelStatus, formatTrend,
  formatFixed,
} from '../utils/format.js';

// ── Sparkline visual constants ────────────────────────────────────────────────

const SPARK_H     = 56;
const SPARK_COLOR = '#4f8ef7';

const STATUS_LABELS = {
  online:  'ONLINE',
  delayed: 'DELAYED',
  offline: 'OFFLINE',
  unknown: 'UNKNOWN',
};

export class Dashboard {
  /**
   * @param {HTMLElement} containerEl  Mount point (the #view div)
   */
  constructor(containerEl) {
    this._container  = containerEl;
    this._cards      = [];     // [{ channel, cardEl, sparkEl, ... }]
    this._timer      = null;
    this._cleanups   = [];
    this._destroyed  = false;

    this._render();
    this._loadAll();
    this._startPolling();
    this._attachTopbarRefresh();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  destroy() {
    this._destroyed = true;
    clearInterval(this._timer);
    this._cleanups.forEach((fn) => fn());
    this._cleanups = [];
    this._container.innerHTML = '';
  }

  // ── Initial render ─────────────────────────────────────────────────────────

  _render() {
    this._container.innerHTML = '';

    // Page header
    const header = div('dash-header');
    header.appendChild(el('h2', { cls: 'dash-title', text: 'Channels' }));
    header.appendChild(
      el('p', { cls: 'dash-subtitle', text: `${CHANNELS.length} channel${CHANNELS.length !== 1 ? 's' : ''} configured` })
    );
    this._container.appendChild(header);

    if (CHANNELS.length === 0) {
      this._container.appendChild(
        el('p', { cls: 'dash-empty', text: 'No channels configured. Add entries to src/config.js.' })
      );
      return;
    }

    // Card grid
    const grid = div('dash-grid');
    this._container.appendChild(grid);
    this._grid = grid;

    CHANNELS.forEach((ch, idx) => {
      const card = this._buildCard(ch, idx);
      grid.appendChild(card.cardEl);
      this._cards.push(card);
    });
  }

  // ── Card DOM structure ─────────────────────────────────────────────────────

  _buildCard(ch, idx) {
    const cardEl = div('dash-card');
    cardEl.setAttribute('data-idx', idx);

    // ── Card header: status badge + label ─────────────────────────────────────
    const cardHeader = div('dash-card-header');
    const statusDot  = el('span', { cls: 'dash-status-dot status-unknown' });
    const statusText = el('span', { cls: 'dash-status-text', text: 'LOADING' });
    const nameEl     = el('span', {
      cls:  'dash-card-name',
      text: ch.label,
    });
    const fieldEl = el('span', {
      cls:  'dash-card-field',
      text: `Field ${ch.field}`,
    });

    cardHeader.appendChild(statusDot);
    cardHeader.appendChild(statusText);
    const nameWrap = div('dash-name-wrap');
    nameWrap.appendChild(nameEl);
    nameWrap.appendChild(fieldEl);
    cardHeader.appendChild(nameWrap);
    cardEl.appendChild(cardHeader);

    // ── Sparkline container ───────────────────────────────────────────────────
    const sparkWrap = div('dash-sparkline-wrap');
    sparkWrap.style.height = SPARK_H + 'px';
    cardEl.appendChild(sparkWrap);

    // ── Last value + trend ────────────────────────────────────────────────────
    const valRow   = div('dash-val-row');
    const lastVal  = el('span', { cls: 'dash-last-val', text: '—' });
    const trendEl  = el('span', { cls: 'dash-trend', text: '' });
    const ageEl    = el('span', { cls: 'dash-age',   text: '' });
    valRow.appendChild(lastVal);
    valRow.appendChild(trendEl);
    valRow.appendChild(ageEl);
    cardEl.appendChild(valRow);

    // ── Stats row: Min · Mean · Max ───────────────────────────────────────────
    const statsRow  = div('dash-stats-row');
    const minEl     = _statCell('Min', '—');
    const meanEl    = _statCell('Mean', '—');
    const maxEl     = _statCell('Max', '—');
    statsRow.appendChild(minEl.wrap);
    statsRow.appendChild(meanEl.wrap);
    statsRow.appendChild(maxEl.wrap);
    cardEl.appendChild(statsRow);

    // ── Open button ───────────────────────────────────────────────────────────
    const openBtn = el('button', {
      cls:  'dash-open-btn tbtn',
      text: 'Open →',
    });
    this._cleanups.push(
      listen(openBtn, 'click', () => {
        location.hash = `#channel/${ch.id}/${ch.field}`;
      })
    );
    cardEl.appendChild(openBtn);

    // Card itself also navigates on click (except button)
    this._cleanups.push(
      listen(cardEl, 'click', (e) => {
        if (e.target === openBtn) return;
        location.hash = `#channel/${ch.id}/${ch.field}`;
      })
    );

    return {
      ch,
      cardEl,
      sparkWrap,
      statusDot,
      statusText,
      lastVal,
      trendEl,
      ageEl,
      minVal:  minEl.val,
      meanVal: meanEl.val,
      maxVal:  maxEl.val,
    };
  }

  // ── Data loading ───────────────────────────────────────────────────────────

  async _loadAll() {
    await Promise.allSettled(
      this._cards.map((card) => this._loadCard(card))
    );
  }

  async _loadCard(card) {
    if (this._destroyed) return;
    const { ch } = card;

    try {
      const samples = await getSparklineData(
        ch.id, ch.field, ch.apiKey, SPARKLINE_POINTS
      );
      if (this._destroyed) return;
      this._updateCard(card, samples);
    } catch (err) {
      if (this._destroyed) return;
      this._setCardError(card, err);
    }
  }

  // ── Card update ────────────────────────────────────────────────────────────

  _updateCard(card, samples) {
    if (!samples || samples.length === 0) {
      this._setCardStatus(card, 'unknown');
      card.lastVal.textContent = '—';
      return;
    }

    const { ch } = card;
    const last   = samples[samples.length - 1];
    const unit   = ch.unit;

    // Status
    const status = channelStatus(last.t);
    this._setCardStatus(card, status);

    // Age
    card.ageEl.textContent = formatAge(last.t);

    // Last value
    card.lastVal.textContent = formatWithUnit(last.v, unit);

    // Trend vs. ~25% of series ago
    const refIdx  = Math.max(0, Math.floor(samples.length * 0.75));
    const ref     = samples[refIdx];
    const trend   = formatTrend(last.v, ref.v, unit);
    card.trendEl.textContent  = `${trend.arrow} ${trend.label}`;
    card.trendEl.className    = `dash-trend trend-${trend.direction}`;

    // Stats across all sparkline samples
    let min = Infinity, max = -Infinity, sum = 0;
    for (const d of samples) {
      if (d.v < min) min = d.v;
      if (d.v > max) max = d.v;
      sum += d.v;
    }
    const mean = sum / samples.length;
    const dp   = _decimalPlaces(max - min);

    card.minVal.textContent  = formatFixed(min,  dp) + (unit ? ' ' + unit : '');
    card.meanVal.textContent = formatFixed(mean, dp) + (unit ? ' ' + unit : '');
    card.maxVal.textContent  = formatFixed(max,  dp) + (unit ? ' ' + unit : '');

    // Sparkline
    this._drawSparkline(card.sparkWrap, samples, ch.unit);
  }

  _setCardStatus(card, status) {
    card.statusDot.className  = `dash-status-dot status-${status}`;
    card.statusText.textContent = STATUS_LABELS[status] ?? 'UNKNOWN';
  }

  _setCardError(card, _err) {
    this._setCardStatus(card, 'offline');
    card.lastVal.textContent = 'Error';
  }

  // ── Sparkline ──────────────────────────────────────────────────────────────

  _drawSparkline(container, samples, _unit) {
    container.innerHTML = '';
    if (samples.length < 2) return;

    const W  = container.clientWidth  || 220;
    const H  = SPARK_H;

    const svg = d3.select(container)
      .append('svg')
      .attr('width',  '100%')
      .attr('height', H)
      .attr('viewBox', `0 0 ${W} ${H}`)
      .attr('preserveAspectRatio', 'none');

    const xs = d3.scaleTime()
      .domain(d3.extent(samples, (d) => d.t))
      .range([0, W]);

    const [lo, hi] = d3.extent(samples, (d) => d.v);
    const pad = Math.abs(hi - lo) * 0.1 || 0.5;
    const ys  = d3.scaleLinear()
      .domain([lo - pad, hi + pad])
      .range([H, 0]);

    // Area fill
    const areaGen = d3.area()
      .x((d) => xs(d.t))
      .y0(H)
      .y1((d) => ys(d.v))
      .curve(d3.curveCatmullRom.alpha(0.5));

    svg.append('path')
      .attr('d', areaGen(samples))
      .attr('fill',    SPARK_COLOR)
      .attr('opacity', 0.08);

    // Line
    const lineGen = d3.line()
      .x((d) => xs(d.t))
      .y((d) => ys(d.v))
      .curve(d3.curveCatmullRom.alpha(0.5));

    svg.append('path')
      .attr('d',            lineGen(samples))
      .attr('stroke',       SPARK_COLOR)
      .attr('stroke-width', 1.5)
      .attr('fill',         'none');

    // Last-value dot
    const last = samples[samples.length - 1];
    svg.append('circle')
      .attr('cx',           xs(last.t))
      .attr('cy',           ys(last.v))
      .attr('r',            3)
      .attr('fill',         SPARK_COLOR)
      .attr('stroke',       'var(--bg1)')
      .attr('stroke-width', 1.5);
  }

  // ── Polling ────────────────────────────────────────────────────────────────

  _startPolling() {
    this._timer = setInterval(() => {
      if (!this._destroyed) this._loadAll();
    }, REFRESH_INTERVAL_MS);
  }

  // ── Topbar refresh button ──────────────────────────────────────────────────

  _attachTopbarRefresh() {
    const btn = document.querySelector('#refresh-all');
    if (!btn) return;
    this._cleanups.push(
      listen(btn, 'click', () => this._loadAll())
    );
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _statCell(label, value) {
  const wrap  = div('dash-stat-cell');
  const lbl   = el('span', { cls: 'dash-stat-label', text: label });
  const val   = el('span', { cls: 'dash-stat-value', text: value });
  wrap.appendChild(lbl);
  wrap.appendChild(val);
  return { wrap, val };
}

function _decimalPlaces(range) {
  if (range >= 100) return 0;
  if (range >= 1)   return 1;
  if (range >= 0.1) return 2;
  return 3;
}