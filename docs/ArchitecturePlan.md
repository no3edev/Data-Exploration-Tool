# ThingSpeak Sensor Explorer — Architecture Plan

## Overview

A responsive single-page web application for exploring ThingSpeak sensor channels. It inherits the dark-panel visual identity from the existing Curve Explorer project (same CSS tokens, typography, and interaction patterns) and extends it with two primary views: a **Dashboard** (channel cards) and a **Channel Explorer** (deep-dive analysis).

---

## Visual Design Continuity

All CSS custom properties are preserved from the existing project:

```css
:root {
  --bg0: #0d0f12;  /* page background */
  --bg1: #13161b;  /* panel / topbar / statusbar */
  --bg2: #1a1e26;  /* input fields, hover surfaces */
  --bg3: #222733;  /* active states, selected */
  --border:  #2a3042;
  --border2: #3a4258;
  --text0: #e8ecf4; /* primary */
  --text1: #9aa3b8; /* secondary */
  --text2: #5a6278; /* muted / labels */
  --accent:  #4f8ef7;
  --accent2: #2d6ee0;
}
```

New semantic tokens are layered on top (never replacing) for status colors:

```css
:root {
  --ok:   #3ecf8e;
  --warn: #f5a623;
  --err:  #f76f6f;
  --ann:  #a78bfa; /* annotation color */
}
```

---

## File / Module Structure

```
/
├── index.html                  # Single HTML shell; view containers toggled by router
├── style.css                   # Existing + new tokens, new component classes
│
├── src/
│   ├── router.js               # Hash-based router (#dashboard, #channel/:id)
│   │
│   ├── data/
│   │   ├── thingspeak.js       # API adapter — fetch feeds, channel info, pagination
│   │   ├── cache.js            # In-memory + sessionStorage LRU cache
│   │   └── session.js          # Save/load full session state (JSON)
│   │
│   ├── analysis/
│   │   ├── registry.js         # Plugin registry — register/list/remove analysis modules
│   │   ├── movingAverage.js    # Simple moving average (window N)
│   │   ├── gaussian.js         # Gaussian smoothing (sigma)
│   │   ├── savitzkyGolay.js    # Savitzky-Golay filter (window, poly degree)
│   │   ├── normalize.js        # Min-max normalization to [0,1]
│   │   ├── derivative.js       # Finite-difference first derivative
│   │   └── rangeStats.js       # Min, max, mean, std dev for visible range
│   │
│   ├── chart/
│   │   ├── ChartEngine.js      # Core D3 chart — pan, zoom (X+Y), clip, scales
│   │   ├── Brush.js            # Brush selection overlay + overview timeline
│   │   ├── Tooltip.js          # Synchronized cursor + tooltip panel
│   │   ├── Annotations.js      # Render + interact with annotation markers
│   │   ├── AnalysisLayer.js    # Draw analysis overlays on top of raw data
│   │   └── MinMaxMarkers.js    # Annotate visible min/max with callout lines
│   │
│   ├── ui/
│   │   ├── Dashboard.js        # Channel card grid, sparklines, status badges
│   │   ├── Explorer.js         # Explorer page layout coordinator
│   │   ├── DateRangePicker.js  # Preset + custom date/time range selector
│   │   ├── AnalysisPanel.js    # Sidebar: toggle layers, parameter sliders
│   │   ├── AnnotationEditor.js # Modal: add/edit annotation (timestamp, label, etc.)
│   │   ├── StatsPanel.js       # Status bar stats for visible range
│   │   └── ExportDialog.js     # JSON export builder + download trigger
│   │
│   └── utils/
│       ├── events.js           # Tiny pub/sub event bus
│       ├── dom.js              # createElement helpers, debounce, throttle
│       └── format.js           # Number/date formatters
```

### Why this split works

- **`data/`** has zero DOM knowledge. It returns plain arrays/objects.  
- **`analysis/`** modules are pure functions: `(samples, params) => samples`. Adding a new filter means creating one file and calling `registry.register(...)`.  
- **`chart/`** classes accept data arrays and emit D3 selections — they never call the ThingSpeak API.  
- **`ui/`** components own DOM and wire together data + chart layers. They are the only place that imports from both `data/` and `chart/`.

---

## 1. Data Loading Layer (`src/data/`)

### `thingspeak.js`

```js
// Public ThingSpeak read API
const BASE = 'https://api.thingspeak.com';

export async function getChannelInfo(channelId, apiKey) {
  const url = `${BASE}/channels/${channelId}.json?api_key=${apiKey}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Channel ${channelId}: ${res.status}`);
  return res.json(); // { id, name, description, field1..field8, created_at, ... }
}

export async function getFeed(channelId, { apiKey, start, end, results, field } = {}) {
  const params = new URLSearchParams({ api_key: apiKey || '' });
  if (start)   params.set('start', toISO(start));
  if (end)     params.set('end',   toISO(end));
  if (results) params.set('results', results);   // max 8000 per request
  if (field)   params.set('field', field);

  const url = `${BASE}/channels/${channelId}/feeds.json?${params}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Feed ${channelId}: ${res.status}`);
  const data = await res.json();
  // Normalize to [{t: Date, v: number}, ...]
  return data.feeds.map(f => ({
    t: new Date(f.created_at),
    v: parseFloat(f[`field${field || 1}`]),
  })).filter(d => isFinite(d.v));
}

// Paginated loader for ranges exceeding 8000 points
export async function loadRange(channelId, opts) {
  // Split [start, end] into 8000-point windows, fetch in series, merge
}
```

### `cache.js`

```js
// Key: `${channelId}:${fieldNo}:${isoStart}:${isoEnd}`
// Stores up to MAX_ENTRIES (configurable); evicts LRU on overflow
// Also persists to sessionStorage for tab refresh survival
export class DataCache {
  get(key) { ... }
  set(key, value) { ... }
  invalidate(pattern) { ... }
}
```

### `session.js`

```js
// Serializes the full explorer state for save/restore
export function saveSession(state) {
  // state: { channelId, fieldNo, dateRange, analysisLayers, annotations, zoomTransform }
  const blob = JSON.stringify(state, null, 2);
  localStorage.setItem('ts-explorer-session', blob);
}
export function loadSession() {
  const raw = localStorage.getItem('ts-explorer-session');
  return raw ? JSON.parse(raw) : null;
}
```

---

## 2. Analysis Layer (`src/analysis/`)

Every module exports a single function with this signature:

```ts
type Sample = { t: Date; v: number };
type Transformer = (samples: Sample[], params: Record<string, number>) => Sample[];
```

### Registry

```js
// src/analysis/registry.js
const modules = new Map();

export function register(id, { label, params, fn }) {
  // params: [{ key, label, min, max, step, default }]
  modules.set(id, { label, params, fn });
}

export function list() { return [...modules.entries()]; }
export function run(id, samples, params) {
  return modules.get(id).fn(samples, params);
}
```

### Built-in modules

| ID | Label | Params | Notes |
|----|-------|--------|-------|
| `ma` | Moving average | `window` (1–200) | Centered, drops edge points |
| `gaussian` | Gaussian smooth | `sigma` (0.5–50) | Via discrete kernel |
| `sg` | Savitzky–Golay | `window`, `degree` | Least-squares polynomial |
| `normalize` | Normalize | — | Maps v ∈ [min,max] → [0,1] |
| `derivative` | Derivative | `dt` (step, seconds) | Δv/Δt between samples |
| `rangeStats` | Visible stats | — | Returns stats object, not samples |

### Example: moving average

```js
// src/analysis/movingAverage.js
export default function movingAverage(samples, { window: w }) {
  const half = Math.floor(w / 2);
  return samples.map((d, i) => {
    const lo = Math.max(0, i - half);
    const hi = Math.min(samples.length - 1, i + half);
    const mean = samples.slice(lo, hi + 1).reduce((s, x) => s + x.v, 0) / (hi - lo + 1);
    return { t: d.t, v: mean };
  });
}
```

Adding a new analysis module at any future time:

```js
import myFilter from './myFilter.js';
registry.register('myfilter', {
  label: 'My filter',
  params: [{ key: 'alpha', label: 'Alpha', min: 0.01, max: 1, step: 0.01, default: 0.3 }],
  fn: myFilter,
});
```

No other file needs to change.

---

## 3. Chart Engine (`src/chart/`)

### `ChartEngine.js`

The chart engine is a class with a well-defined API surface. It never fetches data or reads DOM outside its own SVG container.

```js
export class ChartEngine {
  constructor(containerEl, options = {}) {
    // options: { margin, xLabel, yLabel, onBrush, onZoom }
    this._buildSVG(containerEl);
    this._buildScales();
    this._buildZoom();
    this._buildAxes();
  }

  // Primary data series (raw samples)
  setData(samples) { ... }

  // Overlay series (analysis output) — keyed by layer id
  setLayer(id, samples, style = {}) { ... }
  removeLayer(id) { ... }

  // Zoom/pan
  setXDomain([t0, t1]) { ... }  // called by DateRangePicker
  resetZoom() { ... }

  // Annotations
  setAnnotations(annotations) { ... }

  // Min/max markers visibility
  showMinMax(bool) { ... }

  // Resize
  resize() { ... }

  // Destroy
  destroy() { ... }
}
```

#### Zoom architecture

```
D3 zoom behavior (X + Y)
  ↳ rescaleX(xBase) → xs (current visible x scale)
  ↳ rescaleY(yBase) → ys (current visible y scale)
  ↳ on('zoom', render)

Brush (overview timeline)
  ↳ d3.brushX on overview SVG
  ↳ on('brush end', updateMainZoom)
```

X-axis zoom and Y-axis zoom are tracked independently so users can stretch the amplitude axis without losing their time window.

**Reset zoom** restores both axes simultaneously and emits an event so the DateRangePicker can reset its display.

### `Brush.js` — Overview timeline

A separate smaller SVG below the main chart. It:
- Draws the full raw data series at low opacity
- Shows a D3 brush selection rectangle representing the currently visible window
- When the brush moves, calls `chart.setXDomain([t0, t1])`
- When the main chart zooms via scroll, it updates the brush position to stay in sync

### `Tooltip.js` — Synchronized cursor

```js
export class Tooltip {
  // Attaches a transparent overlay rect to intercept mousemove
  // Finds closest sample via bisector
  // Renders:
  //   - Vertical hairline at cursor x
  //   - Dot on each visible layer at the cursor x
  //   - Floating tooltip panel (time, raw value, all active layer values)
  bind(chartEngine) { ... }
}
```

### `AnalysisLayer.js`

Renders each active analysis series as an SVG `<path>` with `clip-path` applied. The layer z-order is controlled by insertion order into the D3 selection:

```
z-order (back to front):
  1. Grid lines
  2. Raw data path + area fill
  3. Analysis overlays (each as its own <path>)
  4. Min/max markers
  5. Annotation markers
  6. Cursor / tooltip overlay
```

Analysis layers never redraw the raw data path — they append/update their own separate `<g>` elements keyed by layer id.

### `MinMaxMarkers.js`

After each render, scans visible samples for global min and max, then draws:
- Colored horizontal dashed lines at those values
- Small label callouts (`MIN: 12.4 °C at 14:32`) near the left edge
- Optional dot markers on the data series at those exact points

---

## 4. UI Layer (`src/ui/`)

### `Dashboard.js` — Channel cards

Layout: CSS Grid, auto-fill columns with `minmax(240px, 1fr)`. Each card:

```
┌─────────────────────────────────────┐
│ ● ONLINE  Channel 1234              │  ← status dot + name
│ Temperature · Field 3               │  ← field label
│                                     │
│  [sparkline D3 micro-chart]         │  ← last 50 points, no axes
│                                     │
│  23.4 °C          ↑ 0.2 since 1h   │  ← last value + trend arrow
│  Min 18.1  Max 31.7  Avg 24.2       │  ← 24h stats
│                              [Open] │
└─────────────────────────────────────┘
```

Cards auto-refresh on a configurable polling interval (default 60 s). A global "refresh all" button in the topbar triggers immediate re-fetch.

**Sparkline**: a minimal D3 line chart — no axes, no labels, just the shape of the data. Uses `d3.line()` with `curveCatmullRom`. Area fill at 8% opacity for visual weight. Identical rendering approach to the existing Curve Explorer.

**Status logic**:
- `ONLINE` (green) — last entry < 5 minutes ago  
- `DELAYED` (amber) — last entry 5–30 minutes ago  
- `OFFLINE` (red) — last entry > 30 minutes ago  
- `UNKNOWN` (gray) — channel info fetch failed

### `Explorer.js` — Channel detail page

Layout:

```
┌──────────── topbar (48px) ─────────────────────────────────┐
│ ← Dashboard  |  Channel 1234 · Temperature  |  [controls]  │
└─────────────────────────────────────────────────────────────┘
┌───── panel (264px) ──────┐┌──── main area ─────────────────┐
│  Date/time range         ││                                 │
│  Field selector          ││  D3 main chart (pan/zoom)       │
│  ─────────────           ││                                 │
│  Analysis layers         ││                                 │
│  [✓] Moving avg  w=20    ││─────── overview timeline ───────│
│  [✓] Gaussian  σ=5       ││ [brush selection]               │
│  [ ] Savitzky–Golay      ││                                 │
│  [ ] Normalize           │└─────────────────────────────────┘
│  [ ] Derivative          │
│  [✓] Min/Max markers     │
│  ─────────────           │
│  Annotations             │
│  [+ Add]  [⬆ Import]    │
│  • marker list           │
│  ─────────────           │
│  Session                 │
│  [Save]  [Load]  [Reset] │
└──────────────────────────┘
┌──────────── statusbar (28px) ──────────────────────────────┐
│ Range: 24h  |  n=1 442 pts  |  Min 18.1  Max 31.7  σ 2.4  │
└─────────────────────────────────────────────────────────────┘
```

### `DateRangePicker.js`

Two modes toggled by a segmented control (matching the existing `#mode-group` style):

**Preset mode** — quick buttons:
- Last 1h / 6h / 24h / 7d / 30d / All

**Custom mode** — two datetime-local inputs (start, end) with a "Load" button.

Both modes emit a `rangechange` event that triggers `thingspeak.loadRange()` and then `chart.setData()`.

On mobile, the DateRangePicker collapses into the slide-over panel (same mechanism as the existing `#panel.open` pattern).

### `AnalysisPanel.js`

Rendered inside the left panel. For each registered analysis module:

```html
<div class="analysis-row">
  <label class="toggle-label">
    <input type="checkbox" data-layer="ma"> Moving average
  </label>
  <!-- Param sliders — same .srow / .sval pattern as existing app -->
  <div class="srow" data-layer="ma">
    <label>Window</label>
    <input type="range" id="ma-window" min="2" max="200" step="1" value="20">
    <span class="sval">20</span>
  </div>
</div>
```

When a checkbox changes:
1. `AnalysisPanel` emits `layertoggle(id, enabled, params)`
2. `Explorer` calls `analysis.registry.run(id, rawSamples, params)` → overlay samples
3. `ChartEngine.setLayer(id, overlaySamples, { color, dash })` redraws only that overlay

Parameter slider `input` events follow the same path but skip step 2's checkbox logic. This keeps the chart engine decoupled from the analysis registry.

### `AnnotationEditor.js`

A modal (absolute-positioned within `#main`, not `position:fixed`) with fields:
- **Timestamp** — datetime-local input, defaults to cursor position if tooltip is active
- **Label** — short text (≤40 chars)
- **Category** — select: `Event / Anomaly / Maintenance / Note`
- **Color** — a row of 8 preset swatches (same `COLORS` array as the existing project)
- **Comment** — textarea (optional, longer description)

Annotations are stored in an array on the session state. `ChartEngine.setAnnotations()` re-renders all markers without rebuilding axes or paths.

**Annotation markers** render as:
- A vertical dashed line at the annotation timestamp
- A small diamond `◆` at the intersection with the data series
- A label tag floating above the diamond, colored per category

### `StatsPanel.js` — Status bar

Reads from the chart's current visible x-domain after every zoom/pan. Stats are computed on-the-fly from the visible slice of raw samples:

| Stat | Display |
|------|---------|
| Visible range | `24h 0m` / `7d 3h` |
| Point count | `n = 1 442` |
| Min | `18.1 °C` |
| Max | `31.7 °C` |
| Mean | `24.2 °C` |
| Std dev | `σ 2.4` |

These update on every `zoom` event (throttled to 100 ms).

### `ExportDialog.js`

Triggered by an "Export JSON" button in the topbar. The export payload:

```json
{
  "export_version": "1.0",
  "generated_at": "2026-06-26T12:00:00Z",
  "channel": {
    "id": 1234,
    "name": "Temperature sensor",
    "field": 1,
    "field_label": "Temperature"
  },
  "query": {
    "start": "2026-06-25T12:00:00Z",
    "end":   "2026-06-26T12:00:00Z",
    "results": 1442
  },
  "raw_samples": [
    { "t": "2026-06-25T12:00:00Z", "v": 22.3 }
  ],
  "analysis_layers": {
    "ma": {
      "label": "Moving average",
      "params": { "window": 20 },
      "samples": [...]
    }
  },
  "annotations": [
    {
      "t": "2026-06-25T14:32:00Z",
      "label": "Sensor reset",
      "category": "Maintenance",
      "color": "#a78bfa",
      "comment": "Replaced battery"
    }
  ],
  "statistics": {
    "visible_range": { "start": "...", "end": "..." },
    "min": 18.1, "max": 31.7, "mean": 24.2, "stddev": 2.4,
    "count": 1442
  },
  "filters": {
    "active_layers": ["ma", "gaussian"],
    "min_max_markers": true
  },
  "metadata": {
    "zoom_transform": { "k": 2.4, "x": -320, "y": 0 },
    "display_mode": "realtime",
    "app_version": "1.0.0"
  }
}
```

---

## 5. Router (`src/router.js`)

Hash-based, no dependencies:

```js
const routes = {
  '#dashboard':    () => ui.Dashboard.mount('#view'),
  '#channel/:id':  ({ id }) => ui.Explorer.mount('#view', { channelId: id }),
};

function resolve(hash) {
  for (const [pattern, handler] of Object.entries(routes)) {
    const match = matchPattern(pattern, hash);
    if (match) return handler(match.params);
  }
  navigate('#dashboard'); // fallback
}

window.addEventListener('hashchange', () => resolve(location.hash));
resolve(location.hash || '#dashboard');
```

---

## 6. `index.html` skeleton

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ThingSpeak Explorer</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>

  <div id="topbar">
    <span class="logo">Thing<span>Speak</span> Explorer</span>
    <div class="spacer"></div>
    <button id="menu-toggle" aria-label="Open panel">☰</button>
    <div id="topbar-right">
      <button class="tbtn" id="refresh-all">↻ Refresh</button>
      <button class="tbtn" id="export-json">Export JSON</button>
      <div id="mode-divider"></div>
      <!-- date range presets (desktop) -->
      <div id="range-group">
        <label><input type="radio" name="range" value="1h"> 1h</label>
        <label><input type="radio" name="range" value="6h"> 6h</label>
        <label><input type="radio" name="range" value="24h" checked> 24h</label>
        <label><input type="radio" name="range" value="7d"> 7d</label>
        <label><input type="radio" name="range" value="30d"> 30d</label>
      </div>
    </div>
  </div>

  <div id="main">
    <div id="panel-backdrop"></div>
    <!-- Left panel: hidden on dashboard, shown on explorer -->
    <div id="panel">
      <button id="panel-close">✕</button>
      <div id="panel-content"><!-- Explorer.js populates this --></div>
    </div>
    <!-- Primary view area -->
    <div id="view"><!-- Router mounts Dashboard or Explorer here --></div>
  </div>

  <div id="statusbar">
    <span class="stat-item">Range: <b id="s-range">—</b></span>
    <span class="stat-item">n = <b id="s-count">—</b></span>
    <span class="stat-item">Min <b id="s-min">—</b></span>
    <span class="stat-item">Max <b id="s-max">—</b></span>
    <span class="stat-item">Mean <b id="s-mean">—</b></span>
    <span class="stat-item">σ <b id="s-std">—</b></span>
  </div>

  <!-- Hidden file input for import -->
  <input type="file" id="import-file" accept=".json" style="display:none">

  <script src="https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js"></script>
  <script type="module" src="src/router.js"></script>
</body>
</html>
```

---

## 7. Event Bus (`src/utils/events.js`)

Coordinates communication between modules without hard dependencies:

```js
const bus = new EventTarget();

export const events = {
  emit: (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail })),
  on:   (name, cb)    => bus.addEventListener(name, e => cb(e.detail)),
  off:  (name, cb)    => bus.removeEventListener(name, cb),
};

// Events used across the application:
// 'rangechange'    { start, end }           — DateRangePicker → Explorer
// 'dataready'      { channelId, samples }   — thingspeak → Explorer
// 'layertoggle'    { id, enabled, params }  — AnalysisPanel → Explorer
// 'layerparams'    { id, params }           — AnalysisPanel slider → Explorer
// 'annotationadd'  { annotation }           — AnnotationEditor → Explorer
// 'zoomchange'     { transform, xDomain }   — ChartEngine → StatsPanel
// 'cursorpos'      { t, values }            — Tooltip → StatsPanel (optional)
// 'sessionload'    { state }                — session.js → Explorer
```

---

## 8. Mobile Adaptations

Inherits the existing `≤ 700px` breakpoint behavior:
- Panel slides in as an overlay (same `#panel.open` / `#panel-backdrop.visible` mechanism)
- Topbar collapses date range pills; range selection moves into panel
- Status bar shows 3 stats max (Range, n=, Min/Max) — others hidden via `display:none`
- Dashboard card grid collapses to single column
- Explorer hides the overview timeline (brush) on screens < 400px to reclaim vertical space
- Touch events on the chart: pinch = zoom, two-finger drag = pan (D3 zoom handles this natively)

---

## 9. Performance Considerations

| Concern | Strategy |
|---------|----------|
| Large datasets (>8000 points) | Paginated fetching; LTTB downsampling to ≤2000 display points |
| Analysis on large arrays | Run in a Web Worker; post `{ id, samples }`, receive overlay |
| Rapid zoom events | Throttle `render()` to animation frame via `requestAnimationFrame` |
| Card grid with 10+ channels | `IntersectionObserver` — only load sparkline data for visible cards |
| Session storage | Compress annotations + raw samples before `localStorage.setItem` |

**LTTB (Largest-Triangle-Three-Buckets)** downsampling keeps the visual shape of the time series while reducing DOM path complexity. Implemented as a pure function in `utils/lttb.js`.

---

## 10. Adding New Channels — Zero Core Changes

```js
// src/config.js (user-editable)
export const CHANNELS = [
  { id: 1234, apiKey: 'XXXX', label: 'Temperature',    unit: '°C', field: 1 },
  { id: 1235, apiKey: 'YYYY', label: 'Humidity',       unit: '%',  field: 1 },
  { id: 1236, apiKey: 'ZZZZ', label: 'CO₂ (ppm)',      unit: 'ppm',field: 2 },
];
```

`Dashboard.js` iterates `CHANNELS` to build cards. `Router.js` uses `channelId` from the URL. No other file references the channel list.

---

## 11. Adding New Analysis Modules — Zero Core Changes

```js
// src/analysis/customFilter.js
import { register } from './registry.js';

function exponentialSmooth(samples, { alpha }) {
  const out = [];
  let s = samples[0].v;
  for (const d of samples) {
    s = alpha * d.v + (1 - alpha) * s;
    out.push({ t: d.t, v: s });
  }
  return out;
}

register('expsmooth', {
  label: 'Exponential smooth',
  params: [{ key: 'alpha', label: 'α', min: 0.01, max: 1, step: 0.01, default: 0.3 }],
  fn: exponentialSmooth,
});
```

Import this file anywhere before `AnalysisPanel.js` renders, and the new module appears automatically in the sidebar with its slider.

---

## 12. Implementation Order

1. **CSS** — extend `style.css` with card, sparkline, annotation, toggle, and modal classes  
2. **`utils/`** — event bus, dom helpers, formatters (no dependencies)  
3. **`data/thingspeak.js`** + **`data/cache.js`** — test with one real channel in isolation  
4. **`chart/ChartEngine.js`** — bare pan/zoom chart with synthetic data  
5. **`chart/Brush.js`** + **`chart/Tooltip.js`** — attach to engine  
6. **`analysis/registry.js`** + built-in modules — unit-testable pure functions  
7. **`chart/AnalysisLayer.js`** + **`chart/MinMaxMarkers.js`**  
8. **`ui/DateRangePicker.js`** + **`ui/AnalysisPanel.js`** — wire to chart engine  
9. **`ui/Explorer.js`** — compose all chart + panel pieces  
10. **`ui/Dashboard.js`** + sparklines  
11. **`ui/AnnotationEditor.js`** + **`data/session.js`** + **`ui/ExportDialog.js`**  
12. **`router.js`** + **`index.html`** — tie everything together  
13. Mobile polish + performance pass (LTTB, throttle, IntersectionObserver)