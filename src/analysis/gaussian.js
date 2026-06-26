/**
 * gaussian.js — Gaussian (normal distribution) smoothing
 *
 * Convolves the sample series with a discrete Gaussian kernel.
 * Sigma controls the width of the bell curve — larger sigma = smoother.
 * The kernel is truncated at ±3σ and renormalised so edge points
 * are not artificially pulled toward zero.
 */

import { register } from './registry.js';

/**
 * Build a normalised discrete Gaussian kernel of half-width `halfW`.
 * @param {number} sigma
 * @returns {{ weights: number[], halfW: number }}
 */
function buildKernel(sigma) {
  const halfW   = Math.max(1, Math.round(sigma * 3));
  const weights = [];
  let   sum     = 0;

  for (let k = -halfW; k <= halfW; k++) {
    const w = Math.exp(-(k * k) / (2 * sigma * sigma));
    weights.push(w);
    sum += w;
  }

  return {
    weights: weights.map((w) => w / sum),
    halfW,
  };
}

/**
 * @param {Array<{t:Date,v:number}>} samples
 * @param {{ sigma: number }} params
 * @returns {Array<{t:Date,v:number}>}
 */
function gaussian(samples, { sigma }) {
  const s              = Math.max(0.5, sigma);
  const { weights, halfW } = buildKernel(s);
  const n              = samples.length;

  return samples.map((d, i) => {
    let value     = 0;
    let weightSum = 0;

    for (let k = -halfW; k <= halfW; k++) {
      const j = i + k;
      if (j < 0 || j >= n) continue;
      const w    = weights[k + halfW];
      value     += w * samples[j].v;
      weightSum += w;
    }

    // Renormalise for edge points where some kernel weights were skipped
    return { t: d.t, v: weightSum > 0 ? value / weightSum : d.v };
  });
}

register('gaussian', {
  label:       'Gaussian smooth',
  description: 'Weighted average using a Gaussian bell curve. Gentler than a moving average — preserves peaks better.',
  color:       '#3ecf8e',
  dash:        '',
  params: [
    {
      key:          'sigma',
      label:        'Sigma',
      min:          0.5,
      max:          50,
      step:         0.5,
      defaultValue: 5,
      unit:         'σ',
      fmt:          (v) => `${v.toFixed(1)} σ`,
    },
  ],
  fn: gaussian,
});