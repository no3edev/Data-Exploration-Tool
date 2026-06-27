# ThingSpeak Sensor Explorer

A responsive single-page web application for exploring IoT sensor data from ThingSpeak channels. Built with vanilla JavaScript, D3.js, HTML, and CSS — no build step, no framework, no bundler.

![Dark panel aesthetic with blue accent, channel cards, and an interactive D3 line chart]

---

## Features

**Dashboard**
- Card grid showing all configured channels at a glance
- D3 micro sparkline per card (last 50 readings)
- Live status badge — `ONLINE` / `DELAYED` / `OFFLINE` based on last entry age
- Last value, trend arrow, and 24 h min/mean/max statistics
- Auto-refresh every 60 seconds; manual refresh via topbar button

**Channel Explorer**
- High-performance D3 line chart with independent X and Y pan/zoom
- Scroll to zoom X axis; Shift+scroll to zoom Y axis; drag to pan; double-click to reset
- Overview timeline (brush) stays in sync with the main chart in both directions
- Synchronized cursor — hairline, per-series dots, and floating tooltip panel
- Preset date ranges: 1h / 6h / 24h / 7d / 30d / All
- Custom date/time range with datetime-local inputs

**Analysis overlays** (toggleable, with parameter sliders)
- Moving average (centred, configurable window)
- Gaussian smoothing (configurable sigma)
- Savitzky–Golay filter (window + polynomial degree)
- Normalize to [0, 1]
- Derivative dv/dt (per second / minute / hour)
- Min/Max markers — live horizontal reference lines for the visible range

**Annotations**
- Add markers at any timestamp with label, category, colour, and comment
- Four categories: Event / Anomaly / Maintenance / Note
- Click any marker on the chart to edit or delete
- Annotations persist in the session

**Session & export**
- Save / load / reset full explorer state (channel, range, layers, annotations, zoom) via `localStorage`
- JSON export: raw samples, active analysis layer outputs, annotations, visible-range statistics, and metadata

---

## Getting started

No install required. Serve the project root with any static file server.

```bash
# Python
python -m http.server 8000

# Node
npx serve .

# VS Code
# Use the Live Server extension
```

Then open `http://localhost:8000` in your browser.

> D3 is loaded from cdnjs. An internet connection is required on first load unless you host D3 locally.

---

## Adding channels

Edit `src/config.js`. No other file needs to change.

```js
export const CHANNELS = [
  { id: 12397,  apiKey: '',       label: 'Temperature', field: 1, unit: '°C' },
  { id: 12397,  apiKey: '',       label: 'Humidity',    field: 2, unit: '%'  },
  { id: 99999,  apiKey: 'XXXX',   label: 'CO₂',         field: 1, unit: 'ppm'},
];
```

| Key | Description |
|---|---|
| `id` | ThingSpeak channel id (visible in the channel URL) |
| `apiKey` | Read-only API key — leave `''` for public channels |
| `label` | Display name shown on cards and in the Explorer |
| `field` | ThingSpeak field number, 1–8 |
| `unit` | Unit suffix shown in labels, tooltips, and export |

---

## Adding analysis modules

Create a file in `src/analysis/`, register it, then add one import to `src/analysis/index.js`. The module appears automatically in the sidebar with its sliders — nothing else changes.

```js
// src/analysis/exponentialSmooth.js
import { register } from './registry.js';

function exponentialSmooth(samples, { alpha }) {
  let s = samples[0].v;
  return samples.map((d) => {
    s = alpha * d.v + (1 - alpha) * s;
    return { t: d.t, v: s };
  });
}

register('expsmooth', {
  label:       'Exponential smooth',
  description: 'Single exponential smoothing. Lower alpha = smoother.',
  color:       '#f472b6',
  dash:        '',
  params: [
    {
      key: 'alpha', label: 'Alpha',
      min: 0.01, max: 1, step: 0.01, defaultValue: 0.3,
      fmt: (v) => v.toFixed(2),
    },
  ],
  fn: exponentialSmooth,
});
```

```js
// src/analysis/index.js — add one line
import './exponentialSmooth.js';
```

Every analysis module is a pure function: `(samples, params) => samples`. It can be unit-tested in Node with no browser.

---

## Project structure

```
index.html                   Application shell
style.css                    All styles (base tokens + component classes)
src/
├── config.js                Channel list and polling constants
├── router.js                Hash-based router (#dashboard / #channel/:id/:field)
│
├── utils/
│   ├── events.js            Pub/sub event bus + EVENTS constant catalogue
│   ├── format.js            Date, duration, number, unit, and trend formatters
│   └── dom.js               Element helpers, debounce, throttleRaf, listen
│
├── data/
│   ├── cache.js             LRU cache (in-memory + sessionStorage, 5 min TTL)
│   ├── thingspeak.js        ThingSpeak REST API adapter with pagination
│   └── session.js           Save/load/export session state
│
├── analysis/
│   ├── registry.js          Plugin registry — register, run, runAll, defaultParams
│   ├── movingAverage.js
│   ├── gaussian.js
│   ├── savitzkyGolay.js
│   ├── normalize.js
│   ├── derivative.js
│   └── index.js             Imports all modules to trigger self-registration
│
├── chart/
│   ├── ChartEngine.js       D3 SVG — scales, zoom, grid, axes, series, overlay layers
│   ├── Brush.js             Overview timeline with bidirectional sync
│   ├── Tooltip.js           Synchronized cursor, hairline, dots, floating panel
│   ├── Annotations.js       Annotation marker rendering and click interaction
│   └── MinMaxMarkers.js     Visible-range min/max reference lines
│
└── ui/
    ├── DateRangePicker.js   Preset strip + custom datetime inputs
    ├── AnalysisPanel.js     Layer toggles and parameter sliders
    ├── AnnotationEditor.js  Add/edit modal
    ├── StatsPanel.js        Status bar — visible range statistics
    ├── Dashboard.js         Channel card grid
    └── Explorer.js          Page coordinator — wires all components together
```

---

## Architecture

The codebase is split into five layers that never reach across each other:

```
utils/      Pure helpers — no DOM, no app logic
data/       Network + storage — no DOM knowledge
analysis/   Pure functions (samples, params) → samples
chart/      D3 rendering — never imports UI or data modules
ui/         The only layer that crosses boundaries
```

Cross-module communication goes through the event bus (`src/utils/events.js`). Neither emitter nor listener imports the other — both import only the bus.

```js
import { events, EVENTS } from '../utils/events.js';

// Emit
events.emit(EVENTS.RANGE_CHANGE, { start, end, preset });

// Listen (returns unsubscribe function)
const unsub = events.on(EVENTS.RANGE_CHANGE, ({ start, end }) => { ... });
```

---

## Browser support

Requires a modern browser with ES module support (`type="module"`). Tested in Chrome 120+, Firefox 121+, Safari 17+.

Not supported: IE11, pre-Chromium Edge.

---

## ThingSpeak API limits

| Limit | Value |
|---|---|
| Max results per request | 8,000 entries |
| Free account rate limit | ~1 request / 15 s per channel |
| Public channel | No API key required |
| Private channel | Read-only API key required in `config.js` |

`loadRange()` paginates automatically for ranges that exceed 8,000 points.

---

## Export format

The JSON export (Explorer → Export JSON) contains:

```json
{
  "export_version": "1.0",
  "generated_at": "2026-06-26T12:00:00Z",
  "channel": { "id": 12397, "name": "Temperature", "field": 1, "field_label": "Temperature" },
  "query": { "start": "...", "end": "...", "preset": "24h", "results": 1442 },
  "raw_samples": [{ "t": "2026-06-25T12:00:00Z", "v": 22.3 }],
  "analysis_layers": {
    "ma": { "label": "Moving average", "params": { "window": 20 }, "samples": [] }
  },
  "annotations": [{ "id": "...", "t": "...", "label": "Sensor reset", "category": "Maintenance", "color": "#a78bfa", "comment": "" }],
  "statistics": { "visible_range": { "start": "...", "end": "..." }, "count": 1442, "min": 18.1, "max": 31.7, "mean": 24.2, "stddev": 2.4 },
  "filters": { "active_layers": ["ma"], "display_mode": "realtime" },
  "metadata": { "zoom_transform": { "k": 1, "x": 0, "y": 0 }, "app_version": "1.0.0" }
}
```

---

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| Double-click chart | Reset zoom |
| Shift + scroll | Zoom Y axis |
| Scroll | Zoom X axis |
| Drag | Pan |
| Ctrl/Cmd + Enter | Save annotation (in modal) |
| Escape | Close annotation modal |