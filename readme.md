# ThingSpeak Data Explorer

**Explore, visualise and analyse your IoT sensor data.**

ThingSpeak Data Explorer is a lightweight browser-based tool for exploring and analysing time-series data stored on [ThingSpeak](https://thingspeak.com/).

Connect one or multiple ThingSpeak channels, inspect historical sensor readings, apply signal-processing algorithms, identify peaks and anomalies, annotate important events and export your results.

Designed for environmental monitoring, weather stations, air quality measurements and other IoT projects where understanding how sensor readings change over time is important.

**[OPEN LIVE DEMO](https://no3edev.github.io/Data-Exploration-Tool/)**

---

## Features

- **Multiple channels** — connect and explore data from several ThingSpeak channels in one workspace.
- **Simple channel management** — connect channels, choose fields, and disconnect or reconnect from a single screen.
- **Sensor dashboard** — monitor selected fields with live values, trend indicators, historical summaries and connection status.
- **Historical data exploration** — navigate through hours, days, weeks or any custom date and time range.
- **Signal processing** — apply different smoothing and analysis algorithms with adjustable parameters.
- **Interactive visualisation** — zoom, pan and inspect individual measurements directly on the chart.
- **Peak detection** — identify significant peaks and events in sensor readings.
- **Annotations** — mark important events, anomalies and maintenance activities directly on the timeline.
- **Data export** — export raw measurements, processed data, statistics and annotations as JSON.

## Getting started

### 1. Connect your channels

Open the application and enter your ThingSpeak Channel ID.

For private channels, also enter the channel's **Read API Key**. Public channels do not require an API key.

You can connect multiple channels. All fields of a new channel are selected automatically, so you can go straight to the dashboard.

Tick **Remember on this device** to open directly on your dashboard next time.

![Channels](docs/images/connect.png)

### 2. Adjust your channels (optional)

Everything is managed on the same **Channels** screen:

- **Fields** — choose which fields of a channel appear on the dashboard and specify their measurement units.
- **Disconnect** — remove a channel from the dashboard. It stays in the **Previously connected** list with its settings.
- **Reconnect** — bring a previously connected channel back with one click.
- **Forget** — permanently erase a previously connected channel, including its key, annotations and saved sessions.

Press **Explore** to open the dashboard.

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

![Explorer](docs/images/explorer.png)

Each field opens with its last 30 days of recorded data. You can select a predefined period or specify a custom date and time range.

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

| Range | Description |
|---|---|
| 1h | Last hour |
| 6h | Last 6 hours |
| 24h | Last 24 hours |
| 7d | Last 7 days |
| 30d | Last 30 days |
| All | All available data |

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

Annotations are saved automatically for each channel and field. They are kept when you disconnect a channel and erased when you forget it.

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
- Disconnected channels keep their keys so they can be reconnected. Use **Forget** to erase a key.

When **Remember on this device** is enabled, keys are saved in the browser and may be accessible to other users of the same browser profile. Use it only on a trusted device.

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
