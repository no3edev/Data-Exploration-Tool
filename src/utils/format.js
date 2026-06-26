/**
 * format.js — Display string helpers
 *
 * All number, date, duration, and unit formatting lives here.
 * No other module should build display strings from raw values directly.
 *
 * Every function is pure (no side effects, no imports from the app).
 */

// ── Date / time ───────────────────────────────────────────────────────────────

/**
 * Full timestamp for tooltips and annotation labels.
 * e.g. "26 Jun 2026, 14:32:07"
 * @param {Date} date
 * @returns {string}
 */
export function formatTimestamp(date) {
  if (!(date instanceof Date) || isNaN(date)) return '—';
  return date.toLocaleString('en-GB', {
    day:    '2-digit',
    month:  'short',
    year:   'numeric',
    hour:   '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).replace(',', '');
}

/**
 * Short time for axis ticks when the range is < 24 h.
 * e.g. "14:32"
 * @param {Date} date
 * @returns {string}
 */
export function formatTime(date) {
  if (!(date instanceof Date) || isNaN(date)) return '—';
  return date.toLocaleTimeString('en-GB', {
    hour:   '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/**
 * Short date for axis ticks when the range spans days.
 * e.g. "26 Jun"
 * @param {Date} date
 * @returns {string}
 */
export function formatDate(date) {
  if (!(date instanceof Date) || isNaN(date)) return '—';
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

/**
 * Date + hour for axis ticks in the 1–7 day range.
 * e.g. "26 Jun 14:00"
 * @param {Date} date
 * @returns {string}
 */
export function formatDateHour(date) {
  if (!(date instanceof Date) || isNaN(date)) return '—';
  return (
    date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) +
    ' ' +
    date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
  );
}

/**
 * Choose the right axis tick formatter based on the visible time span.
 * Returns one of the formatters above.
 * @param {Date} t0
 * @param {Date} t1
 * @returns {function(Date): string}
 */
export function axisTimeFormatter(t0, t1) {
  const spanMs = t1 - t0;
  const h  = 3_600_000;
  const d  = 86_400_000;
  if (spanMs <= 2  * h)  return formatTime;
  if (spanMs <= 7  * d)  return formatDateHour;
  return formatDate;
}

/**
 * ISO 8601 string suitable for <input type="datetime-local">.
 * e.g. "2026-06-26T14:32"
 * @param {Date} date
 * @returns {string}
 */
export function toDatetimeLocal(date) {
  if (!(date instanceof Date) || isNaN(date)) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return (
    date.getFullYear()         + '-' +
    pad(date.getMonth() + 1)   + '-' +
    pad(date.getDate())        + 'T' +
    pad(date.getHours())       + ':' +
    pad(date.getMinutes())
  );
}

/**
 * Parse the string from <input type="datetime-local"> back to a Date.
 * @param {string} str  e.g. "2026-06-26T14:32"
 * @returns {Date|null}
 */
export function fromDatetimeLocal(str) {
  if (!str) return null;
  const d = new Date(str);
  return isNaN(d) ? null : d;
}

// ── Duration ──────────────────────────────────────────────────────────────────

/**
 * Human-readable duration from milliseconds.
 * e.g. 90061000 → "1d 1h 1m"
 *      3723000  → "1h 2m"
 *      45000    → "45s"
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (!isFinite(ms) || ms < 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;

  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * Compact duration for the status bar (no seconds unless < 1 min).
 * e.g. "7d 3h" / "45m" / "32s"
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationShort(ms) {
  if (!isFinite(ms) || ms < 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;

  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

// ── Numbers ───────────────────────────────────────────────────────────────────

/**
 * Sensor value with adaptive decimal places.
 * Keeps 4 significant figures without unnecessary trailing zeros.
 * e.g. 1234.5 → "1235"  /  0.00123 → "0.001230"  /  23.456 → "23.46"
 * @param {number} v
 * @param {number} [sigFigs=4]
 * @returns {string}
 */
export function formatValue(v, sigFigs = 4) {
  if (!isFinite(v)) return '—';
  return parseFloat(v.toPrecision(sigFigs)).toString();
}

/**
 * Fixed decimal places — for statistics where consistent width matters.
 * e.g. formatFixed(23.456, 2) → "23.46"
 * @param {number} v
 * @param {number} [decimals=2]
 * @returns {string}
 */
export function formatFixed(v, decimals = 2) {
  if (!isFinite(v)) return '—';
  return v.toFixed(decimals);
}

/**
 * Large integer with thousands separator.
 * e.g. 14420 → "14,420"
 * @param {number} n
 * @returns {string}
 */
export function formatCount(n) {
  if (!isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-GB');
}

/**
 * Percentage, 0–100.
 * e.g. 0.734 → "73.4 %"
 * @param {number} ratio  0..1
 * @param {number} [decimals=1]
 * @returns {string}
 */
export function formatPercent(ratio, decimals = 1) {
  if (!isFinite(ratio)) return '—';
  return (ratio * 100).toFixed(decimals) + ' %';
}

// ── Units ─────────────────────────────────────────────────────────────────────

/**
 * Attach a unit string to a formatted value.
 * Handles undefined/null/empty units gracefully.
 * e.g. formatWithUnit(23.4, '°C') → "23.4 °C"
 *      formatWithUnit(23.4, '')   → "23.4"
 * @param {number} v
 * @param {string} [unit='']
 * @param {number} [sigFigs=4]
 * @returns {string}
 */
export function formatWithUnit(v, unit = '', sigFigs = 4) {
  const val = formatValue(v, sigFigs);
  return unit ? `${val} ${unit}` : val;
}

// ── Status / age ──────────────────────────────────────────────────────────────

/**
 * Human-readable "time since last update" for dashboard cards.
 * e.g. "just now" / "3 min ago" / "2 h ago" / "4 days ago"
 * @param {Date} date   Last update timestamp
 * @param {Date} [now]  Reference time (defaults to Date.now())
 * @returns {string}
 */
export function formatAge(date, now = new Date()) {
  if (!(date instanceof Date) || isNaN(date)) return 'unknown';
  const ms = now - date;
  if (ms < 0)           return 'just now';
  if (ms < 60_000)      return 'just now';
  if (ms < 3_600_000)   return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < 86_400_000)  return `${Math.floor(ms / 3_600_000)} h ago`;
  return `${Math.floor(ms / 86_400_000)} days ago`;
}

/**
 * Channel online status derived from last-entry age.
 * @param {Date} lastEntry
 * @param {Date} [now]
 * @returns {'online'|'delayed'|'offline'|'unknown'}
 */
export function channelStatus(lastEntry, now = new Date()) {
  if (!(lastEntry instanceof Date) || isNaN(lastEntry)) return 'unknown';
  const ms = now - lastEntry;
  if (ms < 5  * 60_000)  return 'online';
  if (ms < 30 * 60_000)  return 'delayed';
  return 'offline';
}

// ── Trend ─────────────────────────────────────────────────────────────────────

/**
 * Arrow character + magnitude for a simple trend indicator.
 * Compares the last value against a reference (e.g. value 1 h ago).
 * @param {number} current
 * @param {number} reference
 * @param {number} [unit='']
 * @returns {{ arrow: string, label: string, direction: 'up'|'down'|'flat' }}
 */
export function formatTrend(current, reference, unit = '') {
  if (!isFinite(current) || !isFinite(reference)) {
    return { arrow: '—', label: '—', direction: 'flat' };
  }
  const delta = current - reference;
  const absDelta = Math.abs(delta);
  const label = (delta >= 0 ? '+' : '−') + formatValue(absDelta) + (unit ? ' ' + unit : '');

  if (Math.abs(delta) < 1e-9) return { arrow: '→', label: '±0', direction: 'flat' };
  if (delta > 0)               return { arrow: '↑', label, direction: 'up' };
  return                              { arrow: '↓', label, direction: 'down' };
}