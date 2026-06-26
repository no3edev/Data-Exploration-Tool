/**
 * registry.js — Analysis module plugin registry
 *
 * Central catalogue of every available analysis transform.
 * Modules register themselves; UI and coordinator query the registry.
 *
 * Every registered module must conform to:
 *
 *   fn(samples: Sample[], params: object) → Sample[]
 *
 * Where Sample = { t: Date, v: number }
 *
 * Usage:
 *   // Register (done once per module, at import time)
 *   import { register } from './registry.js';
 *   register('ma', { label: 'Moving average', params: [...], fn: movingAverage });
 *
 *   // Query (done by AnalysisPanel and Explorer)
 *   import { list, run, getModule, defaultParams } from './registry.js';
 *   const modules  = list();
 *   const overlay  = run('ma', rawSamples, { window: 20 });
 *   const mod      = getModule('ma');
 */

// ── Types (JSDoc) ─────────────────────────────────────────────────────────────

/**
 * @typedef {Object} Sample
 * @property {Date}   t
 * @property {number} v
 */

/**
 * @typedef {Object} ParamDef
 * @property {string}  key          - Parameter key used in params object
 * @property {string}  label        - Human-readable label for slider
 * @property {number}  min
 * @property {number}  max
 * @property {number}  step
 * @property {number}  defaultValue - Used when building defaultParams()
 * @property {string}  [unit]       - Optional display unit suffix e.g. 'pts', 'σ'
 * @property {function(number): string} [fmt] - Custom value formatter for slider display
 */

/**
 * @typedef {Object} AnalysisModule
 * @property {string}     id
 * @property {string}     label       - Display name in the sidebar
 * @property {string}     [description] - Tooltip / help text
 * @property {string}     color       - Default overlay line colour
 * @property {string}     [dash]      - SVG stroke-dasharray e.g. '4 2' for dashed
 * @property {ParamDef[]} params      - Parameter slider definitions (may be empty)
 * @property {function}   fn          - (samples, params) => samples
 */

// ── Internal store ────────────────────────────────────────────────────────────

/** @type {Map<string, AnalysisModule>} */
const _modules = new Map();

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Register an analysis module.
 * Throws if the id is already registered — prevents silent overwrites.
 *
 * @param {string} id            - Short unique identifier e.g. 'ma', 'gaussian'
 * @param {Omit<AnalysisModule, 'id'>} definition
 */
export function register(id, definition) {
  if (_modules.has(id)) {
    throw new Error(`[registry] Module "${id}" is already registered. Use replace() to overwrite.`);
  }
  _validate(id, definition);
  _modules.set(id, { ...definition, id });
}

/**
 * Replace an existing module — useful for hot-reloading or overriding
 * a built-in with a custom implementation.
 *
 * @param {string} id
 * @param {Omit<AnalysisModule, 'id'>} definition
 */
export function replace(id, definition) {
  _validate(id, definition);
  _modules.set(id, { ...definition, id });
}

/**
 * Remove a module from the registry.
 * No-op if the id does not exist.
 *
 * @param {string} id
 */
export function unregister(id) {
  _modules.delete(id);
}

/**
 * Retrieve a single module by id.
 * Returns undefined if not found (callers should guard).
 *
 * @param {string} id
 * @returns {AnalysisModule|undefined}
 */
export function getModule(id) {
  return _modules.get(id);
}

/**
 * Check whether a module is registered.
 * @param {string} id
 * @returns {boolean}
 */
export function has(id) {
  return _modules.has(id);
}

/**
 * Return all registered modules in registration order.
 * Returns a shallow copy — the caller cannot mutate the registry.
 *
 * @returns {AnalysisModule[]}
 */
export function list() {
  return [..._modules.values()];
}

/**
 * Return all registered module ids.
 * @returns {string[]}
 */
export function ids() {
  return [..._modules.keys()];
}

/**
 * Run an analysis module against a sample array.
 * Throws if the module id is not registered.
 * Throws if fn throws — callers should catch and show an error state.
 *
 * @param {string}   id
 * @param {Sample[]} samples
 * @param {object}   [params]  Merged with defaultParams(id) so callers
 *                             only need to pass the keys they care about.
 * @returns {Sample[]}
 */
export function run(id, samples, params = {}) {
  const mod = _modules.get(id);
  if (!mod) throw new Error(`[registry] Unknown analysis module: "${id}"`);
  if (!Array.isArray(samples) || samples.length === 0) return [];

  const merged = { ...defaultParams(id), ...params };
  return mod.fn(samples, merged);
}

/**
 * Build a params object with all defaults for a module.
 * Useful when first enabling a layer — gives it sensible starting values.
 *
 * @param {string} id
 * @returns {object}  e.g. { window: 20 }
 */
export function defaultParams(id) {
  const mod = _modules.get(id);
  if (!mod) return {};
  return Object.fromEntries(
    mod.params.map((p) => [p.key, p.defaultValue])
  );
}

/**
 * Run all currently registered modules against a sample array and
 * return a map of results. Modules that throw are skipped with a warning.
 * Useful for batch-updating all active layers after new data loads.
 *
 * @param {string[]} activeIds   Subset of registered ids to run
 * @param {Sample[]} samples
 * @param {object}   paramMap    { [id]: params }
 * @returns {Object<string, Sample[]>}  { [id]: overlaysamples }
 */
export function runAll(activeIds, samples, paramMap = {}) {
  const results = {};
  for (const id of activeIds) {
    try {
      results[id] = run(id, samples, paramMap[id] ?? {});
    } catch (err) {
      console.warn(`[registry] Module "${id}" failed:`, err.message);
      results[id] = [];
    }
  }
  return results;
}

// ── Validation ────────────────────────────────────────────────────────────────

/**
 * Assert that a module definition has the required shape.
 * Called by register() and replace().
 * @param {string} id
 * @param {object} def
 */
function _validate(id, def) {
  if (!id || typeof id !== 'string') {
    throw new Error('[registry] Module id must be a non-empty string.');
  }
  if (!def.label || typeof def.label !== 'string') {
    throw new Error(`[registry] Module "${id}" must have a string label.`);
  }
  if (typeof def.fn !== 'function') {
    throw new Error(`[registry] Module "${id}" must have a fn(samples, params) function.`);
  }
  if (!Array.isArray(def.params)) {
    throw new Error(`[registry] Module "${id}" must have a params array (may be empty []).`);
  }
  def.params.forEach((p, i) => {
    const loc = `[registry] Module "${id}" param[${i}]`;
    if (!p.key)                            throw new Error(`${loc} missing key`);
    if (!p.label)                          throw new Error(`${loc} missing label`);
    if (typeof p.defaultValue === 'undefined') throw new Error(`${loc} missing defaultValue`);
  });
}