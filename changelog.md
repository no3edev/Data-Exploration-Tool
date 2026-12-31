# Changelog

All notable changes to ThingSpeak Sensor Explorer are documented here.

---

## [Unreleased]

### Changed — One Channels screen
- Connecting channels and choosing fields happen on one screen; the `#fields` route and `ui/FieldsScreen.js` are removed
- New channels start with all fields ticked
- Disconnected channels can be reconnected; **Forget** erases a channel with its annotations and saved views
- **Explore** replaces **Choose fields**, and the screen's **Back to dashboard** button is removed

### Changed — Visual redesign
- Matte graphite design system with local IBM Plex Sans and Newsreader fonts (`fonts/`)
- Field selection is a separate `#fields` step (`ui/FieldsScreen.js`)
- Dashboard shows full-width field strips with a shared time axis per channel and a range scale
- The Explorer draws raw data in the field's colour; new field and analysis line colours
- The status bar and mobile menu button appear only in the Explorer

### Added — Connect screen and multiple channels
- Channels are added with a Channel ID and optional Read API key; fields are ticked individually
- Dashboard groups cards by channel and makes one request per channel
- Optional "Remember on this device"
- New: `data/connections.js`, `ui/ConnectScreen.js`

### Changed
- The built-in channel list in `config.js` is gone; channels are added in the app
- A field opens on the last 30 days of recorded data, and presets count back from its last value
- One saved session per channel and field; annotations save as they change
- Raw data is drawn under analysis lines and faded; Normalize and Derivative use a right-hand axis; peaks are markers
- Long series are reduced to the minimum and maximum per pixel before drawing
- The unit appears in the Y axis title instead of on every tick
- Peak Detector thresholds are a percentage of the data’s range (default prominence 5%)
- Lines break across gaps longer than 5× the median sample interval

### Analysis panel
- Added an explanation for each analysis, opened with an ⓘ button
- Removed Peak Detector’s Min height slider, which duplicated Min prominence
- Derivative “Per” label rounded to one decimal
- Annotation list rows centre and highlight the annotation on the chart
- With raw data off, annotations follow the visible line and raw-value markers are hidden

### Fixed
- Ranges over 8,000 entries silently lost older data
- Empty chart for channels with no recent data; Reset leaving a blank chart and a stale thumbnail
- Hover tooltip never appearing; status bar Mean showing the cursor value
- API keys appearing in error messages
- Savitzky–Golay using a lower degree than selected
- Shift+scroll zooming both axes
- Tapping outside the side panel not closing it on narrow screens
- Refresh button showing on pages other than the dashboard

### Removed
- Unused helpers, events and the empty `analysis/rangeStats.js`

### Added — Peak Detector analysis module
- New analysis module using **topographic prominence** — a robust, scale-independent detection method, not a naive local-maximum test. A small bump on the shoulder of a larger peak is correctly rejected regardless of its absolute height; a genuine spike is detected regardless of the channel's units or magnitude
- Each detected peak reports: start/peak/end **index**, start/peak/end **timestamp**, **peak value**, **baseline**, **height**, **prominence**, **width** (samples), **duration**, and **area** (trapezoidal integral over elapsed seconds, baseline-relative)
- Optional **smoothing** parameter locates peak candidates robustly against sensor noise without ever altering the values used to measure them — every candidate is snapped back to the true raw local maximum before any metric is computed, so all reported numbers reflect the original, unmodified signal
- **Non-maximum suppression** (`minDistance`) correctly separates neighbouring peaks — the most prominent peak in a cluster wins rather than noise splitting one real event into several detections
- Peak boundaries determined via **baseline crossing**: walks outward from the apex until the signal drops to the topographic key-col level, so height/width/duration/area are all derived from one consistent baseline
- Five tunable parameters: `minHeight`, `minProminence`, `minWidth`, `minDistance`, `smoothing` (`enabled` honoured internally for programmatic/session control, intentionally not duplicated as a slider since the panel's own per-module checkbox already provides it)
- `src/analysis/peakDetector.js` — zero dependencies beyond `registry.js`, matching the same zero-dependency purity as `movingAverage.js`, `gaussian.js`, `savitzkyGolay.js`, `normalize.js`, `derivative.js`
- `detectPeaks(samples, params)` exported directly — usable without going through the registry wrapper, e.g. for a future peaks table or tests
- `peaksToAnnotations(peaks, opts)` exported — converts detected peaks into the exact annotation object shape (`{id, t, label, category, color, comment}`) already understood by `Annotations.js`, `AnnotationEditor.js`, session save/load, and JSON export; each comment summarises height, prominence, width, duration, and area in one line. This is the integration point with the existing annotation/label system — rendering peaks on the chart by default (read-only overlay vs. an explicit "add to annotations" action) is an open UX decision, not yet wired into `Explorer.js`
- `ALGORITHMS` map + `detectPeaks()` dispatcher — a future alternative detection strategy (e.g. wavelet-based) can be added as one function plus one map entry, with no changes needed to the registry, the UI panel, or any other analysis module
- `src/analysis/index.js` — one import line registers the module, following the established one-file-plus-one-import pattern

### Added — Interactive annotation markers
- **Click-to-place:** single click anywhere on the chart places a new annotation at the nearest sample timestamp instantly, with no form required
- **Drag to reposition:** grab any marker and drag it left or right along the time axis; position snaps to the nearest sample; zoom in first to fine-tune placement
- **Click to edit:** single click on an existing marker opens the annotation editor modal pre-filled with its current values
- **Placement defaults:** subsequent click-to-place annotations inherit the colour and category of the last saved annotation
- `Annotations.js` — marker `<g>` elements with hover highlight, D3 drag with configurable threshold, `setPlacementDefaults()` (see also the pan/zoom fix below, which superseded the original click-to-place architecture)
- `ChartEngine.js` — `setInteractionLocked(bool)` method disables zoom/pan rect during marker drag to prevent competing interactions
- `events.js` — `ANNOTATION_EDIT_REQUEST` event added to catalogue

### Changed — Raw data visibility toggle
- Analysis panel now shows a **Raw data** toggle at the top, above all filter modules
- Disabling Raw data hides the primary series so only active analysis overlays are visible — useful for comparing smoothed outputs without the original signal
- `AnalysisPanel.js` — `_rawDataVisible` state, `setRawDataVisible()`, `getRawDataVisible()`, raw data row rendered first in panel
- `ChartEngine.js` — `setDataVisible(bool)` method; `_drawArea()` respects the flag and clears the primary line path immediately on hide
- `events.js` — `RAW_DATA_TOGGLE` event added
- `Explorer.js` — wired toggle, persists state in session save/restore/reset
- `style.css` — `.analysis-divider` separates raw data toggle from analysis modules

### Changed — Dashboard redesign
- Status badge (ONLINE / DELAYED / OFFLINE) moved from card header to card footer, left-aligned
- Status text colour now matches the dot: green for ONLINE, amber for DELAYED, red for OFFLINE
- **Open button removed** — the entire card is clickable; no redundant button
- Stat cell values (Min / Mean / Max) made less prominent: `--text1` at `11px` instead of `--text0` at `12px`
- Card hover now shows an accent-coloured border and subtle glow
- `Dashboard.js` — `_buildCard()` restructured; `_setCardStatus()` sets footer modifier class
- `style.css` — `.dash-card-footer`, `.is-online/delayed/offline` modifier classes, `.dash-open-btn` removed

### Changed — Topbar cleanup
- Removed `#range-group` date preset radio strip from the topbar shell — it appeared on the Dashboard where it did nothing; the Explorer has its own range picker in the left panel
- Removed `#mode-divider` separator
- `index.html` — topbar now contains only logo, spacer, and Refresh button
- `style.css` — dead `#range-group` and `#mode-divider` rules removed

### Fixed — Explorer layout (chart invisible, thin strip at bottom)
- Chart area was rendering as a thin strip at the bottom of the screen due to `.explorer-root` participating in `#view`'s column flex layout, giving it near-zero height
- `.explorer-root` now uses `position:absolute; inset:0` to fill `#view` without participating in its flex flow
- `#view` gains `position:relative` to serve as the containing block
- Panel and main area now correctly sit side by side as a flex row

### Fixed — Dashboard grid collapse on return navigation
- Navigating to Explorer and back caused the Dashboard card grid to stack vertically with a scrollbar
- `#view` is `display:flex; flex-direction:column; overflow:hidden` — each view manages its own scrolling
- Dashboard wraps its content in `.dash-scroll-wrap` (`flex:1; overflow-y:auto`)
- `.dash-grid` gains `align-content:start` to prevent row stretching when cards are few

### Fixed — Explorer default data load
- Opening a channel from the Dashboard showed an empty chart until the user manually selected a date range
- `Explorer._tryRestoreSession()` now falls through to `setPreset('24h')` when no saved session exists for the channel

### Fixed — Chart pan/zoom blocked by click-to-place
- Adding click-to-place support for annotations introduced a regression: a separate transparent `rect.ann-bg` sat on top of `ChartEngine`'s own zoom rect and intercepted all mouse events, so dragging to pan and scrolling to zoom stopped working on the main chart entirely (only the overview brush below it still responded)
- Removed `rect.ann-bg`. Click-to-place now attaches a namespaced `click.annplace` listener directly to `ChartEngine`'s existing zoom rect via the new `getZoomRect()` getter, instead of stacking a second hit-testing surface on top of it
- A true click (place marker) is distinguished from the click that naturally fires at the end of a pan gesture using the new `wasLastGestureADrag()` check — tracks pointer movement between `mousedown` and `mouseup`, threshold 4px
- Marker click / double-click / drag interactions are unaffected — they live on sibling `<g>` elements that intercept their own clicks through normal SVG hit-testing, independent of the zoom rect
- `ChartEngine.js` — `getZoomRect()`, `wasLastGestureADrag()`, internal gesture-tracking listeners (`mousedown.gesture`, `mousemove.gesture`, `mouseup.gesture`) namespaced to coexist with D3's own zoom/wheel/dblclick handlers on the same element
- `Annotations.js` — removed background rect entirely; `_attachClickToPlace()` / `_detachClickToPlace()` manage the shared listener, re-attached correctly after every `ChartEngine.resize()` rebuild
- `style.css` — removed dead `.ann-bg` rule; click-to-place cursor now comes from `ChartEngine`'s own `.zoom-rect` style

---

## [1.0.0] — Initial release

### Architecture
- Vanilla JavaScript ES modules, D3.js v7, no build step or bundler
- Five-layer architecture: `utils/` → `data/` → `analysis/` → `chart/` → `ui/`
- Cross-module communication via pub/sub event bus (`events.js`) with frozen `EVENTS` catalogue
- Hash-based router (`#dashboard`, `#channel/:id/:field`)

### Dashboard
- Responsive card grid (`auto-fill`, `minmax(260px, 1fr)`)
- Per-card D3 micro sparkline (last 50 readings), last value, trend arrow, 24 h Min/Mean/Max
- Status badges derived from last-entry age: ONLINE < 5 min, DELAYED < 30 min, OFFLINE otherwise
- Auto-refresh every 60 seconds; manual refresh via topbar button

### Channel Explorer
- D3 line chart with independent X and Y pan/zoom
  - Scroll → zoom X axis
  - Shift+scroll → zoom Y axis
  - Drag → pan
  - Double-click → reset zoom
- Overview brush timeline with bidirectional sync to main chart
- Synchronized cursor: vertical hairline, per-series dots, floating tooltip panel
- Date range presets: 1h / 6h / 24h / 7d / 30d / All
- Custom date/time range via datetime-local inputs

### Analysis overlays
- Plugin registry (`analysis/registry.js`) — `register()`, `run()`, `runAll()`, `defaultParams()`
- Five built-in modules, each with parameter sliders:
  - **Moving average** — centred simple moving average, configurable window
  - **Gaussian smooth** — discrete Gaussian kernel, configurable sigma
  - **Savitzky–Golay** — polynomial least-squares, configurable window and degree; coefficient cache
  - **Normalize** — min-max rescale to [0, 1], no parameters
  - **Derivative** — central finite differences dv/dt, scale per second / minute / hour
- Min/Max markers — live dashed horizontal lines at visible-range min and max, update on every pan/zoom

### Annotations
- Add via side panel form with timestamp, label, category (Event / Anomaly / Maintenance / Note), colour swatch, and comment
- Markers render as vertical dashed line + diamond + label pill on chart
- Annotations persist in session state

### Session & export
- Save / load / reset full explorer state via `localStorage`
  - Captured: channel, field, date range, analysis layers + params, annotations, zoom transform, raw data visibility
  - Auto-restore on channel open when a matching session exists
- JSON export: raw samples, analysis layer outputs, annotations, visible-range statistics, metadata

### Data layer
- ThingSpeak REST API adapter with automatic pagination for ranges exceeding 8 000 points
- LRU cache (`cache.js`): in-memory Map + `sessionStorage` persistence, 5-minute TTL, 40-entry limit
- 15-second request timeout via `AbortController`

### Configuration
- `src/config.js` — add channels with `{ id, apiKey, label, field, unit }`; no other file changes required
- Add analysis modules: one file + one import in `src/analysis/index.js`; appears automatically in sidebar

### Responsive / mobile
- Panel slides in as overlay at ≤ 700 px (same mechanism as topbar hamburger)
- Overview brush hidden on narrow screens
- Dashboard collapses to single-column grid
- Status bar abbreviates to Range, n=, Min, Max