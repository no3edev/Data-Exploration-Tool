/**
 * AnnotationEditor.js — Modal dialog for creating and editing annotations
 *
 * Mounts a modal overlay into document.body on open() and removes itself
 * on close. Designed to be created once and reused across add/edit calls.
 *
 * Fields:
 *   - Timestamp  <input type="datetime-local">
 *   - Label      <input type="text">  (required, max 40 chars)
 *   - Category   <select>  Event / Anomaly / Maintenance / Note
 *   - Color      colour swatch picker (8 presets)
 *   - Comment    <textarea>  (optional)
 *
 * On save: validates, builds annotation object, emits ANNOTATION_ADD.
 * On delete (edit mode only): emits ANNOTATION_DELETE.
 *
 * Usage:
 *   const editor = new AnnotationEditor();
 *   editor.open({ t: cursorDate });           // add new
 *   editor.open({ ...existingAnnotation });   // edit existing
 *   editor.destroy();                         // if component is torn down
 */

import { events, EVENTS }   from '../utils/events.js';
import { el, div, btn, listen } from '../utils/dom.js';
import { toDatetimeLocal, fromDatetimeLocal } from '../utils/format.js';

// ── Constants ─────────────────────────────────────────────────────────────────

const CATEGORIES = ['Event', 'Anomaly', 'Maintenance', 'Note'];

const COLORS = [
  '#4f8ef7',   // accent blue
  '#3ecf8e',   // green
  '#f5a623',   // amber
  '#f76f6f',   // red
  '#a78bfa',   // purple (default annotation)
  '#2dd4bf',   // teal
  '#f472b6',   // pink
  '#9aa3b8',   // muted
];

const DEFAULT_COLOR    = '#a78bfa';
const DEFAULT_CATEGORY = 'Note';

export class AnnotationEditor {
  constructor() {
    this._overlay  = null;
    this._modal    = null;
    this._cleanups = [];
    this._editId   = null;       // null → add mode, string → edit mode
    this._color    = DEFAULT_COLOR;
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Open the modal.
   * Pass a partial annotation to pre-fill fields.
   * If ann.id is present, the modal opens in edit mode (shows Delete button).
   *
   * @param {object} [ann]
   * @param {Date|string} [ann.t]       Pre-fill timestamp
   * @param {string}      [ann.id]      Present → edit mode
   * @param {string}      [ann.label]
   * @param {string}      [ann.category]
   * @param {string}      [ann.color]
   * @param {string}      [ann.comment]
   */
  open(ann = {}) {
    if (this._overlay) this._close();  // close any existing modal first

    this._editId = ann.id ?? null;
    this._color  = ann.color ?? DEFAULT_COLOR;

    this._buildDOM(ann);
    document.body.appendChild(this._overlay);

    // Focus the label input after mount
    requestAnimationFrame(() => this._labelInput?.focus());
  }

  /**
   * Close and remove the modal from the DOM.
   */
  destroy() {
    this._close();
  }

  // ── DOM construction ───────────────────────────────────────────────────────

  _buildDOM(ann) {
    // ── Overlay backdrop ──────────────────────────────────────────────────────
    this._overlay = div('ann-overlay');
    this._cleanups.push(
      listen(this._overlay, 'click', (e) => {
        if (e.target === this._overlay) this._close();
      })
    );

    // ── Modal panel ───────────────────────────────────────────────────────────
    this._modal = div('ann-modal');
    this._cleanups.push(
      listen(document, 'keydown', (e) => {
        if (e.key === 'Escape') this._close();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) this._onSave();
      })
    );

    // Title
    const title = el('h3', {
      cls:  'ann-title',
      text: this._editId ? 'Edit annotation' : 'Add annotation',
    });

    // ── Timestamp ──────────────────────────────────────────────────────────────
    const tsLabel = el('label', { cls: 'ann-field-label', text: 'Timestamp' });
    this._tsInput = el('input', {
      cls:   'ann-input',
      attrs: {
        type:     'datetime-local',
        required: '',
        value:    ann.t ? toDatetimeLocal(ann.t instanceof Date ? ann.t : new Date(ann.t)) : toDatetimeLocal(new Date()),
      },
    });

    // ── Label ──────────────────────────────────────────────────────────────────
    const labelLabel = el('label', { cls: 'ann-field-label', text: 'Label *' });
    this._labelInput = el('input', {
      cls:   'ann-input',
      attrs: {
        type:        'text',
        placeholder: 'Short description…',
        maxlength:   '40',
        value:       ann.label ?? '',
        required:    '',
      },
    });
    // Character counter
    this._charCount = el('span', {
      cls:  'ann-char-count',
      text: `${(ann.label ?? '').length} / 40`,
    });
    this._cleanups.push(
      listen(this._labelInput, 'input', () => {
        this._charCount.textContent = `${this._labelInput.value.length} / 40`;
      })
    );

    // ── Category ───────────────────────────────────────────────────────────────
    const catLabel = el('label', { cls: 'ann-field-label', text: 'Category' });
    this._catSelect = el('select', { cls: 'ann-select' });
    CATEGORIES.forEach((cat) => {
      const opt = el('option', { attrs: { value: cat }, text: cat });
      if (cat === (ann.category ?? DEFAULT_CATEGORY)) opt.selected = true;
      this._catSelect.appendChild(opt);
    });

    // ── Colour swatches ────────────────────────────────────────────────────────
    const colorLabel = el('label', { cls: 'ann-field-label', text: 'Colour' });
    this._colorWrap  = div('ann-color-wrap');
    this._swatchEls  = COLORS.map((c) => {
      const sw = el('button', {
        cls:   'ann-swatch' + (c === this._color ? ' active' : ''),
        attrs: { type: 'button', title: c },
        style: { background: c },
      });
      this._cleanups.push(
        listen(sw, 'click', () => this._selectColor(c))
      );
      this._colorWrap.appendChild(sw);
      return { el: sw, color: c };
    });

    // ── Comment ────────────────────────────────────────────────────────────────
    const commentLabel = el('label', { cls: 'ann-field-label', text: 'Comment' });
    this._commentInput = el('textarea', {
      cls:   'ann-textarea',
      attrs: { placeholder: 'Optional longer note…', rows: '3' },
      text:  ann.comment ?? '',
    });

    // ── Error message ──────────────────────────────────────────────────────────
    this._errorEl = el('p', { cls: 'ann-error', style: { display: 'none' } });

    // ── Action buttons ─────────────────────────────────────────────────────────
    const footer   = div('ann-footer');
    const saveBtn  = btn(this._editId ? 'Save changes' : 'Add annotation', { cls: 'ann-btn ann-btn-primary' });
    const cancelBtn = btn('Cancel', { cls: 'ann-btn ann-btn-ghost' });

    this._cleanups.push(
      listen(saveBtn,   'click', () => this._onSave()),
      listen(cancelBtn, 'click', () => this._close()),
    );

    footer.appendChild(cancelBtn);

    // Delete button — edit mode only
    if (this._editId) {
      const deleteBtn = btn('Delete', { cls: 'ann-btn ann-btn-danger' });
      this._cleanups.push(
        listen(deleteBtn, 'click', () => this._onDelete())
      );
      footer.appendChild(deleteBtn);
    }

    footer.appendChild(saveBtn);

    // ── Assemble ───────────────────────────────────────────────────────────────
    const labelRow = div('ann-label-row');
    labelRow.appendChild(this._labelInput);
    labelRow.appendChild(this._charCount);

    [
      title,
      tsLabel,    this._tsInput,
      labelLabel, labelRow,
      catLabel,   this._catSelect,
      colorLabel, this._colorWrap,
      commentLabel, this._commentInput,
      this._errorEl,
      footer,
    ].forEach((node) => this._modal.appendChild(node));

    this._overlay.appendChild(this._modal);
  }

  // ── Interaction ────────────────────────────────────────────────────────────

  _selectColor(color) {
    this._color = color;
    this._swatchEls.forEach(({ el: sw, color: c }) => {
      sw.classList.toggle('active', c === color);
    });
  }

  _onSave() {
    // Validate
    const t = fromDatetimeLocal(this._tsInput.value);
    if (!t) {
      this._showError('Please enter a valid timestamp.');
      return;
    }

    const label = this._labelInput.value.trim();
    if (!label) {
      this._showError('Label is required.');
      this._labelInput.focus();
      return;
    }

    this._clearError();

    const annotation = {
      id:       this._editId ?? _generateId(),
      t,
      label,
      category: this._catSelect.value,
      color:    this._color,
      comment:  this._commentInput.value.trim(),
    };

    events.emit(EVENTS.ANNOTATION_ADD, { annotation });
    this._close();
  }

  _onDelete() {
    if (!this._editId) return;
    events.emit(EVENTS.ANNOTATION_DELETE, { id: this._editId });
    this._close();
  }

  // ── Error display ──────────────────────────────────────────────────────────

  _showError(msg) {
    this._errorEl.textContent  = msg;
    this._errorEl.style.display = '';
  }

  _clearError() {
    this._errorEl.style.display = 'none';
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  _close() {
    this._cleanups.forEach((fn) => fn());
    this._cleanups = [];
    if (this._overlay) {
      this._overlay.remove();
      this._overlay = null;
      this._modal   = null;
    }
    this._editId = null;
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}