// In-memory ring buffer of monitor check results for the health dashboard.
// Nothing is persisted to disk: the log is rebuilt as checks run.
//
// Entry shape:
//   { id, monitorId, monitorName, url, status: 'ok'|'error', startedAt,
//     finishedAt, durationMs, bytes, error?: string }
//
// Defaults: disabled, up to 200 entries. When disabled, log() is a no-op and
// never throws.

const crypto = require('node:crypto');

const DEFAULTS = { enabled: false, maxEntries: 200 };
const MIN_ENTRIES = 50;
const MAX_ENTRIES = 1000;

let settings = Object.assign({}, DEFAULTS);
let buffer = [];

function makeId() {
  return crypto.randomUUID();
}

function clampMaxEntries(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULTS.maxEntries;
  return Math.max(MIN_ENTRIES, Math.min(MAX_ENTRIES, Math.round(n)));
}

function normalizeSettings(input) {
  const merged = Object.assign({}, DEFAULTS, input || {});
  merged.enabled = !!merged.enabled;
  merged.maxEntries = clampMaxEntries(merged.maxEntries);
  return merged;
}

// Called once at startup with { checkLog: { enabled, maxEntries } }.
// Accepts the settings object directly as well.
function init(input) {
  const provided = input && input.checkLog ? input.checkLog : input;
  settings = normalizeSettings(provided);
  buffer = [];
  return getSettings();
}

function isEnabled() {
  return !!settings.enabled;
}

// Synchronous and never throws: failures are swallowed so a check can never be
// broken by the log itself. Newest entry goes to the front; oldest is dropped
// from the back when the buffer exceeds maxEntries.
function log(entry) {
  if (!isEnabled()) return;
  try {
    const record = {
      id: entry && entry.id ? String(entry.id) : makeId(),
      monitorId: entry && entry.monitorId ? String(entry.monitorId) : '',
      monitorName: entry && entry.monitorName ? String(entry.monitorName) : '',
      url: entry && entry.url ? String(entry.url) : '',
      status: entry && entry.status === 'ok' ? 'ok' : 'error',
      startedAt: entry && Number.isFinite(Number(entry.startedAt))
        ? Number(entry.startedAt)
        : Date.now(),
      finishedAt: entry && Number.isFinite(Number(entry.finishedAt))
        ? Number(entry.finishedAt)
        : Date.now(),
      durationMs: entry && Number.isFinite(Number(entry.durationMs))
        ? Number(entry.durationMs)
        : 0,
      bytes: entry && Number.isFinite(Number(entry.bytes)) ? Number(entry.bytes) : 0,
    };
    if (record.status === 'error' && entry && entry.error) {
      record.error = String(entry.error);
    }
    buffer.unshift(record);
    while (buffer.length > settings.maxEntries) buffer.pop();
  } catch (_) {
    /* log() must never throw */
  }
}

// Newest first. Returns a copy so callers cannot mutate the buffer.
function getLogs() {
  return buffer.slice();
}

function clear() {
  buffer = [];
}

function getStats() {
  let total = 0;
  let ok = 0;
  let error = 0;
  let durationSum = 0;
  for (const entry of buffer) {
    total += 1;
    if (entry.status === 'ok') ok += 1;
    else error += 1;
    durationSum += Number(entry.durationMs || 0);
  }
  return {
    total: total,
    ok: ok,
    error: error,
    avgDurationMs: total ? Math.round(durationSum / total) : 0,
  };
}

function getSettings() {
  return Object.assign({}, settings);
}

function setSettings(input) {
  settings = normalizeSettings(input || {});
  // Trim the oldest entries when the cap is lowered.
  while (buffer.length > settings.maxEntries) buffer.pop();
  return getSettings();
}

module.exports = {
  init: init,
  isEnabled: isEnabled,
  log: log,
  getLogs: getLogs,
  clear: clear,
  getStats: getStats,
  getSettings: getSettings,
  setSettings: setSettings,
};
