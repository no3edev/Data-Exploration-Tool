/**
 * movingAverage.js — Centred simple moving average
 *
 * Replaces each sample value with the mean of the surrounding window.
 * Window is centred: half the points come from before, half from after.
 * Edge points use whatever neighbours are available (no padding).
 */

import { register } from './registry.js';

/**
 * @param {Array<{t:Date,v:number}>} samples
 * @param {{ window: number }} params
 * @returns {Array<{t:Date,v:number}>}
 */
function movingAverage(samples, { window: w }) {
  const half = Math.floor(Math.max(1, w) / 2);
  return samples.map((d, i) => {
    const lo   = Math.max(0, i - half);
    const hi   = Math.min(samples.length - 1, i + half);
    let   sum  = 0;
    for (let j = lo; j <= hi; j++) sum += samples[j].v;
    return { t: d.t, v: sum / (hi - lo + 1) };
  });
}

register('ma', {
  label:       'Moving average',
  description: 'Centred simple moving average. Larger windows smooth more aggressively.',
  color:       '#f5a623',
  dash:        '',
  params: [
    {
      key:          'window',
      label:        'Window',
      min:          2,
      max:          200,
      step:         1,
      defaultValue: 20,
      unit:         'pts',
      fmt:          (v) => `${Math.round(v)} pts`,
    },
  ],
  fn: movingAverage,
});