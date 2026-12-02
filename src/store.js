// Tiny JSON-file store. Monitors, their latest text, their version history and
// app-level settings live in one file inside the app's user-data folder.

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

class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, monitors: [], settings: { pausedAll: false } };
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.monitors)) {
        this.data = {
          version: 1,
          monitors: parsed.monitors.map(repair),
          settings: Object.assign({ pausedAll: false }, parsed.settings || {}),
        };
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('Could not read the monitors file:', err.message);
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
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
