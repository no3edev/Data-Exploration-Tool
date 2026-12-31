/**
 * Explorer.js — Channel Explorer page coordinator
 *
 * Mounts the full explorer layout and wires all sub-components together:
 *
 *   Left panel:
 *     DateRangePicker  → triggers data load on RANGE_CHANGE
 *     AnalysisPanel    → runs analysis on LAYER_TOGGLE / LAYER_PARAMS
 *     Annotation list  → opens AnnotationEditor on add/edit
 *     Session controls → save / load / reset / export
 *
 *   Main area:
 *     ChartEngine      → primary data + overlay layers
 *     Brush            → overview timeline
 *     Tooltip          → synchronized cursor
 *     Annotations      → marker rendering
 *     MinMaxMarkers    → visible range min/max lines
 *
 *   Status bar:
 *     StatsPanel       → live visible-range statistics
 *
 * Data flow:
 *   RANGE_CHANGE → (presets: getLastEntry() → anchor) → loadRange()
 *                  → chart.setData() → runAll() → chart.setLayer()
 *   LAYER_TOGGLE / LAYER_PARAMS → runAll() → chart.setLayer() / removeLayer()
 *   ANNOTATION_ADD / DELETE → annotations array → Annotations.setAnnotations()
 *   ZOOM_RESET → DateRangePicker re-emits RANGE_CHANGE
 *
 * A field always opens on the DEFAULT_PRESET window ending at its last
 * entry. A saved session restores annotations and analysis on open; its
 * date range is applied only by the Load button.
 *
 * Usage:
 *   const explorer = new Explorer(containerEl, { channelId, fieldNo });
 *   explorer.destroy();
 */

import { ChartEngine }       from '../chart/ChartEngine.js';
import { Brush }             from '../chart/Brush.js';
import { Tooltip }           from '../chart/Tooltip.js';
import { Annotations }       from '../chart/Annotations.js';
import { MinMaxMarkers }     from '../chart/MinMaxMarkers.js';

import { DateRangePicker }   from './DateRangePicker.js';
import { AnalysisPanel }     from './AnalysisPanel.js';
import { AnnotationEditor }  from './AnnotationEditor.js';
import { StatsPanel }        from './StatsPanel.js';

import { loadRange, getLastEntry,
         getChannelInfo }          from '../data/thingspeak.js';
import { saveSession, loadSession,
         exportJSON,
         defaultState }              from '../data/session.js';
import { run, runAll,
         list as listModules }       from '../analysis/registry.js';

import { events, EVENTS }   from '../utils/events.js';
import { el, div, btn,
         listen, setVisible } from '../utils/dom.js';
import { formatWithUnit }    from '../utils/format.js';
import { connections }       from '../data/connections.js';

// ── Layout heights ─────────────────────────────────────────────────────────────

const BRUSH_HEIGHT = 80;   // px reserved for the overview timeline

const DEFAULT_PRESET = '30d';
const ALL_START      = new Date(Date.UTC(2010, 0, 1));   // start of the "All" range

export class Explorer {
  /**
   * @param {HTMLElement} containerEl  The #view div
   * @param {object}      opts
   * @param {number}      opts.channelId
   * @param {number}      opts.fieldNo
   */
  constructor(containerEl, opts) {
    this._container = containerEl;
    this._channelId = Number(opts.channelId);
    this._fieldNo   = Number(opts.fieldNo)   || 1;

    // The field as described on the Connect screen
    const channel = connections.get(this._channelId);
    const field   = channel?.fields.find((f) => f.fieldNo === this._fieldNo);
    this._channelCfg = {
      apiKey: channel?.apiKey ?? '',
      label:  field?.label ?? `Field ${this._fieldNo}`,
      unit:   field?.unit  ?? '',
    };

    // State
    this._samples      = [];      // raw loaded samples
    this._annotations  = [];
    this._channelInfo  = null;
    this._selectedAnnId = null;
    this._pendingFocus = null;    // { t, span } to centre once data arrives
    this._loadedRange  = null;    // { start, end } last requested
    this._loadAbort    = null;    // AbortController of the newest load
    this._cleanups     = [];

    // Sub-components (set in _mountComponents)
    this._chart        = null;
    this._brush        = null;
    this._tooltip      = null;
    this._annRenderer  = null;
    this._minMax       = null;
    this._rangePicker  = null;
    this._analysisPanel = null;
    this._annEditor    = null;
    this._statsPanel   = null;

    this._buildLayout();
    this._mountComponents();
    this._attachBusListeners();
    this._tryRestoreSession();

    // Fetch channel metadata (non-blocking)
    this._loadChannelInfo();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  destroy() {
    this._loadAbort?.abort();
    clearTimeout(this._statusTimer);
    this._cleanups.forEach((fn) => fn());
    this._cleanups = [];

    this._chart?.destroy();
    this._brush?.destroy();
    this._tooltip?.destroy();
    this._annRenderer?.destroy();
    this._minMax?.destroy();
    this._rangePicker?.destroy();
    this._analysisPanel?.destroy();
    this._annEditor?.destroy();
    this._statsPanel?.destroy();

    this._container.innerHTML = '';
  }

  // ── Layout ─────────────────────────────────────────────────────────────────

  _buildLayout() {
    this._container.innerHTML = '';
    // Do NOT mutate #view's className — create a proper child wrapper instead
    // so #view retains its own layout role and .explorer-root fills it via
    // position:absolute; inset:0 (see style.css).
    this._root = div('explorer-root');
    this._container.appendChild(this._root);

    // ── Left panel ─────────────────────────────────────────────────────────────
    const panel = div('panel', { attrs: { id: 'panel' } });

    // Panel close button (mobile)
    const closeBtn = btn('✕', { cls: 'panel-close-btn', attrs: { id: 'panel-close' } });
    this._cleanups.push(listen(closeBtn, 'click', () => this._closePanel()));
    panel.appendChild(closeBtn);

    // Back to dashboard
    const backBtn = btn('← Dashboard', { cls: 'tbtn explorer-back-btn' });
    this._cleanups.push(
      listen(backBtn, 'click', () => { location.hash = '#dashboard'; })
    );
    panel.appendChild(backBtn);

    // Channel title
    panel.appendChild(el('div', {
      cls:  'psec-label explorer-channel-title',
      text: this._channelCfg.label,
    }));

    // Date range section
    const rangeSection = div('psec');
    rangeSection.appendChild(el('span', { cls: 'psec-label', text: 'Date range' }));
    this._rangePickerEl = div('range-picker-mount');
    rangeSection.appendChild(this._rangePickerEl);
    this._rangeNoticeEl = el('p', { cls: 'explorer-session-status status-msg-error' });
    rangeSection.appendChild(this._rangeNoticeEl);
    panel.appendChild(rangeSection);

    // Analysis section
    const analysisSection = div('psec');
    analysisSection.appendChild(el('span', { cls: 'psec-label', text: 'Analysis' }));
    this._analysisPanelEl = div('analysis-panel-mount');
    analysisSection.appendChild(this._analysisPanelEl);
    panel.appendChild(analysisSection);

    // Min/Max toggle
    const mmRow = div('psec explorer-toggle-row');
    const mmCheck = el('input', { attrs: { type: 'checkbox', id: 'mm-toggle' } });
    const mmLabel = el('label', { attrs: { for: 'mm-toggle' }, text: 'Min / Max markers' });
    this._cleanups.push(
      listen(mmCheck, 'change', () => this._minMax?.setEnabled(mmCheck.checked))
    );
    this._mmCheck = mmCheck;
    mmRow.appendChild(mmCheck);
    mmRow.appendChild(mmLabel);
    panel.appendChild(mmRow);

    // Annotations section
    const annSection = div('psec');
    annSection.appendChild(el('span', { cls: 'psec-label', text: 'Annotations' }));
    const annBtns = div('explorer-ann-btns');
    const addAnnBtn = btn('+ Add', { cls: 'tbtn' });
    this._cleanups.push(
      listen(addAnnBtn, 'click', () => {
        const cursorT = this._lastCursorT ?? new Date();
        this._annEditor.open({ t: cursorT });
      })
    );
    annBtns.appendChild(addAnnBtn);
    annSection.appendChild(annBtns);
    this._annListEl = div('ann-list');
    annSection.appendChild(this._annListEl);
    panel.appendChild(annSection);

    // Session controls
    const sessionSection = div('psec');
    sessionSection.appendChild(el('span', { cls: 'psec-label', text: 'Session' }));
    const sessionBtns = div('explorer-session-btns');

    const saveBtn   = btn('Save',   { cls: 'tbtn' });
    const loadBtn   = btn('Load',   { cls: 'tbtn' });
    const resetBtn  = btn('Reset',  { cls: 'tbtn' });
    const exportBtn = btn('Export JSON', { cls: 'tbtn' });

    this._cleanups.push(
      listen(saveBtn,   'click', () => this._saveSession()),
      listen(loadBtn,   'click', () => this._loadSavedSession()),
      listen(resetBtn,  'click', () => this._resetSession()),
      listen(exportBtn, 'click', () => this._exportJSON()),
    );

    [saveBtn, loadBtn, resetBtn, exportBtn].forEach((b) => sessionBtns.appendChild(b));
    sessionSection.appendChild(sessionBtns);
    this._sessionStatusEl = el('p', { cls: 'explorer-session-status' });
    sessionSection.appendChild(this._sessionStatusEl);
    panel.appendChild(sessionSection);

    // ── Main area ──────────────────────────────────────────────────────────────
    const mainArea = div('explorer-main');

    // Loading indicator
    this._loadingEl = div('explorer-loading');
    this._loadingEl.textContent = 'Loading…';
    this._loadingEl.style.display = 'none';
    mainArea.appendChild(this._loadingEl);

    // Chart wrapper (flex-grows to fill)
    this._chartWrap = div('explorer-chart-wrap');
    mainArea.appendChild(this._chartWrap);

    // Brush wrapper (fixed height)
    this._brushWrap = div('explorer-brush-wrap');
    this._brushWrap.style.height = BRUSH_HEIGHT + 'px';
    mainArea.appendChild(this._brushWrap);

    // ── Panel backdrop (mobile) ──────────────────────────────────────────────
    // Appended to #view (container), NOT to .explorer-root, so it never
    // participates in the flex row and cannot affect panel/main layout.
    // The backdrop is part of index.html
    const backdrop = document.getElementById('panel-backdrop');
    this._cleanups.push(listen(backdrop, 'click', () => this._closePanel()));
    this._cleanups.push(() => backdrop.classList.remove('visible'));

    // ── Assemble panel + main into the explorer-root flex row ─────────────────
    this._root.appendChild(panel);
    this._root.appendChild(mainArea);
    this._panelEl = panel;

    // Menu toggle (topbar hamburger) — wire to this panel
    const menuToggle = document.querySelector('#menu-toggle');
    if (menuToggle) {
      this._cleanups.push(
        listen(menuToggle, 'click', () => this._togglePanel())
      );
    }
  }

  // ── Component mounting ─────────────────────────────────────────────────────

  _mountComponents() {
    const unit  = this._channelCfg.unit;
    const label = this._channelCfg.label;

    // Chart engine
    const fieldColor = connections.get(this._channelId)?.fields
      .find((f) => f.fieldNo === this._fieldNo)?.color;
    if (fieldColor) this._container.style.setProperty('--field', fieldColor);
    this._chart = new ChartEngine(this._chartWrap, {
      color: fieldColor,
      xLabel: 'Time',
      yLabel: label + (unit ? ` (${unit})` : ''),
      unit,
    });

    // Overview brush
    this._brush = new Brush(this._brushWrap, this._chart);

    // Tooltip
    this._tooltip = new Tooltip(this._chart, this._chartWrap, { unit, label });

    // Annotation renderer — interactions via event bus (no callbacks needed)
    this._annRenderer = new Annotations(this._chart);

    // Min/max markers
    this._minMax = new MinMaxMarkers(this._chart, { unit });

    // Date range picker
    this._rangePicker = new DateRangePicker(this._rangePickerEl, {
      defaultPreset: DEFAULT_PRESET,
    });

    // Analysis panel
    this._analysisPanel = new AnalysisPanel(this._analysisPanelEl);

    // Annotation editor (singleton, opened on demand)
    this._annEditor = new AnnotationEditor();

    // Stats panel
    this._statsPanel = new StatsPanel(this._chart, { unit });

    // Resize observer — rebuild chart + brush on container resize
    this._ro = new ResizeObserver(() => {
      this._chart?.resize();
      this._brush?.resize();
      this._annRenderer?.resize();
      this._minMax?.resize();
    });
    this._ro.observe(this._chartWrap);
    this._cleanups.push(() => this._ro.disconnect());
  }

  // ── Bus listeners ──────────────────────────────────────────────────────────

  _attachBusListeners() {
    this._cleanups.push(
      // Date range changed → load data
      events.on(EVENTS.RANGE_CHANGE, ({ start, end, preset }) => {
        this._loadData(start, end, preset);
      }),

      // Analysis layer toggled
      events.on(EVENTS.LAYER_TOGGLE, ({ id, enabled, params }) => {
        this._onLayerChange(id, enabled, params);
      }),

      // Analysis layer params changed
      events.on(EVENTS.LAYER_PARAMS, ({ id, params }) => {
        const state = this._analysisPanel?.getLayerState();
        if (state?.[id]) {
          this._onLayerChange(id, state[id].enabled, params);
        }
      }),

      // Annotation add / edit
      events.on(EVENTS.ANNOTATION_ADD, ({ annotation }) => {
        this._upsertAnnotation(annotation);
      }),

      // Annotation delete
      events.on(EVENTS.ANNOTATION_DELETE, ({ id }) => {
        this._deleteAnnotation(id);
      }),

      // Track cursor timestamp for "Add annotation" button default
      events.on(EVENTS.CURSOR_MOVE, ({ t }) => {
        this._lastCursorT = t;
      }),

      // Raw data series visibility toggle
      events.on(EVENTS.RAW_DATA_TOGGLE, ({ visible }) => {
        this._chart?.setDataVisible(visible);
      }),

      // Annotation double-click → open editor modal
      events.on(EVENTS.ANNOTATION_EDIT_REQUEST, ({ annotation }) => {
        this._annEditor.open({ ...annotation });
      }),
    );
  }

  // ── Data loading ───────────────────────────────────────────────────────────

  /**
   * Load a range into the chart. A newer call cancels an older one.
   * Preset ranges are moved to end at the field's last entry, which is
   * looked up each time so that live channels stay current.
   */
  async _loadData(start, end, preset) {
    this._loadAbort?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    this._loadAbort = controller;

    const apiKey = this._channelCfg.apiKey ?? '';
    this._rangeNoticeEl.textContent = '';
    this._showOverlay('Loading…');
    if (preset) this._pendingFocus = null;

    try {
      if (preset) {
        const last = await getLastEntry(this._channelId, this._fieldNo, apiKey, { signal });
        if (signal.aborted) return;
        this._rangePicker.setAnchor(last?.t ?? null);
        if (last) {
          if (start) start = new Date(last.t.getTime() - (end - start));
          end = last.t;
        }
      }

      const samples = await loadRange(
        this._channelId,
        this._fieldNo,
        start ?? ALL_START,
        end   ?? new Date(),
        {
          apiKey,
          signal,
          onProgress: (n) => this._showOverlay(`Loading… ${n.toLocaleString()} entries`),
        }
      );
      if (signal.aborted) return;

      this._samples = samples;
      // Drop old overlays first so they cannot affect the new scales
      this._chart.clearLayers({ keepOrder: true });
      this._chart.setData(samples);
      this._brush.setData(samples);
      this._minMax.setData(samples);
      this._statsPanel.setData(samples);
      this._tooltip.setLayers(this._buildLayerMap());

      // Re-run all active analysis layers on new data
      this._runActiveAnalysis();

      this._loadedRange = { start: start ?? samples[0]?.t ?? ALL_START, end: end ?? new Date() };
      if (this._pendingFocus) {
        this._centreOn(this._pendingFocus.t, this._pendingFocus.span);
        this._pendingFocus = null;
      }

      this._showOverlay(samples.length ? '' : 'No data in this range.');
      if (samples.truncated) {
        this._rangeNoticeEl.textContent =
          'Too much data to load in one go: the oldest readings in this range are missing.';
      }

    } catch (err) {
      if (signal.aborted) return;
      const msg = `Load failed: ${err.message}`;
      // With nothing on the chart, say so there; otherwise keep the chart clear
      this._showOverlay(this._samples.length ? '' : msg);
      this._rangeNoticeEl.textContent = msg;
    }
  }

  /** Show a message over the chart; an empty string hides it. */
  _showOverlay(text) {
    this._loadingEl.textContent = text;
    setVisible(this._loadingEl, Boolean(text));
  }

  async _loadChannelInfo() {
    try {
      this._channelInfo = await getChannelInfo(
        this._channelId,
        this._channelCfg.apiKey ?? ''
      );
    } catch (_) {
      // Non-critical — export will use cfg label as fallback
    }
  }

  // ── Analysis ───────────────────────────────────────────────────────────────

  _onLayerChange(id, enabled, params) {
    if (!enabled) {
      this._chart.removeLayer(id);
      this._tooltip.setLayers(this._buildLayerMap());
      return;
    }
    if (!this._samples.length) return;

    try {
      const overlay = run(id, this._samples, params);
      const mod     = listModules().find((m) => m.id === id);
      this._chart.setLayer(id, overlay, {
        color: mod?.color ?? '#ffffff',
        dash:  mod?.dash  ?? '',
        label: mod?.label ?? id,
        axis:    mod?.axis    ?? 'left',
        markers: mod?.markers ?? false,
      });
      this._tooltip.setLayers(this._buildLayerMap());
    } catch (err) {
      console.warn(`[Explorer] Analysis "${id}" failed:`, err.message);
    }
  }

  _runActiveAnalysis() {
    if (!this._samples.length) return;
    const state    = this._analysisPanel?.getLayerState() ?? {};
    const active   = Object.entries(state)
      .filter(([, s]) => s.enabled)
      .map(([id]) => id);

    if (!active.length) return;

    const paramMap = Object.fromEntries(
      active.map((id) => [id, state[id].params])
    );

    const results = runAll(active, this._samples, paramMap);
    const modules = listModules();

    for (const [id, overlay] of Object.entries(results)) {
      const mod = modules.find((m) => m.id === id);
      this._chart.setLayer(id, overlay, {
        color: mod?.color ?? '#ffffff',
        dash:  mod?.dash  ?? '',
        label: mod?.label ?? id,
        axis:    mod?.axis    ?? 'left',
        markers: mod?.markers ?? false,
      });
    }
    this._tooltip.setLayers(this._buildLayerMap());
  }

  /**
   * Build the layer map structure Tooltip expects.
   * { [id]: { samples, color, label, enabled } }
   */
  _buildLayerMap() {
    const state   = this._analysisPanel?.getLayerState() ?? {};
    const modules = listModules();
    const map     = {};
    for (const mod of modules) {
      const s = state[mod.id];
      if (!s?.enabled) continue;
      map[mod.id] = {
        samples: this._chart._layers.get(mod.id)?.samples ?? [],
        color:   mod.color,
        label:   mod.label,
        enabled: true,
      };
    }
    return map;
  }

  // ── Annotations ────────────────────────────────────────────────────────────

  _upsertAnnotation(annotation) {
    this._annotations = this._annotations.filter((a) => a.id !== annotation.id);
    this._annotations.push(annotation);
    this._annRenderer.setAnnotations(this._annotations);
    this._renderAnnotationList();
    // Keep placement defaults in sync with the last saved annotation
    this._annRenderer.setPlacementDefaults({
      color:    annotation.color,
      category: annotation.category,
      label:    annotation.label,
    });
    this._autosaveAnnotations();
  }

  _deleteAnnotation(id) {
    if (id === this._selectedAnnId) this._selectedAnnId = null;
    this._annotations = this._annotations.filter((a) => a.id !== id);
    this._annRenderer.setAnnotations(this._annotations);
    this._renderAnnotationList();
    this._autosaveAnnotations();
  }

  /** Highlight an annotation and centre the chart on it. */
  _focusAnnotation(ann) {
    const t = new Date(ann.t);
    if (isNaN(t)) return;

    this._selectedAnnId = ann.id;
    this._annRenderer.setSelected(ann.id);
    this._renderAnnotationList();
    this._closePanel();   // on phones the panel covers the chart

    // Keep the zoom level; from the full view, zoom to a tenth of it
    const first = this._samples[0]?.t;
    const last  = this._samples[this._samples.length - 1]?.t;
    const full  = first && last ? last - first : 0;
    const scale = this._chart.getXScale();
    const shown = scale ? scale.domain()[1] - scale.domain()[0] : full;
    const span  = shown >= full * 0.95 ? full / 10 : shown;

    const range = this._loadedRange;
    if (full && range && t >= range.start && t <= range.end) {
      this._centreOn(t, span);
      return;
    }

    // Outside the loaded dates: load a range of the same length around it
    const length = range ? range.end - range.start : 30 * 86_400_000;
    this._pendingFocus = { t, span: span || length / 10 };
    this._rangePicker.setCustomRange(
      new Date(t.getTime() - length / 2),
      new Date(t.getTime() + length / 2)
    );
  }

  _centreOn(t, span) {
    if (!(span > 0)) return;
    this._chart.setXDomain([
      new Date(t.getTime() - span / 2),
      new Date(t.getTime() + span / 2),
    ]);
  }

  _renderAnnotationList() {
    this._annListEl.innerHTML = '';
    if (this._annotations.length === 0) {
      this._annListEl.appendChild(
        el('p', { cls: 'ann-list-empty', text: 'No annotations yet.' })
      );
      return;
    }

    // Sort by timestamp ascending
    const sorted = [...this._annotations].sort((a, b) => a.t - b.t);

    sorted.forEach((ann) => {
      const row  = div('ann-list-row');
      const dot  = el('span', {
        cls:   'ann-list-dot',
        style: { background: ann.color },
      });
      // A button, so the row can be chosen from the keyboard too
      const info = el('button', { cls: 'ann-list-info', attrs: { type: 'button' } });
      info.appendChild(el('span', { cls: 'ann-list-label', text: ann.label }));
      info.appendChild(el('span', {
        cls:  'ann-list-cat',
        text: ann.category,
      }));

      if (ann.id === this._selectedAnnId) {
        row.classList.add('selected');
        info.setAttribute('aria-current', 'true');
      }
      this._cleanups.push(listen(row, 'click', () => this._focusAnnotation(ann)));

      const editBtn = btn('Edit', { cls: 'pibtn' });
      this._cleanups.push(
        listen(editBtn, 'click', (ev) => {
          ev.stopPropagation();   // Edit does not move the chart
          this._annEditor.open({ ...ann });
        })
      );

      row.appendChild(dot);
      row.appendChild(info);
      row.appendChild(editBtn);
      this._annListEl.appendChild(row);
    });
  }

  // ── Session ────────────────────────────────────────────────────────────────

  _buildSessionState() {
    const xs = this._chart?.getXScale();
    return {
      channelId:      this._channelId,
      fieldNo:        this._fieldNo,
      dateRange:      this._rangePicker?.getRange() ?? defaultState().dateRange,
      analysisLayers: Object.entries(this._analysisPanel?.getLayerState() ?? {})
        .map(([id, s]) => ({ id, ...s })),
      minMax:         this._mmCheck.checked,
      annotations:    this._annotations,
      zoomTransform:  this._chart?._ztX
        ? { k: this._chart._ztX.k, x: this._chart._ztX.x, y: this._chart._ztX.y }
        : null,
      rawDataVisible: this._analysisPanel?.getRawDataVisible() ?? true,
      displayMode:    'realtime',
    };
  }

  /** Keep annotations without waiting for Save; other settings stay as saved. */
  _autosaveAnnotations() {
    const ids   = { channelId: this._channelId, fieldNo: this._fieldNo };
    const saved = loadSession(this._channelId, this._fieldNo) ?? defaultState(ids);
    if (!saveSession({ ...saved, annotations: this._annotations })) {
      this._showSessionStatus('Annotation could not be saved.', 'error');
    }
  }

  _saveSession() {
    const ok = saveSession(this._buildSessionState());
    this._showSessionStatus(ok ? 'Session saved.' : 'Save failed (storage full?)', ok ? 'ok' : 'error');
  }

  _loadSavedSession() {
    const state = loadSession(this._channelId, this._fieldNo);
    if (!state) {
      this._showSessionStatus('No saved session found.', 'error');
      return;
    }
    this._applySession(state);
    this._applyDateRange(state.dateRange);
    this._showSessionStatus('Session restored.', 'ok');
  }

  _tryRestoreSession() {
    // Restore annotations and analysis, then open on the default window
    const state = loadSession(this._channelId, this._fieldNo);
    if (state) this._applySession(state);
    this._rangePicker.setPreset(DEFAULT_PRESET);
  }

  /** Apply everything in a saved session except its date range. */
  _applySession(state) {
    // Annotations
    this._annotations = state.annotations ?? [];
    this._annRenderer.setAnnotations(this._annotations);
    this._renderAnnotationList();

    // Analysis layers
    if (state.analysisLayers?.length) {
      const layerMap = Object.fromEntries(
        state.analysisLayers.map((l) => [l.id, { enabled: l.enabled, params: l.params }])
      );
      this._analysisPanel.setLayerState(layerMap);
    }

    // Raw data visibility and Min/Max markers
    this._analysisPanel.setRawDataVisible(state.rawDataVisible);
    this._chart.setDataVisible(state.rawDataVisible);
    this._mmCheck.checked = state.minMax;
    this._minMax.setEnabled(state.minMax);
  }

  /** Apply a saved date range — emits RANGE_CHANGE, which loads the data. */
  _applyDateRange(dateRange) {
    if (dateRange?.preset) {
      this._rangePicker.setPreset(dateRange.preset);
    } else if (dateRange?.start && dateRange?.end) {
      this._rangePicker.setCustomRange(
        new Date(dateRange.start),
        new Date(dateRange.end)
      );
    }
  }

  /**
   * Return to the view the field opens with: default window, raw data only.
   * Annotations are kept, both on screen and in a saved session.
   */
  _resetSession() {
    this._analysisPanel.setLayerState(Object.fromEntries(
      listModules().map((m) => [m.id, { enabled: false, params: {} }])
    ));
    this._analysisPanel.setRawDataVisible(true);
    this._chart.clearLayers();
    this._selectedAnnId = null;
    this._annRenderer.setSelected(null);
    this._renderAnnotationList();
    this._chart.setDataVisible(true);
    this._tooltip.setLayers({});
    this._mmCheck.checked = false;
    this._minMax.setEnabled(false);

    const saved = loadSession(this._channelId, this._fieldNo);
    if (saved) {
      saveSession({
        ...saved,
        analysisLayers: [],
        rawDataVisible: true,
        minMax:         false,
        dateRange:      { preset: DEFAULT_PRESET },
        zoomTransform:  null,
      });
    }

    this._rangePicker.setPreset(DEFAULT_PRESET);
    this._showSessionStatus('View reset.', 'ok');
  }

  _exportJSON() {
    const xs       = this._chart?.getXScale();
    const xDomain  = xs?.domain() ?? [null, null];
    const visible  = xDomain[0] && xDomain[1]
      ? this._samples.filter((d) => d.t >= xDomain[0] && d.t <= xDomain[1])
      : this._samples;

    // Build stats for visible range
    let min = Infinity, max = -Infinity, sum = 0;
    for (const d of visible) {
      if (d.v < min) min = d.v;
      if (d.v > max) max = d.v;
      sum += d.v;
    }
    const mean   = visible.length ? sum / visible.length : 0;
    let   m2     = 0;
    for (const d of visible) { const delta = d.v - mean; m2 += delta * delta; }
    const stddev = visible.length > 1 ? Math.sqrt(m2 / visible.length) : 0;

    // Build analysis layers map for export
    const state   = this._analysisPanel?.getLayerState() ?? {};
    const modules = listModules();
    const layersForExport = {};
    for (const mod of modules) {
      const s = state[mod.id];
      if (!s) continue;
      layersForExport[mod.id] = {
        label:   mod.label,
        params:  s.params,
        enabled: s.enabled,
        samples: s.enabled ? (this._chart._layers.get(mod.id)?.samples ?? []) : [],
      };
    }

    exportJSON({
      channelInfo:    this._channelInfo ?? { id: this._channelId, name: this._channelCfg.label, fields: {} },
      fieldNo:        this._fieldNo,
      dateRange:      this._rangePicker?.getRange(),
      rawSamples:     this._samples,
      visibleSamples: visible,
      analysisLayers: layersForExport,
      annotations:    this._annotations,
      statistics:     { min, max, mean, stddev, count: visible.length },
      zoomTransform:  this._chart?._ztX ?? null,
      displayMode:    'realtime',
    });
  }

  // ── Panel (mobile) ─────────────────────────────────────────────────────────

  _togglePanel() {
    this._panelEl.classList.toggle('open');
    const backdrop = document.getElementById('panel-backdrop');
    backdrop?.classList.toggle('visible', this._panelEl.classList.contains('open'));
  }

  _closePanel() {
    this._panelEl.classList.remove('open');
    const backdrop = document.getElementById('panel-backdrop');
    backdrop?.classList.remove('visible');
  }

  // ── Session status message ─────────────────────────────────────────────────

  _showSessionStatus(msg, type = 'ok') {
    this._sessionStatusEl.textContent = msg;
    this._sessionStatusEl.className   = `explorer-session-status status-msg-${type}`;
    clearTimeout(this._statusTimer);
    this._statusTimer = setTimeout(() => {
      this._sessionStatusEl.textContent = '';
    }, 3000);
  }
}