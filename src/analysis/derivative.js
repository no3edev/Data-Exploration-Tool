/**
 * derivative.js — First derivative (rate of change)
 *
 * Computes dv/dt at each point using central differences where possible,
 * and forward/backward differences at the edges. The result is in
 * units-per-second — e.g. if the channel is °C, the derivative is °C/s.
 *
 * A `scale` parameter lets the user convert to more readable units:
 *   scale = 60   → units per minute
 *   scale = 3600 → units per hour
 */

import { register } from './registry.js';

/**
 * @param {Array<{t:Date,v:number}>} samples
 * @param {{ scale: number }} params
 * @returns {Array<{t:Date,v:number}>}
 */
function derivative(samples, { scale }) {
  const n   = samples.length;
  const out = [];
  const s   = Math.max(1, scale); // units-per-second multiplier

  for (let i = 0; i < n; i++) {
    let dv, dt;

    if (i === 0) {
      // Forward difference
      if (n < 2) { out.push({ t: samples[i].t, v: 0 }); continue; }
      dv = samples[1].v     - samples[0].v;
      dt = (samples[1].t   - samples[0].t) / 1000;   // ms → s
    } else if (i === n - 1) {
      // Backward difference
      dv = samples[n-1].v   - samples[n-2].v;
      dt = (samples[n-1].t - samples[n-2].t) / 1000;
    } else {
      // Central difference
      dv = samples[i+1].v  - samples[i-1].v;
      dt = (samples[i+1].t - samples[i-1].t) / 1000;
    }

    out.push({ t: samples[i].t, v: dt !== 0 ? (dv / dt) * s : 0 });
  }

  return out;
}

register('derivative', {
  label:       'Derivative',
  info: [
    'Shows how fast the value is changing: the difference between the next and previous readings divided by the time between them. The first and last readings use their single neighbour. Per sets the time unit, such as change per minute. Noise is amplified. Uses the right-hand axis.',
  ],
  color:       '#ff66e5',
  dash:        '3 3',
  axis:        'right',   // different scale from the raw data
  params: [
    {
      key:          'scale',
      label:        'Per',
      min:          1,
      max:          3600,
      step:         1,
      defaultValue: 60,
      fmt: (v) => {
        const r = Math.round(v);
        if (r < 60)   return `${r} s`;
        if (r < 3600) return `${Number((r / 60).toFixed(1))} min`;
        return '1 h';
      },
    },
  ],
  fn: derivative,
});