/**
 * router.js — Hash-based single-page router and application entry point
 *
 * Routes:
 *   #connect                → Channels screen (connections and fields)
 *   #dashboard              → Dashboard view
 *   #channel/:id/:field     → Explorer view for that channel + field
 *   (anything else)         → redirect to #dashboard
 *
 * The dashboard redirects to #connect while no field is ticked. A channel route redirects to
 * #connect while that channel is not connected.
 *
 * Lifecycle:
 *   1. Import analysis/index.js → triggers all register() calls
 *   2. Listen for hashchange
 *   3. On each navigation: destroy current view, mount new one
 *
 * Usage: imported once by index.html as type="module".
 *   <script type="module" src="src/router.js"></script>
 */

// ── Trigger analysis module self-registration ─────────────────────────────────
// Must happen before any view mounts so AnalysisPanel finds all modules.
import './analysis/index.js';

import { Dashboard } from './ui/Dashboard.js';
import { Explorer }  from './ui/Explorer.js';
import { ConnectScreen } from './ui/ConnectScreen.js';
import { connections }   from './data/connections.js';
import { events, EVENTS } from './utils/events.js';

// ── State ─────────────────────────────────────────────────────────────────────

/** Currently mounted view instance (Dashboard or Explorer). */
let _current = null;

/** The #view element all views mount into. */
let _viewEl  = null;

// ── Boot ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  _viewEl = document.getElementById('view');
  if (!_viewEl) {
    console.error('[router] #view element not found in DOM.');
    return;
  }

  // Topbar refresh button is wired per-view (Dashboard does it itself).
  // Hide it when on the Explorer, show it on the Dashboard.
  events.on(EVENTS.VIEW_CHANGE, ({ view }) => {
    const refreshBtn = document.getElementById('refresh-all');
    if (refreshBtn) refreshBtn.style.display = view === 'dashboard' ? '' : 'none';
    const menuBtn = document.getElementById('menu-toggle');
    if (menuBtn) menuBtn.style.display = view === 'explorer' ? '' : 'none';
    const statusBar = document.getElementById('statusbar');
    if (statusBar) statusBar.style.display = view === 'explorer' ? '' : 'none';
  });

  // Initial route — after subscribing, so its VIEW_CHANGE is heard
  _resolve(location.hash);

  // Navigate on hash change
  window.addEventListener('hashchange', () => _resolve(location.hash));
});

// ── Router ────────────────────────────────────────────────────────────────────

/**
 * Parse the hash and mount the correct view.
 * @param {string} hash  e.g. '#dashboard' or '#channel/12397/1'
 */
function _resolve(hash) {
  const route = _parseHash(hash);

  // Tear down the current view before mounting the new one
  if (_current) {
    _current.destroy();
    _current = null;
  }

  switch (route.name) {
    case 'connect':
      _mountConnect();
      break;

    case 'dashboard':
      _mountDashboard();
      break;

    case 'channel':
      _mountExplorer(route.params);
      break;

    default:
      // Unknown route → redirect to dashboard
      location.hash = '#dashboard';
      break;
  }
}

/**
 * Parse a hash string into a route descriptor.
 * @param {string} hash
 * @returns {{ name: string, params: object }}
 */
function _parseHash(hash) {
  // Strip leading '#'
  const path   = hash.replace(/^#\/?/, '');
  const parts  = path.split('/');
  const name   = parts[0] || 'dashboard';

  if (name === 'connect') {
    return { name: 'connect', params: {} };
  }

  if (name === 'dashboard') {
    return { name: 'dashboard', params: {} };
  }

  if (name === 'channel' && parts[1]) {
    return {
      name:   'channel',
      params: {
        channelId: parseInt(parts[1], 10) || 0,
        fieldNo:   parseInt(parts[2], 10) || 1,
      },
    };
  }

  return { name: 'unknown', params: {} };
}

// ── View mounting ─────────────────────────────────────────────────────────────

function _mountConnect() {
  _updateTopbar({ view: 'connect', channelId: null });
  _current = new ConnectScreen(_viewEl);
  events.emit(EVENTS.VIEW_CHANGE, { view: 'connect', channelId: null });
}

function _mountDashboard() {
  if (connections.getFields().length === 0) {
    location.replace('#connect');   // replace: Back must not bounce here again
    return;
  }
  _updateTopbar({ view: 'dashboard', title: null });
  _current = new Dashboard(_viewEl);
  events.emit(EVENTS.VIEW_CHANGE, { view: 'dashboard', channelId: null });
}

function _mountExplorer({ channelId, fieldNo }) {
  if (!channelId) {
    location.hash = '#dashboard';
    return;
  }
  if (!connections.get(channelId)) {
    location.replace('#connect');
    return;
  }
  _updateTopbar({ view: 'explorer', channelId, fieldNo });
  _current = new Explorer(_viewEl, { channelId, fieldNo });
  events.emit(EVENTS.VIEW_CHANGE, { view: 'explorer', channelId });
}

// ── Topbar updates ────────────────────────────────────────────────────────────

/**
 * Update topbar elements that differ between views.
 * @param {object} opts
 * @param {string} opts.view         'dashboard' | 'explorer'
 * @param {number|null} opts.channelId
 * @param {number} [opts.fieldNo]
 */
function _updateTopbar({ view, channelId, fieldNo }) {
  // Show/hide the back button (only visible in Explorer)
  const backBtns = document.querySelectorAll('.explorer-back-btn');
  backBtns.forEach((b) => { b.style.display = view === 'explorer' ? '' : 'none'; });

  // Update the document title
  if (view === 'dashboard') {
    document.title = 'ThingSpeak Explorer';
  } else if (view === 'connect') {
    document.title = 'Channels — ThingSpeak Explorer';
  } else {
    document.title = `Channel ${channelId} · Field ${fieldNo} — ThingSpeak Explorer`;
  }

  // Emit for any other listeners (e.g. VIEW_CHANGE handler above)
}