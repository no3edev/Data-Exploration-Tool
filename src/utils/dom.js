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

/**
 * querySelector with a clear error when the element is missing.
 * @param {string} selector
 * @param {Element|Document} [root=document]
 * @returns {Element}
 */
export function qs(selector, root = document) {
  const node = root.querySelector(selector);
  if (!node) throw new Error(`qs: no element matches "${selector}"`);
  return node;
}

/**
 * querySelectorAll returning a plain Array.
 * @param {string} selector
 * @param {Element|Document} [root=document]
 * @returns {Element[]}
 */
export function qsa(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

// ── DOM manipulation ──────────────────────────────────────────────────────────

/**
 * Remove all children from a node.
 * @param {Element} node
 */
export function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * Replace all children of a node with new ones.
 * @param {Element} node
 * @param {Element|Element[]} children
 */
export function setChildren(node, children) {
  clearChildren(node);
  const list = Array.isArray(children) ? children : [children];
  list.forEach((child) => child && node.appendChild(child));
}

/**
 * Append multiple children to a node in one call.
 * @param {Element} node
 * @param {Element[]} children
 */
export function appendChildren(node, children) {
  children.forEach((child) => child && node.appendChild(child));
}

/**
 * Toggle a class based on a boolean condition.
 * @param {Element} node
 * @param {string}  cls
 * @param {boolean} condition
 */
export function toggleClass(node, cls, condition) {
  node.classList.toggle(cls, Boolean(condition));
}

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
 * Debounce — delays invoking fn until after `wait` ms have elapsed
 * since the last invocation. Useful for resize and input handlers.
 *
 * @param {function} fn
 * @param {number}   wait   Milliseconds
 * @returns {function}      Debounced function; call .cancel() to clear pending
 */
export function debounce(fn, wait) {
  let timer = null;

  function debounced(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, wait);
  }

  debounced.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };

  return debounced;
}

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

/**
 * Time-based throttle — invokes fn at most once per `wait` ms.
 * Useful for events where RAF cadence is too fast (e.g. storage writes).
 *
 * @param {function} fn
 * @param {number}   wait  Milliseconds
 * @returns {function}
 */
export function throttle(fn, wait) {
  let last  = 0;
  let timer = null;

  return function throttled(...args) {
    const now = Date.now();
    const remaining = wait - (now - last);

    if (remaining <= 0) {
      clearTimeout(timer);
      timer = null;
      last  = now;
      fn.apply(this, args);
    } else if (!timer) {
      timer = setTimeout(() => {
        last  = Date.now();
        timer = null;
        fn.apply(this, args);
      }, remaining);
    }
  };
}

// ── Escape ────────────────────────────────────────────────────────────────────

/**
 * Escape a string for safe insertion into HTML attribute values or innerHTML.
 * Prefer textContent / setAttribute over innerHTML where possible —
 * use this only when HTML construction is unavoidable.
 *
 * @param {string} str
 * @returns {string}
 */
export function escHtml(str) {
  return String(str)
    .replace(/&/g,  '&amp;')
    .replace(/"/g,  '&quot;')
    .replace(/'/g,  '&#39;')
    .replace(/</g,  '&lt;')
    .replace(/>/g,  '&gt;');
}

// ── Measurement ───────────────────────────────────────────────────────────────

/**
 * Return an element's inner dimensions (excluding padding and border).
 * Useful for computing SVG chart dimensions from a wrapper div.
 *
 * @param {Element} node
 * @returns {{ width: number, height: number }}
 */
export function innerSize(node) {
  const style  = getComputedStyle(node);
  const width  = node.clientWidth
    - parseFloat(style.paddingLeft)
    - parseFloat(style.paddingRight);
  const height = node.clientHeight
    - parseFloat(style.paddingTop)
    - parseFloat(style.paddingBottom);
  return { width: Math.max(0, width), height: Math.max(0, height) };
}