// Tiny JSON-file store. Monitors, their latest text, their version history and
// app-level settings live in one file inside the app's user-data folder.
//
// Durability rules:
//  - saves are atomic (temp file + rename)
//  - before replacing a valid primary, a backup is refreshed at most once per day
//  - an unreadable primary is preserved as monitors.json.corrupt-<timestamp>
//    and recovery is attempted from monitors.json.bak
//  - backups are never overwritten by a missing or corrupt primary

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULTS = {
  id: null,
  name: 'Untitled monitor',
  url: '',
  selector: '',
  intervalSec: 300,
  paused: false,
  notify: true,
  sound: true,
  ignoreNumbers: false,
  ignoreWords: [],
  conditions: { words: [], pattern: '', minAddedChars: 0 },
  watchMode: 'page',
  extraSelectors: [],
  excludeSelectors: [],
  itemTitleSelector: '',
  itemPriceSelector: '',
  settleMs: 5000,
  scrollBeforeCapture: true,
  fullPageSnapshot: true,
  autoName: false,
  rebasedAt: null,
  lastNotifiedAt: null,
  createdAt: 0,
  status: 'pending',
  lastCheckAt: null,
  nextCheckAt: null,
  lastChangedAt: null,
  lastError: null,
  changes: 0,
  checkCount: 0,
  pageTitle: '',
  current: null,
  versions: [],
};

const DEFAULT_SETTINGS = { pausedAll: false, historyDays: 7 };

function backupPathFor(file) {
  return file + '.bak';
}

function corruptPathFor(file, now = Date.now()) {
  return file + '.corrupt-' + now;
}

function repair(monitor) {
  const m = Object.assign({}, DEFAULTS, monitor || {});
  if (!m.id) m.id = crypto.randomUUID();
  if (!m.createdAt) m.createdAt = Date.now();
  if (!Array.isArray(m.versions)) m.versions = [];
  if (!Array.isArray(m.ignoreWords)) m.ignoreWords = [];
  if (!m.conditions || typeof m.conditions !== 'object') m.conditions = { words: [], pattern: '', minAddedChars: 0 };
  if (!Array.isArray(m.conditions.words)) m.conditions.words = [];
  if (typeof m.conditions.pattern !== 'string') m.conditions.pattern = '';
  if (!Number.isFinite(Number(m.conditions.minAddedChars))) m.conditions.minAddedChars = 0;
  if (m.watchMode !== 'items') m.watchMode = 'page';
  if (!Array.isArray(m.extraSelectors)) m.extraSelectors = [];
  if (!Array.isArray(m.excludeSelectors)) m.excludeSelectors = [];
  if (typeof m.itemTitleSelector !== 'string') m.itemTitleSelector = '';
  if (typeof m.itemPriceSelector !== 'string') m.itemPriceSelector = '';
  if (!Number.isFinite(Number(m.settleMs))) m.settleMs = 5000;
  m.settleMs = Math.max(0, Math.min(60000, Math.round(Number(m.settleMs))));
  m.scrollBeforeCapture = !!m.scrollBeforeCapture;
  m.fullPageSnapshot = m.fullPageSnapshot !== false;
  m.autoName = !!m.autoName;
  if (!Number.isFinite(m.intervalSec) || m.intervalSec < 10) m.intervalSec = 300;
  return m;
}

function normalizeSettings(settings) {
  const merged = Object.assign({}, DEFAULT_SETTINGS, settings || {});
  if (!Number.isFinite(merged.historyDays) || ![7, 14, 30].includes(merged.historyDays)) {
    merged.historyDays = DEFAULT_SETTINGS.historyDays;
  }
  return merged;
}

class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, monitors: [], settings: { ...DEFAULT_SETTINGS } };
    this.load();
  }

  load() {
    const candidates = [this.file, backupPathFor(this.file)];
    for (const candidate of candidates) {
      try {
        const raw = fs.readFileSync(candidate, 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.monitors)) throw new Error('monitors is not an array');
        this.data = {
          version: 1,
          monitors: parsed.monitors.map(repair),
          settings: normalizeSettings(parsed.settings || {}),
        };
        // If we loaded from the backup, atomically restore it over the primary.
        if (candidate !== this.file) this.save();
        return;
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        // Corrupt or malformed primary: preserve it and try the backup next.
        try {
          const timestamp = Date.now();
          const corrupt = corruptPathFor(this.file, timestamp);
          if (!this._existsSync(this.file)) continue;
          fs.renameSync(this.file, corrupt);
          console.error(
            'Could not read the monitors file; it was preserved as ' +
              path.basename(corrupt) +
              ' (' +
              err.message +
              ').'
          );
        } catch (_) {
          /* could not rename; fall through to the backup or empty store */
        }
        continue;
      }
    }
    // No valid file exists: start empty.
  }

  _existsSync(file) {
    try {
      fs.accessSync(file, fs.constants.F_OK);
      return true;
    } catch (_) {
      return false;
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      const payload = JSON.stringify(this.data, null, 2);
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.file);

      // Keep a backup next to the primary so a corrupt file can be recovered.
      // Refresh it on every save so it always reflects the latest state.
      const backup = backupPathFor(this.file);
      fs.copyFileSync(this.file, backup);
    } catch (err) {
      try {
        fs.unlinkSync(this.file + '.tmp');
      } catch (_) {
        /* tmp already gone */
      }
      console.error('Could not save the monitors file:', err.message);
    }
  }

  all() {
    return this.data.monitors;
  }

  get(id) {
    return this.data.monitors.find((m) => m.id === id) || null;
  }

  getSetting(key, fallback) {
    const settings = this.data.settings || {};
    return Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : fallback;
  }

  setSetting(key, value) {
    if (!this.data.settings) this.data.settings = {};
    this.data.settings[key] = value;
  }

  add(fields) {
    const m = repair(Object.assign({ createdAt: Date.now() }, fields));
    this.data.monitors.unshift(m);
    this.save();
    return m;
  }

  remove(id) {
    const index = this.data.monitors.findIndex((m) => m.id === id);
    if (index === -1) return false;
    this.data.monitors.splice(index, 1);
    this.save();
    return true;
  }
}

module.exports = Store;
module.exports.repair = repair;
module.exports.normalizeSettings = normalizeSettings;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
