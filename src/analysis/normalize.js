/**
 * normalize.js — Min-max normalization to [0, 1]
 *
 * Maps the entire sample series so the minimum value becomes 0
 * and the maximum becomes 1. Useful for comparing two channels
 * with different units or scales on the same chart.
 *
 * If all values are identical (range = 0), returns all 0.5.
 */

import { register } from './registry.js';

/**
 * @param {Array<{t:Date,v:number}>} samples
 * @param {object} _params   No parameters — included for interface consistency
 * @returns {Array<{t:Date,v:number}>}
 */
function normalize(samples, _params) {
  if (samples.length === 0) return [];

  let min =  Infinity;
  let max = -Infinity;
  for (const d of samples) {
    if (d.v < min) min = d.v;
    if (d.v > max) max = d.v;
  }

  const range = max - min;

  // Degenerate case: all values identical
  if (range === 0) {
    return samples.map((d) => ({ t: d.t, v: 0.5 }));
  }

  return samples.map((d) => ({ t: d.t, v: (d.v - min) / range }));
}

register('normalize', {
  label:       'Normalize',
  description: 'Rescales all values to [0, 1] using min-max normalization. Useful for comparing channels with different units.',
  color:       '#a78bfa',
  dash:        '6 3',
  axis:        'right',   // different scale from the raw data
  params:      [],   // no parameters
  fn:          normalize,
});