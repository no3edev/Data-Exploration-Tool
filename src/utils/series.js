/**
 * series.js — Helpers for time series drawing
 */

const GAP_FACTOR = 5;   // a gap is this many times the usual sample interval

const _limits = new WeakMap();   // samples array → gap limit in ms

/**
 * The longest interval between samples that is still drawn as connected:
 * GAP_FACTOR × the median interval of the series.
 * @param {Array<{t:Date}>} samples  Ascending by time
 * @returns {number} milliseconds (Infinity if it cannot be judged)
 */
export function gapLimit(samples) {
  if (!_limits.has(samples)) {
    const steps = [];
    for (let i = 1; i < samples.length; i++) {
      const step = samples[i].t - samples[i - 1].t;
      if (step > 0) steps.push(step);
    }
    steps.sort((a, b) => a - b);
    _limits.set(samples, steps.length > 1
      ? GAP_FACTOR * steps[Math.floor(steps.length / 2)]
      : Infinity);
  }
  return _limits.get(samples);
}

/** A point with no value: d3 lines and areas stop here. */
export function gapMarker(sample) {
  return { t: sample.t, v: NaN };
}

/**
 * Copy samples[from, to), with a marker wherever readings are missing.
 * @returns {Array<{t:Date,v:number}>}
 */
export function breakAtGaps(samples, from = 0, to = samples.length) {
  const limit  = gapLimit(samples);
  const points = [];
  for (let i = from; i < to; i++) {
    if (i > from && samples[i].t - samples[i - 1].t > limit) {
      points.push(gapMarker(samples[i]));
    }
    points.push(samples[i]);
  }
  return points;
}
