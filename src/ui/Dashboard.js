/**
 * Dashboard.js — Field strips grouped by channel (landing page)
 *
 * Shows the fields ticked on the Channels screen. Each channel is
 * fetched with one request and its strips are listed under its name.
 *
 * Each strip shows:
 *   - Field name, last value and change over the latest quarter of the trace
 *   - D3 trace on a time axis shared by the channel
 *   - Range scale: min, mean, max and last value of the trace's readings
 *
 * The channel heading shows the status of its newest reading; a strip adds a
 * note when its own status differs. Clicking a strip, or pressing Enter on it,
 * opens #channel/:id/:field.
 *
 * Strips auto-refresh on REFRESH_INTERVAL_MS and on the topbar refresh button.
 *
 * Usage:
 *   const dash = new Dashboard(containerEl);
 *   dash.destroy();
 */

import { REFRESH_INTERVAL_MS, SPARKLINE_POINTS } from '../config.js';
import { getChannelSamples,
         getLastEntry }       from '../data/thingspeak.js';
import { connections }        from '../data/connections.js';
import { el, div, listen }    from '../utils/dom.js';
import {
  formatWithUnit, formatAge,
  channelStatus, formatTrend,
  formatFixed,
} from '../utils/format.js';


const SPARK_H       = 72;
const FETCH_ENTRIES = 200;   // per channel; fields may be filled at different times

const STATUS_LABELS = {
  online:  'Online',
  delayed: 'Delayed',
  offline: 'Offline',
  unknown: 'Unknown',
};

export class Dashboard {
  /**
   * @param {HTMLElement} containerEl  Mount point (the #view div)
   */
  constructor(containerEl) {
    this._container  = containerEl;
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

    const scrollWrap = div('dash-scroll-wrap');
    const page = div('screen dash-page');
    scrollWrap.appendChild(page);
    this._container.appendChild(scrollWrap);

    const manage = el('button', { cls: 'tbtn screen-corner', text: 'Manage channels', attrs: { type: 'button' } });
    this._cleanups.push(listen(manage, 'click', () => { location.hash = '#connect'; }));
    page.appendChild(manage);

    this._groups.forEach((group) => {
      group.dot    = el('span', { cls: 'dash-status-dot status-unknown' });
      group.status = el('span', { text: 'Loading…' });
      const section = el('section', {
        cls: 'dash-group',
        children: [
          el('h2', { cls: 'screen-title', text: group.name }),
          el('p', { cls: 'screen-lead dash-group-status', children: [group.dot, group.status] }),
        ],
      });
      group.cards = group.fields.map((ch) => {
        const card = this._buildCard(ch);
        section.appendChild(card.cardEl);
        return card;
      });
      group.from = el('span');
      group.to   = el('span');
      section.appendChild(el('div', { cls: 'dash-axis', children: [group.from, group.to] }));
      page.appendChild(section);
    });
  }

  // ── Strip DOM structure ────────────────────────────────────────────────────

  _buildCard(ch) {
    const num       = el('span', { cls: 'dash-last-val', text: '—' });
    const unit      = el('span', { cls: 'dash-unit' });
    const trendEl   = el('span', { cls: 'dash-trend' });
    const noteEl    = el('span', { cls: 'dash-note' });
    const sparkWrap = div('dash-sparkline-wrap');
    sparkWrap.style.height = SPARK_H + 'px';

    const lastMark = el('span', { cls: 'dash-range-last', style: { background: ch.color } });
    const meanMark = el('span', { cls: 'dash-range-mean' });
    const minVal   = el('span');
    const meanVal  = el('span');
    const maxVal   = el('span');
    const caption  = el('span', { cls: 'dash-range-caption' });
    const rangeEl  = el('div', {
      cls: 'dash-range',
      children: [
        el('div', { cls: 'dash-range-line', children: [meanMark, lastMark] }),
        el('div', { cls: 'dash-range-values', children: [minVal, meanVal, maxVal] }),
        caption,
      ],
    });

    const cardEl = el('div', {
      cls: 'dash-strip',
      attrs: { role: 'link', tabindex: '0' },
      children: [
        el('div', {
          children: [
            el('h3', { cls: 'dash-field-name', children: [
              el('span', { cls: 'connect-dot', style: { background: ch.color } }),
              el('span', { text: ch.label }),
            ] }),
            el('p', { children: [num, unit] }),
            trendEl,
            noteEl,
          ],
        }),
        sparkWrap,
        rangeEl,
      ],
    });

    const open = () => { location.hash = `#channel/${ch.id}/${ch.field}`; };
    this._cleanups.push(listen(cardEl, 'click', open));
    this._cleanups.push(listen(cardEl, 'keydown', (e) => { if (e.key === 'Enter') open(); }));

    return { ch, cardEl, sparkWrap, num, unit, trendEl, noteEl, rangeEl,
      lastMark, meanMark, minVal, meanVal, maxVal, caption, samples: [], error: '' };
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
      if (!this._destroyed) this._drawGroup(group);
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
    if (!this._destroyed) this._drawGroup(group);
  }

  // ── Strip update ───────────────────────────────────────────────────────────

  _updateCard(card, samples) {
    card.samples = samples ?? [];
    card.error   = '';
    const last = card.samples[card.samples.length - 1];
    card.rangeEl.hidden = !last;
    if (!last) {
      card.num.textContent = '—';
      card.unit.textContent = card.trendEl.textContent = '';
      return;
    }

    const unit = card.ch.unit;
    const text = formatWithUnit(last.v, unit);
    card.num.textContent  = unit && text.endsWith(unit) ? text.slice(0, -unit.length).trim() : text;
    card.unit.textContent = unit && text.endsWith(unit) ? unit : '';

    // Change since ~25% of the series ago
    const n      = card.samples.length;
    const refIdx = Math.max(0, Math.floor(n * 0.75));
    const trend  = formatTrend(last.v, card.samples[refIdx].v, unit);
    const steps  = n - 1 - refIdx;
    card.trendEl.textContent = steps > 0
      ? `${trend.arrow} ${trend.label} over ${_plural(steps, 'reading')}` : '';

    const [min, max] = d3.extent(card.samples, (d) => d.v);
    const mean = d3.mean(card.samples, (d) => d.v);
    const dp   = _decimalPlaces(max - min);
    const at   = (v) => `${max > min ? ((v - min) / (max - min)) * 100 : 50}%`;
    card.lastMark.style.left = at(last.v);
    card.meanMark.style.left = at(mean);
    card.minVal.textContent  = formatFixed(min, dp);
    card.meanVal.textContent = `mean ${formatFixed(mean, dp)}`;
    card.maxVal.textContent  = formatFixed(max, dp);
    card.caption.textContent = n === 1 ? 'Last reading' : `Last ${n} readings`;
  }

  _setCardError(card, err) {
    card.samples = [];
    card.error   = err.message;
    card.num.textContent = '—';
    card.unit.textContent = card.trendEl.textContent = '';
    card.rangeEl.hidden = true;
  }

  // ── Channel status, time axis and traces ───────────────────────────────────

  _drawGroup(group) {
    const lastOf = (card) => card.samples[card.samples.length - 1];
    const newest = d3.max(group.cards.map(lastOf).filter(Boolean), (d) => d.t);
    const failed = group.cards.every((card) => card.error);
    const status = failed ? 'offline' : newest ? channelStatus(newest) : 'unknown';

    group.dot.className = `dash-status-dot status-${status}`;
    group.status.textContent = failed ? 'Could not load'
      : newest ? `${STATUS_LABELS[status]}, last reading ${formatAge(newest)}` : 'No readings';

    // A single old reading draws no trace, so it must not stretch the axis
    const domain = d3.extent(group.cards
      .filter((card) => card.samples.length > 1)
      .flatMap((card) => card.samples), (d) => d.t);
    const stamp = (t) => (t ? t.toLocaleString(undefined,
      { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
    group.from.textContent = stamp(domain[0]);
    group.to.textContent   = stamp(domain[1]);

    group.cards.forEach((card) => {
      const last = lastOf(card);
      const own  = last ? channelStatus(last.t) : 'unknown';
      card.noteEl.textContent = card.error ? `Could not load: ${card.error}`
        : !last ? 'No readings'
        : own !== status ? `${STATUS_LABELS[own]}, ${formatAge(last.t)}` : '';
      this._drawSparkline(card.sparkWrap, card.samples, card.ch.color, domain);
    });
  }

  _drawSparkline(container, samples, color, domain) {
    container.innerHTML = '';
    if (samples.length < 2) return;

    const W = 600;   // stretched to the strip; strokes keep their width
    const H = SPARK_H;
    const svg = d3.select(container).append('svg')
      .attr('width', '100%')
      .attr('height', H)
      .attr('viewBox', `0 0 ${W} ${H}`)
      .attr('preserveAspectRatio', 'none');

    const xs = d3.scaleTime().domain(domain).range([3, W - 3]);
    const [lo, hi] = d3.extent(samples, (d) => d.v);
    const pad = Math.abs(hi - lo) * 0.1 || 0.5;
    const ys  = d3.scaleLinear().domain([lo - pad, hi + pad]).range([H, 0]);

    const line = d3.line()
      .x((d) => xs(d.t))
      .y((d) => ys(d.v))
      .curve(d3.curveCatmullRom.alpha(0.5));

    const last = samples[samples.length - 1];
    [[line(samples), 1.5], [`M${xs(last.t)},${ys(last.v)}h0.01`, 6]].forEach(([path, width]) => {
      svg.append('path')
        .attr('d', path)
        .attr('fill', 'none')
        .attr('stroke', color)
        .attr('stroke-width', width)
        .attr('stroke-linecap', 'round')
        .attr('vector-effect', 'non-scaling-stroke');
    });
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

function _decimalPlaces(range) {
  if (range >= 100) return 0;
  if (range >= 1)   return 1;
  if (range >= 0.1) return 2;
  return 3;
}