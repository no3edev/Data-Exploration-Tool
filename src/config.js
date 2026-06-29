/**
 * config.js — Channel configuration
 *
 * Add entries here to register new channels in the dashboard.
 * No other file needs to change.
 *
 * Each entry:
 *   id       ThingSpeak channel id
 *   apiKey   Read-only API key (leave empty for public channels)
 *   label    Display name shown on cards and in the Explorer
 *   field    ThingSpeak field number (1–8)
 *   unit     Value unit suffix shown in labels and tooltips
 */

export const CHANNELS = [
  { id: 3402648, apiKey: '', label: 'Temperature', field: 1, unit: '°C' },
  { id: 3402648, apiKey: '', label: 'Humidity',    field: 2, unit: '%RH' },
  { id: 3402648, apiKey: '', label: 'Pressure',    field: 3, unit: 'hpa' },
  { id: 3402648, apiKey: '', label: 'CO₂',         field: 4, unit: 'ppm' },
  { id: 3402648, apiKey: '', label: 'Gas resistance', field: 5, unit: 'Ω' },
  { id: 3402648, apiKey: '', label: 'PM2.5',    field: 6, unit: 'µg/m³' },
  { id: 3402648, apiKey: '', label: 'Heat index',    field: 7, unit: '°C' },
  { id: 3402648, apiKey: '', label: 'VPD',         field: 8, unit: 'kPa' },
];

/** How often (ms) dashboard cards auto-refresh. */
export const REFRESH_INTERVAL_MS = 60_000;

/** Number of sparkline points to fetch per card. */
export const SPARKLINE_POINTS = 50;

/** Number of points for the 24 h stats summary on each card. */
export const STATS_POINTS = 200;