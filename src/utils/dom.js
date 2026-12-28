/**
 * dom.js — DOM creation helpers, debounce, and throttle
 *
 * UI components import from here instead of writing boilerplate.
 * No application logic lives here — purely mechanical helpers.
 */

// ── Element creation ──────────────────────────────────────────────────────────

/**
 * Create an HTML element with optional attributes, classes, and text.
 *
 * @param {string} tag            - HTML tag name
 * @param {object} [opts]
 * @param {string|string[]} [opts.cls]      - Class name(s)
 * @param {object} [opts.attrs]            - Attribute key/value pairs
 * @param {object} [opts.dataset]          - data-* key/value pairs
 * @param {string} [opts.text]             - textContent
 * @param {string} [opts.html]             - innerHTML (use sparingly)
 * @param {object} [opts.style]            - Inline style key/value pairs
 * @param {Element[]} [opts.children]      - Child elements to append
 * @returns {HTMLElement}
 *
 * @example
 * const btn = el('button', { cls: 'tbtn', text: 'Export', attrs: { type: 'button' } });
 */
export function el(tag, opts = {}) {
  const node = document.createElement(tag);

  if (opts.cls) {
    const classes = Array.isArray(opts.cls) ? opts.cls : opts.cls.split(' ');
    classes.forEach((c) => c && node.classList.add(c));
  }

  if (opts.attrs) {
    Object.entries(opts.attrs).forEach(([k, v]) => {
      if (v === null || v === undefined) return;
      node.setAttribute(k, v);
    });
  }

  if (opts.dataset) {
    Object.entries(opts.dataset).forEach(([k, v]) => {
      node.dataset[k] = v;
    });
  }

  if (opts.style) {
    Object.entries(opts.style).forEach(([k, v]) => {
      node.style[k] = v;
    });
  }

  if (opts.text !== undefined) node.textContent = opts.text;
  if (opts.html !== undefined) node.innerHTML   = opts.html;

  if (opts.children) {
    opts.children.forEach((child) => child && node.appendChild(child));
  }

  return node;
}

/**
 * Shorthand — create a <div> with the given class(es).
 * @param {string|string[]} cls
 * @param {object} [opts]   Same options as el(), minus cls
 * @returns {HTMLDivElement}
 */
export function div(cls, opts = {}) {
  return el('div', { ...opts, cls });
}

/**
 * Shorthand — create a <span>.
 * @param {string|string[]} cls
 * @param {object} [opts]
 * @returns {HTMLSpanElement}
 */
export function span(cls, opts = {}) {
  return el('span', { ...opts, cls });
}

/**
 * Shorthand — create a <button>.
 * @param {string} text
 * @param {object} [opts]
 * @returns {HTMLButtonElement}
 */
export function btn(text, opts = {}) {
  return el('button', { ...opts, text, attrs: { type: 'button', ...opts.attrs } });
}

// ── DOM queries ───────────────────────────────────────────────────────────────

// ── DOM manipulation ──────────────────────────────────────────────────────────

/**
 * Show or hide an element using display style.
 * @param {Element} node
 * @param {boolean} visible
 * @param {string}  [displayValue='']   Value to use when showing ('flex', 'block', etc.)
 *                                      Empty string restores the CSS-declared display.
 */
export function setVisible(node, visible, displayValue = '') {
  node.style.display = visible ? displayValue : 'none';
}

// ── Events ────────────────────────────────────────────────────────────────────

/**
 * Add an event listener and return a cleanup function.
 * @param {EventTarget} target
 * @param {string}      type
 * @param {function}    handler
 * @param {object}      [options]
 * @returns {function}  Call to remove the listener
 */
export function listen(target, type, handler, options) {
  target.addEventListener(type, handler, options);
  return () => target.removeEventListener(type, handler, options);
}

// ── Timing ────────────────────────────────────────────────────────────────────

/**
 * Throttle — invokes fn at most once per animation frame.
 * Subsequent calls within the same frame are collapsed into one,
 * using the arguments from the most recent call.
 *
 * Preferred over time-based throttle for rendering callbacks
 * because it stays in sync with the browser's paint cycle.
 *
 * @param {function} fn
 * @returns {function}  Throttled function; call .cancel() to clear pending frame
 */
export function throttleRaf(fn) {
  let rafId  = null;
  let latest = null;

  function throttled(...args) {
    latest = args;
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      fn.apply(this, latest);
    });
  }

  throttled.cancel = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  return throttled;
}

// ── Escape ────────────────────────────────────────────────────────────────────

// ── Measurement ───────────────────────────────────────────────────────────────

