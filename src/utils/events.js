/**
 * events.js — Application-wide event bus
 *
 * Thin wrapper around EventTarget. All cross-module communication
 * goes through here. Neither emitter nor listener needs to import
 * the other; both import only this module.
 *
 * Usage:
 *   import { events, EVENTS } from './events.js';
 *   events.on(EVENTS.RANGE_CHANGE, ({ start, end }) => { ... });
 *   events.emit(EVENTS.RANGE_CHANGE, { start, end });
 */

const _bus = new EventTarget();

export const events = {
  /**
   * Subscribe to a named event.
   * @param {string} name   - Event name (use EVENTS.* constants)
   * @param {function} cb   - Callback receives the detail payload directly
   * @returns {function}      Unsubscribe function for convenience
   */
  on(name, cb) {
    const handler = (e) => cb(e.detail);
    _bus.addEventListener(name, handler);
    return () => _bus.removeEventListener(name, handler);
  },

  /**
   * Unsubscribe a previously registered callback.
   * Note: you must pass the same function reference used in on().
   * Prefer the unsubscribe function returned by on() instead.
   * @param {string} name
   * @param {function} cb
   */
  off(name, cb) {
    _bus.removeEventListener(name, cb);
  },

  /**
   * Emit a named event with an optional payload.
   * @param {string} name
   * @param {*} detail  - Arbitrary payload; received as the argument to cb
   */
  emit(name, detail) {
    _bus.dispatchEvent(new CustomEvent(name, { detail }));
  },
};

/**
 * Catalogue of every event name used in the application.
 * Import this alongside `events` to avoid magic strings.
 *
 * Payload shapes are documented inline for each entry.
 */
export const EVENTS = Object.freeze({

  // ── Data loading ────────────────────────────────────────────────

  /** Fired when the user selects a new date/time range.
   *  detail: { start: Date, end: Date, preset: string|null } */
  RANGE_CHANGE: 'rangechange',

  /** Fired when raw samples have finished loading for a channel.
   *  detail: { channelId: number, fieldNo: number, samples: Sample[] } */
  DATA_READY: 'dataready',

  /** Fired when a data fetch begins (for loading indicators).
   *  detail: { channelId: number } */
  DATA_LOADING: 'dataloading',

  /** Fired when a data fetch fails.
   *  detail: { channelId: number, error: Error } */
  DATA_ERROR: 'dataerror',

  // ── Analysis layers ─────────────────────────────────────────────

  /** Fired when the user enables or disables an analysis layer.
   *  detail: { id: string, enabled: boolean, params: object } */
  LAYER_TOGGLE: 'layertoggle',

  /** Fired when a parameter slider for an active layer changes.
   *  detail: { id: string, params: object } */
  LAYER_PARAMS: 'layerparams',

  // ── Chart interactions ───────────────────────────────────────────

  /** Fired on every zoom or pan event (throttled by ChartEngine).
   *  detail: { transform: d3.ZoomTransform, xDomain: [Date, Date], yDomain: [number, number] } */
  ZOOM_CHANGE: 'zoomchange',

  /** Fired when the user double-clicks or presses the reset button.
   *  detail: null */
  ZOOM_RESET: 'zoomreset',

  /** Fired when the synchronized cursor moves over the chart.
   *  detail: { t: Date, values: { raw: number, [layerId]: number } } */
  CURSOR_MOVE: 'cursormove',

  /** Fired when the cursor leaves the chart area.
   *  detail: null */
  CURSOR_LEAVE: 'cursorleave',

  // ── Analysis ─────────────────────────────────────────────────────

  /** Fired when the user toggles the primary (raw) data series visibility.
   *  detail: { visible: boolean } */
  RAW_DATA_TOGGLE: 'rawdatatoggle',

  // ── Annotations ─────────────────────────────────────────────────

  /** Fired when the user saves a new or edited annotation.
   *  detail: { annotation: Annotation } */
  ANNOTATION_ADD: 'annotationadd',

  /** Fired when the user deletes an annotation.
   *  detail: { id: string } */
  ANNOTATION_DELETE: 'annotationdelete',

  /** Fired when the user double-clicks a marker and wants to open the editor.
   *  Emitted by Annotations.js; consumed by Explorer.js → AnnotationEditor.open().
   *  Keeps the chart layer out of the UI layer.
   *  detail: { annotation: Annotation } */
  ANNOTATION_EDIT_REQUEST: 'annotationeditrequest',

  // ── Session ──────────────────────────────────────────────────────

  /** Fired after a session is loaded from storage.
   *  detail: { state: SessionState } */
  SESSION_LOAD: 'sessionload',

  /** Fired after a session is saved.
   *  detail: null */
  SESSION_SAVE: 'sessionsave',

  // ── UI navigation ────────────────────────────────────────────────

  /** Fired when the router changes views.
   *  detail: { view: 'dashboard'|'explorer', channelId: number|null } */
  VIEW_CHANGE: 'viewchange',

  /** Fired when the left panel opens or closes (mobile).
   *  detail: { open: boolean } */
  PANEL_TOGGLE: 'paneltoggle',

});