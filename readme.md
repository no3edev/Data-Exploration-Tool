# ThingSpeak Data Explorer

A responsive single-page web application for exploring IoT sensor data from ThingSpeak channels. Built with vanilla JavaScript, D3.js, HTML, and CSS — no build step, no framework, no bundler.

---

## Getting started

[RUN DEMO](https://no3edev.github.io/Data-Exploration-Tool/)

---

## Features

**Channels**

- Add any number of channels, each with its Channel ID and, if private, its Read API key
- All fields start ticked; each channel's **Fields** button turns them on or off and edits units (guessed from field names)
- **Disconnect** keeps a channel under **Previously connected**, with its key and choices, ready to **Reconnect**
- **Forget** erases a channel, including its annotations and saved views
- **Explore** opens the dashboard
- Keys stay in memory unless **Remember on this device** is ticked

**Dashboard**

- One strip per ticked field, grouped under each channel name
- Value, change over the latest quarter of the trace, a trace on a time axis shared by the channel, and a min/mean/max range scale (last 50 readings)
- Channel status (online, delayed or offline) from its newest reading, with a note on any field that differs
- One request per channel, refreshed every 60 seconds or with the topbar button

**Channel Explorer**

- Opens on the last 30 days of recorded data, counted back from the field's last value
- Presets 1h / 6h / 24h / 7d / 30d / All count back from that same value; custom ranges are also available
- Scroll to zoom X; Shift+scroll to zoom Y; drag to pan; double-click to reset
- Overview timeline stays in sync with the main chart
- Hover readout with the raw and analysis values
- Lines break where readings are missing for more than 5× the usual interval
- **Raw data toggle**; raw data is faded while an analysis is shown
- **Reset** returns to the opening view and keeps annotations

**Analysis overlays** (toggleable, with parameter sliders)
- Moving average (centred, configurable window)
- Gaussian smoothing (configurable sigma)
- Savitzky–Golay filter (window + polynomial degree)
- Normalize to [0, 1] (right-hand axis)
- Derivative dv/dt per second / minute / hour (right-hand axis)
- Peak Detector (markers; prominence threshold is a percentage of the data’s range)
- An ⓘ button beside each module explains how it is calculated
- Click an annotation in the list to centre and highlight it
- With raw data off, annotations follow the last analysis line switched on; peak and Min/Max markers are hidden
- Min/Max markers — live horizontal reference lines for the visible range

**Annotations** — fully interactive, directly on the chart
- **Click anywhere on empty chart area** to place a new marker instantly at the nearest sample — no form required
- **Drag any marker** left or right to reposition it; snaps to the nearest sample as you move; zoom in first to fine-tune placement after a rough initial placement
- **Click an existing marker** to open the editor modal, pre-filled with its current values (label, category, colour, comment)
- Delete from inside the editor modal
- Four categories: Event / Anomaly / Maintenance / Note, each with a default colour
- New markers inherit the colour and category last used, so placing several related markers in a row is fast
- Pan (drag) and zoom (scroll) on the chart are unaffected — a true click places a marker, a click that ends a drag does not
- Annotations are saved for each field as soon as they change

**Session & export**
- One saved session per channel and field (range, layers and parameters, annotations, raw data and Min/Max settings) in `localStorage`
- Opening a field restores everything except the date range, which **Load** restores
- JSON export: raw samples, active analysis layer outputs, annotations, visible-range statistics, and metadata

---

## Run locally 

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

## Connecting channels

Open the app and enter a Channel ID (shown on the channel's page on ThingSpeak). Private channels also need the channel's **Read** API key. Do not enter a User API key or a Write key.

With **Remember on this device** ticked, the app opens straight on the dashboard next time. Saved keys, including those of disconnected channels, are readable by anyone using the same browser profile.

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
README.md                    This file
CHANGELOG.md                 Version history, grouped by Added / Changed / Fixed
src/
├── config.js                Polling constants
├── router.js                Hash-based router (#connect / #dashboard / #channel/:id/:field)
│
├── utils/
│   ├── events.js            Pub/sub event bus + EVENTS constant catalogue
│   ├── series.js            Gap detection for drawing
│   ├── format.js            Date, duration, number, unit, and trend formatters
│   └── dom.js               Element helpers, throttleRaf, listen
│
├── data/
│   ├── cache.js             LRU cache (in-memory + sessionStorage, 5 min TTL)
│   ├── thingspeak.js        ThingSpeak REST API adapter with pagination
│   ├── connections.js       Connected and past channels, keys and ticked fields
│   └── session.js           Save/load/export session state
│
├── analysis/
│   ├── registry.js          Plugin registry — register, run, runAll, defaultParams
│   ├── movingAverage.js
│   ├── gaussian.js
│   ├── savitzkyGolay.js
│   ├── normalize.js
│   ├── derivative.js
│   ├── peakDetector.js
│   └── index.js             Imports all modules to trigger self-registration
│
├── chart/
│   ├── ChartEngine.js       D3 SVG — scales, zoom, grid, axes, series, overlay layers
│   ├── Brush.js             Overview timeline with bidirectional sync
│   ├── Tooltip.js           Synchronized cursor, hairline, dots, floating panel
│   ├── Annotations.js       Marker rendering, click-to-place, drag-to-move, click-to-edit
│   └── MinMaxMarkers.js     Visible-range min/max reference lines
│
└── ui/
    ├── ConnectScreen.js     Channels and their fields
    ├── DateRangePicker.js   Preset strip + custom datetime inputs
    ├── AnalysisPanel.js     Layer toggles and parameter sliders
    ├── AnnotationEditor.js  Add/edit modal
    ├── StatsPanel.js        Status bar — visible range statistics
    ├── Dashboard.js         Field cards grouped by channel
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
| Private channel | Read API key, entered on the Channels screen |

`loadRange()` pages backwards through ranges longer than 8,000 entries, up to 30 requests (240,000 entries). A notice appears if older readings had to be left out.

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

## Chart interactions

| Action | Result |
|---|---|
| Scroll | Zoom X axis |
| Shift + scroll | Zoom Y axis |
| Drag (empty area) | Pan |
| Double-click (empty area) | Reset zoom |
| Click (empty area, no drag) | Place a new annotation marker at the nearest sample |
| Click on a marker | Open the annotation editor, pre-filled |
| Drag a marker | Move it along the time axis, snapping to the nearest sample |

Pan/zoom and click-to-place share the same hit area — `ChartEngine`'s zoom rect — rather than two stacked elements competing for events. A click is classified as "place a marker" only if the pointer moved less than 4px between mousedown and mouseup (`ChartEngine.wasLastGestureADrag()`); anything past that threshold is treated as a pan. There is no separate "mode" to switch between, and marker hover/click/drag is unaffected since markers live in their own SVG group with independent hit-testing.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| Ctrl/Cmd + Enter | Save annotation (in editor modal) |
| Escape | Close annotation modal |
