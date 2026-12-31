/**
 * savitzkyGolay.js — Savitzky–Golay smoothing filter
 *
 * Fits a polynomial of degree `degree` to a sliding window of `window`
 * points using least-squares, then evaluates it at the centre point.
 * Preserves peak height and shape better than a simple moving average
 * because it fits a curve rather than averaging flat.
 *
 * Constraints:
 *   - window must be odd (enforced internally by rounding up)
 *   - window > degree + 1
 *   - degree 2 or 4 are the most useful in practice
 */

import { register } from './registry.js';

/**
 * Compute the Savitzky–Golay coefficients for a window and polynomial degree.
 * Uses the direct matrix least-squares approach.
 *
 * Returns the centre-row of (AᵀA)⁻¹Aᵀ — the convolution weights
 * that, when dotted with a window of samples, give the smoothed value.
 *
 * @param {number} halfW   Half-window size (full window = 2*halfW + 1)
 * @param {number} degree  Polynomial degree
 * @returns {number[]}     Weights, length = 2*halfW + 1
 */
function sgCoefficients(halfW, degree) {
  const size = 2 * halfW + 1;

  // Build Vandermonde matrix A (size × (degree+1))
  // Row i corresponds to position (i - halfW), column j is position^j
  const A = [];
  for (let i = 0; i < size; i++) {
    const row = [];
    const x   = i - halfW;
    for (let j = 0; j <= degree; j++) {
      row.push(Math.pow(x, j));
    }
    A.push(row);
  }

  // Compute AᵀA  (shape: (d+1) × (d+1))
  const d1  = degree + 1;
  const AtA = Array.from({ length: d1 }, () => new Array(d1).fill(0));
  for (let r = 0; r < d1; r++) {
    for (let c = 0; c < d1; c++) {
      for (let i = 0; i < size; i++) AtA[r][c] += A[i][r] * A[i][c];
    }
  }

  // Invert AᵀA via Gauss–Jordan
  const inv = _invertMatrix(AtA);
  if (!inv) {
    // Fallback: uniform weights (degenerate case)
    return new Array(size).fill(1 / size);
  }

  // Compute (AᵀA)⁻¹ Aᵀ, extract the row corresponding to the centre point
  // Centre point → evaluate polynomial at x=0 → only the j=0 term matters
  // So the weight for sample i is: inv[0][·] · A[i][·] = inv[0][j] * A[i][j]
  const weights = new Array(size).fill(0);
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < d1; j++) {
      weights[i] += inv[0][j] * A[i][j];
    }
  }
  return weights;
}

/**
 * Invert a square matrix in place using Gauss–Jordan elimination.
 * Returns the inverse, or null if the matrix is singular.
 * @param {number[][]} M
 * @returns {number[][]|null}
 */
function _invertMatrix(M) {
  const n   = M.length;
  // Augment M with identity
  const aug = M.map((row, i) => {
    const ext = new Array(n).fill(0);
    ext[i]    = 1;
    return [...row, ...ext];
  });

  for (let col = 0; col < n; col++) {
    // Find pivot
    let pivotRow = -1;
    let pivotVal = 0;
    for (let row = col; row < n; row++) {
      if (Math.abs(aug[row][col]) > Math.abs(pivotVal)) {
        pivotVal = aug[row][col];
        pivotRow = row;
      }
    }
    if (pivotRow === -1 || Math.abs(pivotVal) < 1e-12) return null;

    // Swap
    [aug[col], aug[pivotRow]] = [aug[pivotRow], aug[col]];

    // Scale pivot row
    const scale = aug[col][col];
    for (let j = 0; j < 2 * n; j++) aug[col][j] /= scale;

    // Eliminate column
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = aug[row][col];
      for (let j = 0; j < 2 * n; j++) {
        aug[row][j] -= factor * aug[col][j];
      }
    }
  }

  return aug.map((row) => row.slice(n));
}

// Cache coefficients by key to avoid recomputing on every render
const _coeffCache = new Map();

function getCached(halfW, degree) {
  const key = `${halfW}:${degree}`;
  if (!_coeffCache.has(key)) {
    _coeffCache.set(key, sgCoefficients(halfW, degree));
  }
  return _coeffCache.get(key);
}

/**
 * @param {Array<{t:Date,v:number}>} samples
 * @param {{ window: number, degree: number }} params
 * @returns {Array<{t:Date,v:number}>}
 */
function savitzkyGolay(samples, { window: w, degree }) {
  // Window must be odd and > degree
  let size = Math.max(Math.round(w), degree + 2);
  if (size % 2 === 0) size += 1;
  const halfW   = Math.floor(size / 2);
  // size >= degree + 2 (above), so the chosen degree always fits the window
  const deg     = Math.max(2, Math.round(degree));
  const weights = getCached(halfW, deg);
  const n       = samples.length;

  return samples.map((d, i) => {
    // Near the edges, fall back to fewer points (mirror padding)
    const lo = Math.max(0, i - halfW);
    const hi = Math.min(n - 1, i + halfW);

    if (hi - lo < deg) {
      // Not enough points for the polynomial — return original
      return { t: d.t, v: d.v };
    }

    // If we have a full window, use precomputed weights
    if (lo === i - halfW && hi === i + halfW) {
      let val = 0;
      for (let k = 0; k < weights.length; k++) {
        val += weights[k] * samples[lo + k].v;
      }
      return { t: d.t, v: val };
    }

    // Partial window at edges: recompute on the fly
    const edgeHalf    = Math.min(i, n - 1 - i);
    const edgeDeg     = Math.min(deg, edgeHalf);
    const edgeWeights = getCached(edgeHalf, edgeDeg);
    let   val         = 0;
    for (let k = 0; k < edgeWeights.length; k++) {
      val += edgeWeights[k] * samples[i - edgeHalf + k].v;
    }
    return { t: d.t, v: val };
  });
}

register('sg', {
  label:       'Savitzky–Golay',
  info: [
    'Fits a polynomial to the readings in each Window by least squares and takes its value at the centre. It keeps peak shapes better than a moving average. Degree sets the curve’s flexibility; 2 and 3 give the same result, as do 4 and 5. Near the ends the window shrinks, and the first and last readings stay unchanged. It works best with evenly spaced readings.',
  ],
  color:       '#4df0ff',
  dash:        '',
  params: [
    {
      key:          'window',
      label:        'Window',
      min:          5,
      max:          101,
      step:         2,          // keep it odd
      defaultValue: 11,
      unit:         'pts',
      fmt:          (v) => {
        const s = Math.round(v) % 2 === 0 ? Math.round(v) + 1 : Math.round(v);
        return `${s} pts`;
      },
    },
    {
      key:          'degree',
      label:        'Degree',
      min:          2,
      max:          5,
      step:         1,
      defaultValue: 2,
      fmt:          (v) => `poly ${Math.round(v)}`,
    },
  ],
  fn: savitzkyGolay,
});