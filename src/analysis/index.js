/**
 * index.js — Import all built-in analysis modules
 *
 * Importing this file is the only thing needed to register every
 * built-in module into the registry. No explicit register() calls
 * are needed anywhere else in the app.
 *
 * Usage (in main entry point or Explorer.js):
 *   import './analysis/index.js';
 *
 * To add a new module:
 *   1. Create src/analysis/myFilter.js with a register() call
 *   2. Add one import line here
 *   Done — it appears automatically in the AnalysisPanel sidebar.
 */

import './movingAverage.js';
import './gaussian.js';
import './savitzkyGolay.js';
import './normalize.js';
import './derivative.js';
import './peakDetector.js';