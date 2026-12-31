/**
 * peakDetector.js — Robust peak detection via topographic prominence
 *
 * Detects significant peaks in a sensor time series and returns rich
 * metadata for each one (boundaries, height, prominence, width, duration,
 * area). Designed for noisy environmental sensor data (PM, CO₂, VOC,
 * temperature) where a naive "local maximum" test would flag every small
 * wiggle as a peak.
 *
 * ── Algorithm summary ───────────────────────────────────────────────────
 *
 * 1. (Optional) Smooth the signal to find peak *locations* robustly against
 *    noise. Smoothing is only used to pick candidate indices — it never
 *    touches the values used for measurement. Every candidate is snapped
 *    back to the nearest true local maximum in the RAW signal before any
 *    metric is computed, so all reported values (height, prominence,
 *    baseline, area) reflect the original, unmodified data.
 *
 * 2. For each candidate, compute topographic prominence: walk left and
 *    right from the peak until a taller point is found (or the array
 *    boundary is reached), tracking the minimum value seen along each
 *    "wing". Prominence = peak value − the higher of the two wing minimums
 *    (the "key col"). This is the standard, scale-independent definition
 *    of prominence used by tools like scipy.signal.find_peaks — it is what
 *    makes this "not just local maxima": a tiny bump sitting on the
 *    shoulder of a much larger peak gets low prominence and is correctly
 *    rejected, regardless of its absolute height.
 *
 * 3. Filter candidates by minProminence, then apply non-maximum suppression
 *    ordered by prominence (minDistance) so two nearby peaks don't both
 *    survive when only one real event occurred — this is what "correctly
 *    separates neighbouring peaks".
 *
 * 4. For each surviving peak, walk outward from the apex until the signal
 *    crosses the baseline (the key-col value from step 2) to find the
 *    start/end indices — the "baseline crossing" method. Height, width,
 *    duration, and area are all derived consistently from that same
 *    baseline.
 *
 * 5. Filter by minHeight and minWidth, sort chronologically, return.
 *
 * ── Extensibility ───────────────────────────────────────────────────────
 *
 * The concrete algorithm (detectPeaksTopographic) is registered in the
 * ALGORITHMS map under 'topographic'. A future alternative (e.g. a
 * wavelet-based or CWT detector) can be added by writing a function with
 * the same (samples, params) → Peak[] signature and adding it to
 * ALGORITHMS — detectPeaks(), the registry integration, and the UI panel
 * all stay unchanged.
 *
 * ── Data contract ───────────────────────────────────────────────────────
 *
 * fn(samples, params) returns a Sample[]-compatible array (one sparse
 * marker per peak apex) so it behaves like every other analysis module if
 * toggled on as a chart layer. The full structured peak list is attached
 * as a non-standard `.peaks` property on that same array — existing
 * consumers that only know about Sample[] are unaffected; consumers that
 * know about PeakDetector can read `.peaks` for full detail.
 *
 * The original samples array is never mutated — only read.
 */

import { register } from './registry.js';

// ── Types (JSDoc) ─────────────────────────────────────────────────────────────

/**
 * @typedef {Object} Peak
 * @property {number} startIndex   Index into the raw samples array
 * @property {number} peakIndex
 * @property {number} endIndex
 * @property {Date}   startTime
 * @property {Date}   peakTime
 * @property {Date}   endTime
 * @property {number} peakValue    Raw signal value at the apex
 * @property {number} baseline     Key-col value used as the peak's zero level
 * @property {number} height       peakValue − baseline
 * @property {number} prominence   Topographic prominence (see algorithm summary)
 * @property {number} width        endIndex − startIndex, in samples
 * @property {number} duration     endTime − startTime, in milliseconds
 * @property {number} area         Trapezoidal integral of (v − baseline) over
 *                                  elapsed seconds, clamped ≥ 0 per segment
 *                                  (units: value × seconds)
 */

// ── Local (dependency-free) helpers ───────────────────────────────────────────
// Kept private and self-contained — this module imports nothing but
// register(), matching the zero-dependency style of every other analysis
// module, so it can be deleted or replaced without touching the rest of
// the app.

/**
 * Plateau-aware local maxima finder.
 * A flat-topped bump (several equal consecutive values) is reported once,
 * at its centre index, rather than once per equal sample.
 * @param {number[]} work
 * @returns {number[]} candidate indices
 */
function findLocalMaxima(work) {
  const n = work.length;
  const idxs = [];
  let i = 1;
  while (i < n - 1) {
    if (work[i - 1] < work[i]) {
      let j = i;
      while (j < n - 1 && work[j + 1] === work[i]) j++;
      if (j < n - 1 && work[j + 1] < work[i]) {
        idxs.push(Math.floor((i + j) / 2));
      }
      i = j + 1;
    } else {
      i++;
    }
  }
  return idxs;
}

/**
 * Centred moving-average smoothing — used only to locate candidate peaks
 * robustly against noise. Never used to compute reported peak metrics.
 * @param {number[]} values
 * @param {number}   window
 * @returns {number[]}
 */
function smoothValues(values, window) {
  if (!window || window < 2) return values.slice();
  const half = Math.floor(window / 2);
  const n = values.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n - 1, i + half);
    let sum = 0;
    for (let j = lo; j <= hi; j++) sum += values[j];
    out[i] = sum / (hi - lo + 1);
  }
  return out;
}

/**
 * Snap a smoothed-signal candidate index to the nearest true local maximum
 * in the raw signal, within ± radius. Corrects for the small positional
 * shift smoothing can introduce, so all downstream metrics are measured
 * on real, unmodified data.
 * @param {number[]} rawValues
 * @param {number}   idx
 * @param {number}   radius
 * @returns {number}
 */
function snapToRawPeak(rawValues, idx, radius) {
  const n = rawValues.length;
  const lo = Math.max(0, idx - radius);
  const hi = Math.min(n - 1, idx + radius);
  let best = idx;
  for (let i = lo; i <= hi; i++) {
    if (rawValues[i] > rawValues[best]) best = i;
  }
  return best;
}

/**
 * Compute topographic prominence for one candidate peak.
 * Walks left and right from peakIdx until a taller point is found (or the
 * array boundary is reached), tracking the minimum seen on each wing.
 * @param {number[]} values
 * @param {number}   peakIdx
 * @returns {{ prominence: number, baseline: number, leftBound: number, rightBound: number }}
 */
function computeProminence(values, peakIdx) {
  const n = values.length;
  const peakVal = values[peakIdx];

  let leftMin   = peakVal;
  let leftBound = 0;
  for (let i = peakIdx - 1; i >= 0; i--) {
    if (values[i] > peakVal) { leftBound = i; break; }
    if (values[i] < leftMin) leftMin = values[i];
    leftBound = i;
  }

  let rightMin   = peakVal;
  let rightBound = n - 1;
  for (let i = peakIdx + 1; i < n; i++) {
    if (values[i] > peakVal) { rightBound = i; break; }
    if (values[i] < rightMin) rightMin = values[i];
    rightBound = i;
  }

  const baseline = Math.max(leftMin, rightMin);
  return { prominence: peakVal - baseline, baseline, leftBound, rightBound };
}

/**
 * Walk outward from the peak until the signal crosses (drops to or below)
 * the baseline — the "baseline crossing" method for locating peak start/end.
 * Falls back to the wing bound found during prominence calculation if the
 * signal never actually crosses (e.g. a baseline pinned to the array edge).
 * @param {number[]} values
 * @param {number}   peakIdx
 * @param {number}   baseline
 * @param {number}   leftBound
 * @param {number}   rightBound
 * @returns {{ startIdx: number, endIdx: number }}
 */
function findBaselineCrossing(values, peakIdx, baseline, leftBound, rightBound) {
  let startIdx = leftBound;
  for (let i = peakIdx; i >= leftBound; i--) {
    startIdx = i;
    if (values[i] <= baseline) break;
  }
  let endIdx = rightBound;
  for (let i = peakIdx; i <= rightBound; i++) {
    endIdx = i;
    if (values[i] <= baseline) break;
  }
  return { startIdx, endIdx };
}

/**
 * Non-maximum suppression by minimum sample distance, applied in order of
 * decreasing prominence so the most significant peak in a cluster wins.
 * This is what separates two real, distinct neighbouring peaks from a
 * single peak that noise briefly split into two candidates.
 * @param {Array<{peakIndex:number, prominence:number}>} candidates
 * @param {number} minDistance
 * @returns {Array}
 */
function suppressByDistance(candidates, minDistance) {
  const sorted   = [...candidates].sort((a, b) => b.prominence - a.prominence);
  const accepted = [];
  for (const c of sorted) {
    const tooClose = accepted.some(
      (a) => Math.abs(a.peakIndex - c.peakIndex) < minDistance
    );
    if (!tooClose) accepted.push(c);
  }
  return accepted.sort((a, b) => a.peakIndex - b.peakIndex);
}

/**
 * Trapezoidal integral of (v − baseline) over elapsed seconds, clamped to
 * ≥ 0 per segment so a peak's area is never reduced by dips below baseline
 * within its own span (e.g. small noise between start and apex).
 * @param {Array<{t:Date,v:number}>} samples
 * @param {number} startIdx
 * @param {number} endIdx
 * @param {number} baseline
 * @returns {number} value × seconds
 */
function computeArea(samples, startIdx, endIdx, baseline) {
  let area = 0;
  for (let i = startIdx; i < endIdx; i++) {
    const v0    = Math.max(0, samples[i].v     - baseline);
    const v1    = Math.max(0, samples[i + 1].v - baseline);
    const dtSec = (samples[i + 1].t - samples[i].t) / 1000;
    area += ((v0 + v1) / 2) * dtSec;
  }
  return area;
}

// ── Concrete algorithm ─────────────────────────────────────────────────────────

/**
 * Topographic-prominence peak detector. See file header for full algorithm
 * description. Reads only `samples` — never mutates it.
 *
 * @param {Array<{t:Date,v:number}>} samples
 * @param {object} params
 * @param {number} [params.minHeight=0]
 * @param {number} [params.minProminence=1]
 * @param {number} [params.minWidth=2]       In samples
 * @param {number} [params.minDistance=3]    In samples
 * @param {number} [params.smoothing=0]      Candidate-detection smoothing window (0 = off)
 * @returns {Peak[]}
 */
function detectPeaksTopographic(samples, params) {
  const n = samples.length;
  if (n < 3) return [];

  const raw = samples.map((d) => d.v);

  const smoothWindow = Math.max(0, Math.round(params.smoothing ?? 0));
  const work          = smoothWindow >= 2 ? smoothValues(raw, smoothWindow) : raw;
  const snapRadius    = smoothWindow >= 2 ? Math.max(1, Math.ceil(smoothWindow / 2)) : 0;

  // 1. Candidate locations — found on (possibly smoothed) work, snapped to raw
  const rawIdxs = findLocalMaxima(work).map((idx) =>
    snapRadius > 0 ? snapToRawPeak(raw, idx, snapRadius) : idx
  );

  // Snapping can collapse distinct smoothed candidates onto the same raw index
  const seen = new Set();
  const uniqueIdxs = rawIdxs.filter((idx) => {
    if (seen.has(idx)) return false;
    seen.add(idx);
    return true;
  });

  // 2. Prominence + baseline, measured entirely on the RAW signal
  let candidates = uniqueIdxs.map((peakIndex) => {
    const { prominence, baseline, leftBound, rightBound } = computeProminence(raw, peakIndex);
    return { peakIndex, prominence, baseline, leftBound, rightBound, peakValue: raw[peakIndex] };
  });

  // 3. Reject low-prominence candidates before the more expensive distance pass
  const minProminence = params.minProminence ?? 0;
  candidates = candidates.filter((c) => c.prominence >= minProminence);

  // 4. Separate neighbouring peaks
  const minDistance = Math.max(0, Math.round(params.minDistance ?? 0));
  candidates = minDistance > 0
    ? suppressByDistance(candidates, minDistance)
    : candidates.sort((a, b) => a.peakIndex - b.peakIndex);

  // 5. Boundaries, height, width, duration, area — then final filters
  const minHeight = params.minHeight ?? 0;
  const minWidth  = Math.max(0, Math.round(params.minWidth ?? 0));

  const peaks = [];
  for (const c of candidates) {
    const { startIdx, endIdx } = findBaselineCrossing(
      raw, c.peakIndex, c.baseline, c.leftBound, c.rightBound
    );

    const height = c.peakValue - c.baseline;
    const width  = endIdx - startIdx;

    if (height < minHeight) continue;
    if (width  < minWidth)  continue;

    peaks.push({
      startIndex: startIdx,
      peakIndex:  c.peakIndex,
      endIndex:   endIdx,
      startTime:  samples[startIdx].t,
      peakTime:   samples[c.peakIndex].t,
      endTime:    samples[endIdx].t,
      peakValue:  c.peakValue,
      baseline:   c.baseline,
      height,
      prominence: c.prominence,
      width,
      duration:   samples[endIdx].t - samples[startIdx].t,
      area:       computeArea(samples, startIdx, endIdx, c.baseline),
    });
  }

  return peaks.sort((a, b) => a.peakIndex - b.peakIndex);
}

// ── Algorithm registry (for future alternative detectors) ─────────────────────

const ALGORITHMS = {
  topographic: detectPeaksTopographic,
  // Add future strategies here, e.g.:
  //   wavelet: detectPeaksWavelet,
  // Each must match (samples, params) → Peak[].
};

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Detect peaks in a sample series. This is the module's primary export —
 * usable directly (bypassing the registry `fn` wrapper) by anything that
 * wants the full structured Peak[] without the Sample[]-compatibility
 * shim, e.g. a future peaks table, tests, or programmatic tooling.
 *
 * @param {Array<{t:Date,v:number}>} samples
 * @param {object} [params]
 * @param {boolean} [params.enabled=true]  Explicit opt-out; undefined counts as enabled
 * @param {string}  [params.algorithm='topographic']
 * @returns {Peak[]}
 */
export function detectPeaks(samples, params = {}) {
  if (params.enabled === false) return [];
  if (!Array.isArray(samples) || samples.length < 3) return [];

  const algo = ALGORITHMS[params.algorithm] || ALGORITHMS.topographic;
  return algo(samples, params);
}

/**
 * Convert detected peaks into the annotation object shape already used by
 * Annotations.js / AnnotationEditor.js / session.js / export — the
 * integration point that lets detected peaks be visualized on the chart
 * using the existing marker/label renderer without any changes to it.
 *
 * Returned objects are NOT automatically added to the user's editable
 * annotation list — the caller decides whether to render them as a
 * separate read-only overlay or offer them to the user for review.
 *
 * @param {Peak[]} peaks
 * @param {object} [opts]
 * @param {string}   [opts.unit='']        Value unit suffix for the label
 * @param {string}   [opts.category='Anomaly']
 * @param {string}   [opts.color='#ff9142']
 * @returns {Array<{id, t, label, category, color, comment}>}
 */
export function peaksToAnnotations(peaks, opts = {}) {
  const {
    unit     = '',
    category = 'Anomaly',
    color    = '#ff9142',
  } = opts;

  return peaks.map((p) => ({
    id:       `peak-${p.peakIndex}-${p.peakTime.getTime()}`,
    t:        p.peakTime,
    label:    `Peak ${_fmt(p.peakValue)}${unit ? ' ' + unit : ''}`,
    category,
    color,
    comment:  `height ${_fmt(p.height)}${unit ? ' ' + unit : ''} · `
            + `prominence ${_fmt(p.prominence)} · `
            + `width ${p.width} pts · `
            + `duration ${_fmtDuration(p.duration)} · `
            + `area ${_fmt(p.area)}`,
  }));
}

// ── registry.run() wrapper ────────────────────────────────────────────────────

/**
 * Adapts detectPeaks() to the registry's `(samples, params) → Sample[]`
 * contract. Returns a sparse marker series (one point per peak apex) so
 * the module behaves like any other overlay if toggled on as a chart
 * layer, with the full structured peak list attached as `.peaks`.
 *
 * @param {Array<{t:Date,v:number}>} samples
 * @param {object} params
 * @returns {Array<{t:Date,v:number}> & { peaks: Peak[] }}
 */
/**
 * The slider gives prominence as a percentage of the data's
 * range, so one setting suits fields of any magnitude. detectPeaks() itself
 * takes absolute values.
 */
function peakDetectorFn(samples, params) {
  let lo = Infinity, hi = -Infinity;
  for (const d of samples) {
    if (d.v < lo) lo = d.v;
    if (d.v > hi) hi = d.v;
  }
  const percent = (p) => (hi - lo) * (p ?? 0) / 100;
  const peaks = detectPeaks(samples, {
    ...params,
    minProminence: percent(params.minProminencePct),
  });
  const markers = peaks.map((p) => ({ t: p.peakTime, v: p.peakValue }));
  markers.peaks = peaks;
  return markers;
}

// ── Local formatting (kept dependency-free — see file header) ─────────────────

function _fmt(v) {
  if (!isFinite(v)) return '—';
  const abs = Math.abs(v);
  const dp  = abs >= 100 ? 0 : abs >= 1 ? 1 : abs >= 0.01 ? 3 : 4;
  return v.toFixed(dp);
}

function _fmtDuration(ms) {
  if (!isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60)   return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60)   return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

// ── Registration ───────────────────────────────────────────────────────────────

register('peaks', {
  label:       'Peak Detector',
  info: [
    'Finds local high points and keeps those that stand out enough. A peak’s prominence is its height above the higher of the two lowest points separating it from taller ground (or the data’s end) on each side.',
    [
      'Min prominence: threshold as a percentage of the data’s range.',
      'Min width: readings between where the peak starts and ends, at its base level.',
      'Min distance: of peaks closer than this many readings, the most prominent is kept.',
      'Smoothing: averages the data to locate peaks. Markers and measurements still use the raw values.',
    ],
  ],
  color: '#ff9142',
  dash:  '1 3',
  markers: true,   // mark each peak rather than joining them with a line
  params: [
    {
      key: 'minProminencePct', label: 'Min prominence (% of range)',
      min: 0, max: 100, step: 0.5, defaultValue: 5,
      fmt: (v) => v.toFixed(1),
    },
    {
      key: 'minWidth', label: 'Min width',
      min: 0, max: 50, step: 1, defaultValue: 2,
      unit: 'pts', fmt: (v) => `${Math.round(v)} pts`,
    },
    {
      key: 'minDistance', label: 'Min distance',
      min: 0, max: 200, step: 1, defaultValue: 3,
      unit: 'pts', fmt: (v) => `${Math.round(v)} pts`,
    },
    {
      key: 'smoothing', label: 'Smoothing',
      min: 0, max: 25, step: 1, defaultValue: 0,
      fmt: (v) => (v === 0 ? 'off' : `${Math.round(v)} pts`),
    },
  ],
  fn: peakDetectorFn,
});