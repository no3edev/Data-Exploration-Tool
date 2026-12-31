# ThingSpeak Data Explorer

**Explore, visualise and analyse your IoT sensor data.**

ThingSpeak Data Explorer is a lightweight browser-based tool for exploring and analysing time-series data stored on [ThingSpeak](https://thingspeak.com/).

Connect one or multiple ThingSpeak channels, inspect historical sensor readings, apply signal-processing algorithms, identify peaks and anomalies, annotate important events and export your results.

Designed for environmental monitoring, weather stations, air quality measurements and other IoT projects where understanding how sensor readings change over time is important.

**[OPEN LIVE DEMO](https://no3edev.github.io/Data-Exploration-Tool/)**

---

## Features

<<<<<<< HEAD
**Channels**

- Add any number of channels, each with its Channel ID and, if private, its Read API key
- All fields start ticked; each channel's **Fields** button turns them on or off and edits units (guessed from field names)
- **Disconnect** keeps a channel under **Previously connected**, with its key and choices, ready to **Reconnect**
- **Forget** erases a channel, including its annotations and saved views
- **Explore** opens the dashboard
- Keys stay in memory unless **Remember on this device** is ticked
=======
- **Multiple channels** — connect and explore data from several ThingSpeak channels in one workspace.
- **Sensor dashboard** — monitor selected fields with live values, trend indicators, historical summaries and connection status.
- **Historical data exploration** — navigate through hours, days, weeks or any custom date and time range.
- **Signal processing** — apply different smoothing and analysis algorithms with adjustable parameters.
- **Interactive visualisation** — zoom, pan and inspect individual measurements directly on the chart.
- **Peak detection** — identify significant peaks and events in sensor readings.
- **Annotations** — mark important events, anomalies and maintenance activities directly on the timeline.
- **Data export** — export raw measurements, processed data, statistics and annotations as JSON.

## Getting started
>>>>>>> e7e493981c26e54e300544eda6ec5a3c820b33cc

### 1. Connect your channels

<<<<<<< HEAD
- One strip per ticked field, grouped under each channel name
- Value, change over the latest quarter of the trace, a trace on a time axis shared by the channel, and a min/mean/max range scale (last 50 readings)
- Channel status (online, delayed or offline) from its newest reading, with a note on any field that differs
- One request per channel, refreshed every 60 seconds or with the topbar button
=======
Open the application and enter your ThingSpeak Channel ID.
>>>>>>> e7e493981c26e54e300544eda6ec5a3c820b33cc

For private channels, also enter the channel's **Read API Key**. Public channels do not require an API key.

You can connect multiple channels and give each one a descriptive name.

<<<<<<< HEAD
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
=======
![Connect channels](docs/images/connect.png)
>>>>>>> e7e493981c26e54e300544eda6ec5a3c820b33cc

### 2. Choose data fields

After connecting a channel, select the fields you want to display on the dashboard.

You can:
- Select individual fields independently.
- Assign custom names to fields.
- Specify measurement units.
- Add more channels at any time.

Only selected fields will appear on the dashboard.

### 3. Explore your dashboard

The dashboard provides an overview of all selected sensor fields, grouped by channel.

Each field card displays:
- Current recorded value.
- A miniature chart showing recent readings.
- Trend direction and change.
- Minimum, mean and maximum values.
- Data availability status: ONLINE, DELAYED or OFFLINE.

The dashboard refreshes automatically every 60 seconds. You can also refresh it manually.

![Dashboard](docs/images/dashboard.png)

Click any field card to open its detailed view in Channel Explorer.

---

## Channel Explorer

Channel Explorer is the main workspace for investigating historical sensor data.

Each field opens with its last 30 days of recorded data. You can select a predefined period or specify a custom date and time range.

![Explorer](docs/images/explorer.png)

### Working with the chart

The interactive chart allows you to:
- Zoom in and out along the time axis.
- Zoom the value axis independently.
- Move across the timeline.
- Inspect individual readings using the synchronized cursor and tooltip.
- Navigate through the entire dataset using the overview timeline.
- Reset the chart to its initial view.

Missing data intervals are preserved as gaps rather than being connected by misleading straight lines.

### Selecting a time range

Available presets:

<<<<<<< HEAD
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
=======
| Range | Description |
|---|---|
| 1h | Last hour |
| 6h | Last 6 hours |
| 24h | Last 24 hours |
| 7d | Last 7 days |
| 30d | Last 30 days |
| All | All available data |
>>>>>>> e7e493981c26e54e300544eda6ec5a3c820b33cc

Custom start and end dates are also supported.

Time ranges are calculated relative to the latest recorded measurement, not necessarily the current time.

---

## Analysis tools

The application includes several built-in algorithms for processing and investigating time-series data.

Analysis results are displayed as additional chart layers, allowing you to compare processed measurements with the original sensor readings.

Each algorithm can be enabled independently, and its parameters can be adjusted using the controls in the analysis panel.

### Moving Average

Calculates a centred moving average over a configurable window.

Useful for reducing short-term fluctuations and identifying underlying trends in noisy sensor measurements.

### Gaussian Smoothing

Applies Gaussian-weighted smoothing to the data.

Useful for producing a smooth representation of changing measurements while controlling the degree of smoothing.

### Savitzky–Golay Filter

Uses local polynomial fitting to smooth the signal.

Unlike simple averaging, this method helps preserve the shape of the signal, including local peaks and changes in its profile.

### Normalize

Rescales measurements to a range between 0 and 1.

Useful for comparing the relative behaviour of different measurements or visualising data with different scales. Normalized values are displayed on a separate vertical axis.

### Derivative

Calculates the rate of change of the measured value over time.

Results can be expressed per second, minute or hour.

Useful for identifying rapid changes, transitions and periods of increasing or decreasing sensor activity.

### Peak Detector

Identifies significant peaks in the measured signal using topographic prominence.

Unlike simple local-maximum detection, it distinguishes meaningful peaks from minor fluctuations and smaller bumps on the sides of larger peaks.

Detection sensitivity can be adjusted using several parameters, including:
- Minimum peak height.
- Minimum prominence.
- Minimum peak width.
- Minimum distance between peaks.
- Optional smoothing for more robust peak detection in noisy signals.

This is particularly useful for identifying short-lived events, pollution spikes, temperature excursions and other significant deviations in sensor readings.

### Min / Max markers

Displays horizontal reference lines corresponding to the minimum and maximum values in the currently visible chart range.

The markers update automatically when you zoom or navigate through the data.

### Working with analysis layers

You can enable multiple analysis tools simultaneously.

The original sensor readings remain visible underneath the analysis layers by default, making it easy to compare processed and unprocessed data.

You can also hide the raw data to focus exclusively on the analysis results.

---

## Annotations

Annotations allow you to mark important events directly on the chart.

They are useful for documenting sensor maintenance, unusual readings, environmental events or other observations that may help explain changes in the data.

Four annotation categories are available:

| Category | Typical use |
|---|---|
| Event | Important events or external conditions |
| Anomaly | Unusual measurements or unexpected behaviour |
| Maintenance | Sensor maintenance, calibration or replacement |
| Note | General observations and comments |

### Working with annotations

- Click an empty area of the chart to create a marker at the nearest measurement.
- Drag an existing marker to reposition it along the timeline.
- Click a marker to edit its label, category, colour and comment.
- Delete annotations from the editing window.

New annotations inherit the category and colour of the last saved annotation, making it easier to mark multiple related events.

Annotations are saved automatically for each channel and field.

---

## Sessions and data export

### Saved sessions

The application remembers your workspace settings separately for each channel and field.

Saved information includes:
- Selected date range and chart position.
- Active analysis tools and their parameters.
- Raw data visibility.
- Annotations.
- Chart zoom settings.

When you reopen a field, its previous analysis configuration and annotations are restored. Use **Load** to restore a previously saved date range.

### JSON export

Use **Export JSON** in Channel Explorer to download your research data.

The export includes:

- Original sensor measurements.
- Results from active analysis algorithms.
- Analysis parameters.
- Annotations and comments.
- Statistics for the visible time range.
- Date range and channel metadata.

The exported file can be used for further analysis, archiving or processing in other applications.

---

## Data access and privacy

ThingSpeak Data Explorer retrieves measurements directly from ThingSpeak using its Read API.

- No separate application account is required.
- Public channels can be accessed without an API key.
- Private channels require their Read API Key.
- API keys remain in browser memory unless **Remember on this device** is enabled.

When this option is enabled, keys are saved in the browser and may be accessible to other users of the same browser profile. Use it only on a trusted device.

The application does not require you to upload your sensor datasets to another service.

---

## Requirements and limitations

- A modern web browser (Chrome, Firefox, Safari or equivalent).
- An internet connection.
- An existing ThingSpeak channel containing recorded measurements.

### ThingSpeak API limits

ThingSpeak limits the number of entries returned by a single request to 8,000.

The application automatically retrieves longer time ranges in multiple requests, supporting up to 30 requests (up to 240,000 entries per range).

Free ThingSpeak accounts generally allow approximately one request every 15 seconds per channel. The application refreshes the dashboard every 60 seconds, with one request per connected channel.

Older measurements may be unavailable if the requested range exceeds the retrieval limit.

---

## Live application

**[Launch ThingSpeak Data Explorer](https://no3edev.github.io/Data-Exploration-Tool/)**

The application runs directly in your browser. No installation is required.

