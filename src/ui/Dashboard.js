/**
 * Dashboard.js — Field cards grouped by channel (landing page)
 *
 * Shows the fields ticked on the Connect screen. Each channel is fetched with one
 * request and its cards are listed under its name.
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

import { REFRESH_INTERVAL_MS, SPARKLINE_POINTS } from '../config.js';
import { getChannelSamples,
         getLastEntry }       from '../data/thingspeak.js';
import { connections }        from '../data/connections.js';
import { events, EVENTS }     from '../utils/events.js';
import { el, div, listen }    from '../utils/dom.js';
import {
  formatWithUnit, formatAge,
  channelStatus, formatTrend,
  formatFixed,
} from '../utils/format.js';

// ── Sparkline visual constants ────────────────────────────────────────────────

const SPARK_H     = 56;
const FETCH_ENTRIES = 200;   // per channel; fields may be filled at different times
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
    this._cards      = [];     // [{ ch, cardEl, sparkWrap, ... }]
    this._groups     = _groupByChannel();   // [{ id, apiKey, name, fields, cards }]
    this._abort      = new AbortController();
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
    this._abort.abort();
    clearInterval(this._timer);
    this._cleanups.forEach((fn) => fn());
    this._cleanups = [];
    this._container.innerHTML = '';
  }

  // ── Initial render ─────────────────────────────────────────────────────────

  _render() {
    this._container.innerHTML = '';

    // Scrolling wrapper — #view is overflow:hidden so each view
    // manages its own scroll. Dashboard content lives in here.
    const scrollWrap = div('dash-scroll-wrap');
    this._container.appendChild(scrollWrap);

    // Page header
    const header = div('dash-header');
    header.appendChild(el('h2', { cls: 'dash-title', text: 'Channels' }));
    const count = this._groups.reduce((n, g) => n + g.fields.length, 0);
    header.appendChild(el('p', { cls: 'dash-subtitle',
      text: `${_plural(this._groups.length, 'channel')} · ${_plural(count, 'field')}` }));
    const manage = el('button', { cls: 'tbtn', text: 'Channels', attrs: { type: 'button' },
      style: { marginTop: '10px' } });
    this._cleanups.push(listen(manage, 'click', () => { location.hash = '#connect'; }));
    header.appendChild(manage);
    scrollWrap.appendChild(header);

    if (this._groups.length === 0) {
      scrollWrap.appendChild(
        el('p', { cls: 'dash-empty', text: 'No fields to show. Choose some on the Channels screen.' })
      );
      return;
    }

    // One heading and card grid per channel
    this._groups.forEach((group) => {
      const section = el('section', { cls: 'dash-group' });
      section.appendChild(el('h3', { cls: 'dash-title dash-group-name', text: group.name,
        style: { padding: '8px 24px 10px' } }));
      const grid = div('dash-grid');
      section.appendChild(grid);
      scrollWrap.appendChild(section);

      group.cards = group.fields.map((ch) => {
        const card = this._buildCard(ch, this._cards.length);
        grid.appendChild(card.cardEl);
        this._cards.push(card);
        return card;
      });
    });
  }

  // ── Card DOM structure ─────────────────────────────────────────────────────

  _buildCard(ch, idx) {
    const cardEl = div('dash-card');
    cardEl.setAttribute('data-idx', idx);

    // ── Card header: channel name + field only ────────────────────────────────
    const cardHeader = div('dash-card-header');
    const nameWrap   = div('dash-name-wrap');
    nameWrap.appendChild(el('span', { cls: 'dash-card-name', text: ch.label }));
    nameWrap.appendChild(el('span', { cls: 'dash-card-field', text: `Field ${ch.field}` }));
    cardHeader.appendChild(nameWrap);
    cardEl.appendChild(cardHeader);

    // ── Sparkline container ───────────────────────────────────────────────────
    const sparkWrap = div('dash-sparkline-wrap');
    sparkWrap.style.height = SPARK_H + 'px';
    cardEl.appendChild(sparkWrap);

    // ── Last value + trend ────────────────────────────────────────────────────
    const valRow  = div('dash-val-row');
    const lastVal = el('span', { cls: 'dash-last-val', text: '—' });
    const trendEl = el('span', { cls: 'dash-trend', text: '' });
    const ageEl   = el('span', { cls: 'dash-age',   text: '' });
    valRow.appendChild(lastVal);
    valRow.appendChild(trendEl);
    valRow.appendChild(ageEl);
    cardEl.appendChild(valRow);

    // ── Stats row: Min · Mean · Max ───────────────────────────────────────────
    const statsRow = div('dash-stats-row');
    const minEl    = _statCell('Min',  '—');
    const meanEl   = _statCell('Mean', '—');
    const maxEl    = _statCell('Max',  '—');
    statsRow.appendChild(minEl.wrap);
    statsRow.appendChild(meanEl.wrap);
    statsRow.appendChild(maxEl.wrap);
    cardEl.appendChild(statsRow);

    // ── Card footer: status dot + text (left-aligned, no button) ─────────────
    const footer     = div('dash-card-footer');
    const statusDot  = el('span', { cls: 'dash-status-dot status-unknown' });
    const statusText = el('span', { cls: 'dash-status-text', text: 'Loading…' });
    footer.appendChild(statusDot);
    footer.appendChild(statusText);
    cardEl.appendChild(footer);

    // Entire card navigates on click
    this._cleanups.push(
      listen(cardEl, 'click', () => {
        location.hash = `#channel/${ch.id}/${ch.field}`;
      })
    );

    return {
      ch,
      cardEl,
      footer,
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
      this._groups.map((group) => this._loadGroup(group))
    );
  }

  /** Fetch one channel once and fill all its cards. */
  async _loadGroup(group) {
    if (this._destroyed) return;
    const { signal } = this._abort;

    let byField;
    try {
      byField = await getChannelSamples(group.id, group.apiKey, FETCH_ENTRIES, { signal });
    } catch (err) {
      if (!this._destroyed) group.cards.forEach((card) => this._setCardError(card, err));
      return;
    }

    await Promise.allSettled(group.cards.map(async (card) => {
      let samples = byField[card.ch.field]?.slice(-SPARKLINE_POINTS) ?? [];
      try {
        // Blank in all recent entries: look further back for the last value
        if (samples.length === 0) {
          const last = await getLastEntry(group.id, card.ch.field, group.apiKey, { signal });
          samples = last ? [last] : [];
        }
        if (!this._destroyed) this._updateCard(card, samples);
      } catch (err) {
        if (!this._destroyed) this._setCardError(card, err);
      }
    }));
  }

  // ── Card update ────────────────────────────────────────────────────────────

  _updateCard(card, samples) {
    if (!samples || samples.length === 0) {
      this._setCardStatus(card, 'unknown');
      card.lastVal.textContent = '—';
      return;
    }

    const { ch } = card;
    card.cardEl.title = '';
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
    this._drawSparkline(card.sparkWrap, samples, ch.color);
  }

  _setCardStatus(card, status) {
    card.statusDot.className    = `dash-status-dot status-${status}`;
    card.statusText.textContent = STATUS_LABELS[status] ?? 'UNKNOWN';
    // Drive footer text colour via modifier class
    card.footer.className = `dash-card-footer is-${status}`;
  }

  _setCardError(card, err) {
    this._setCardStatus(card, 'offline');
    card.cardEl.title = err.message;
    card.lastVal.textContent = 'Error';
  }

  // ── Sparkline ──────────────────────────────────────────────────────────────

  _drawSparkline(container, samples, color = SPARK_COLOR) {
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
      .attr('fill',    color)
      .attr('opacity', 0.08);

    // Line
    const lineGen = d3.line()
      .x((d) => xs(d.t))
      .y((d) => ys(d.v))
      .curve(d3.curveCatmullRom.alpha(0.5));

    svg.append('path')
      .attr('d',            lineGen(samples))
      .attr('stroke',       color)
      .attr('stroke-width', 1.5)
      .attr('fill',         'none');

    // Last-value dot
    const last = samples[samples.length - 1];
    svg.append('circle')
      .attr('cx',           xs(last.t))
      .attr('cy',           ys(last.v))
      .attr('r',            3)
      .attr('fill',         color)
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

/** The fields to show, grouped by channel in the order they were added. */
function _groupByChannel() {
  const groups = new Map();
  for (const f of connections.getFields()) {
    if (!groups.has(f.id)) {
      groups.set(f.id, {
        id:     f.id,
        apiKey: f.apiKey,
        name:   f.channelName,
        fields: [],
        cards:  [],
      });
    }
    groups.get(f.id).fields.push(f);
  }
  return [...groups.values()];
}

function _plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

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