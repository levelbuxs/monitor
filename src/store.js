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
const { validateProfileName } = require('./profiles.js');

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
  // Community publishing is an explicit per-monitor opt-in and remains off
  // for all existing data until the user checks the Walmart share control.
  shareWalmart: false,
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

// Profile scheduling metadata is persisted alongside the profile, not on any
// individual monitor. App-wide settings stay in `settings`, shared by profiles.
const PROFILE_STORE_VERSION = 2;
const DEFAULT_PROFILE_NAME = 'Default';
const PRE_PROFILES_BACKUP_SUFFIX = '.pre-profiles-v1.0.4';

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
  // Never turn on public sharing while repairing old or malformed monitor data.
  m.shareWalmart = m.watchMode === 'items' && m.shareWalmart === true;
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

// Validate + normalize one named profile. Legacy profiles always have a safe id,
// name and monitor array; malformed entries are repaired just like monitors.
function repairProfile(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const name = String(source.name || '').trim().slice(0, 80) || DEFAULT_PROFILE_NAME;
  return {
    id: source.id && String(source.id).trim() ? String(source.id) : crypto.randomUUID(),
    name,
    createdAt: Number(source.createdAt) || Date.now(),
    inactiveAt:
      source.inactiveAt === null || source.inactiveAt === undefined || source.inactiveAt === ''
        ? null
        : (Number.isFinite(Number(source.inactiveAt)) ? Number(source.inactiveAt) : null),
    cancelledMonitorIds: Array.isArray(source.cancelledMonitorIds) ? source.cancelledMonitorIds.map(String) : [],
    monitors: Array.isArray(source.monitors) ? source.monitors.map(repair) : [],
  };
}

function profileNameTaken(profiles, name, excludeId = null) {
  const wanted = String(name || '').trim().toLowerCase();
  return (profiles || []).some((profile) => {
    if (excludeId && profile.id === excludeId) return false;
    return String(profile.name || '').trim().toLowerCase() === wanted;
  });
}

class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: PROFILE_STORE_VERSION, profiles: [], activeProfileId: null, settings: { ...DEFAULT_SETTINGS } };
    // Last successfully persisted serialization. Routine scheduleSave calls
    // that did not mutate anything return without rewriting + copying a
    // potentially large monitors.json (and its full page archives).
    this._lastSavedPayload = '';
    this.load();
  }

  load() {
    const candidates = [this.file, backupPathFor(this.file)];
    for (const candidate of candidates) {
      try {
        const raw = fs.readFileSync(candidate, 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') throw new Error('store is not an object');

        const hasProfiles = Array.isArray(parsed.profiles);
        const hasLegacyMonitors = Array.isArray(parsed.monitors);
        if (!hasProfiles && !hasLegacyMonitors) throw new Error('monitors is not an array');

        let profiles;
        let activeProfileId;
        let migratedLegacy = false;

        if (hasProfiles) {
          // Current v1.0.4 shape. Preserve profile-level fields while repairing
          // malformed monitor/profile data using the existing Store repairs.
          profiles = parsed.profiles.map(repairProfile);
          activeProfileId = profiles.some((p) => p.id === parsed.activeProfileId)
            ? parsed.activeProfileId
            : (profiles[0] ? profiles[0].id : null);
        } else {
          // v1.0.3 migration: one profile owns the old flat monitor list. The
          // original file is copied aside before main saves the v1.0.4 shape.
          const migrated = repairProfile({
            id: crypto.randomUUID(),
            name: DEFAULT_PROFILE_NAME,
            createdAt: Date.now(),
            monitors: parsed.monitors,
          });
          profiles = [migrated];
          activeProfileId = migrated.id;
          migratedLegacy = true;
        }

        this.data = {
          version: PROFILE_STORE_VERSION,
          profiles,
          activeProfileId,
          settings: normalizeSettings(parsed.settings || {}),
        };

        if (migratedLegacy) {
          const backup = this.file + PRE_PROFILES_BACKUP_SUFFIX;
          try {
            // Never overwrite an earlier migration backup; user data is safer
            // than replacing a known-good recovery point. `candidate` may be
            // `.bak` recovery rather than the original primary path.
            if (!this._existsSync(backup)) fs.copyFileSync(candidate, backup);
          } catch (_) {
            /* migration can continue; normal .bak protection still applies */
          }
        }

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
    // No valid file exists: start with no profiles; the profile picker creates one.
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
      // Unchanged saves are no-ops. Checks + renderer edits call scheduleSave
      // liberally; avoid serializing-to-disk + copying `.bak` when nothing in
      // profiles, monitor history, or shared settings actually changed.
      if (payload === this._lastSavedPayload && this._existsSync(this.file)) return;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.file);

      // Keep a backup next to the primary so a corrupt file can be recovered.
      // Refresh it on every save so it always reflects the latest state.
      const backup = backupPathFor(this.file);
      fs.copyFileSync(this.file, backup);
      this._lastSavedPayload = payload;
    } catch (err) {
      try {
        fs.unlinkSync(this.file + '.tmp');
      } catch (_) {
        /* tmp already gone */
      }
      console.error('Could not save the monitors file:', err.message);
    }
  }

  // Every legacy caller means "monitors in the currently active profile."
  // Checks, renderer broadcasts, add/remove and editing all share this view.
  all() {
    const profile = this.activeProfile();
    return profile ? profile.monitors : [];
  }

  get(id) {
    return this.all().find((m) => m.id === id) || null;
  }

  // Full profile list for retention, checkpointing and profile picker state.
  allProfiles() {
    return Array.isArray(this.data.profiles) ? this.data.profiles : [];
  }

  activeProfile() {
    const id = this.activeProfileId();
    return this.allProfiles().find((p) => p.id === id) || null;
  }

  activeProfileId() {
    return this.data.activeProfileId || null;
  }

  activeProfileName() {
    const profile = this.activeProfile();
    return profile ? profile.name : '';
  }

  getProfile(id) {
    return this.allProfiles().find((p) => p.id === id) || null;
  }

  listProfiles() {
    const activeId = this.activeProfileId();
    return this.allProfiles().map((profile) => ({
      id: profile.id,
      name: profile.name,
      createdAt: profile.createdAt || 0,
      monitorCount: Array.isArray(profile.monitors) ? profile.monitors.length : 0,
      active: profile.id === activeId,
    }));
  }

  createProfile(name) {
    const verdict = validateProfileName(name, this.allProfiles().map((p) => ({ id: p.id, name: p.name })));
    if (!verdict.ok) throw new Error(verdict.error);
    const profile = repairProfile({ id: crypto.randomUUID(), name: verdict.name, createdAt: Date.now(), monitors: [] });
    this.allProfiles().push(profile);
    return profile;
  }

  setActiveProfile(id) {
    const profileId = String(id || '');
    if (!this.getProfile(profileId)) return false;
    this.data.activeProfileId = profileId;
    return true;
  }

  getSetting(key, fallback) {
    const settings = this.data.settings || {};
    return Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : fallback;
  }

  setSetting(key, value) {
    if (!this.data.settings) this.data.settings = {};
    this.data.settings[key] = value;
  }

  // Ensure old callers can always add a monitor. Normal v1.0.4 callers create
  // or select a profile first; the safe fallback prevents data loss on legacy
  // automation and tests without inventing anything on a fresh renderer.
  _ensureActiveProfile() {
    let profile = this.activeProfile();
    if (profile) return profile;
    profile = repairProfile({ id: crypto.randomUUID(), name: DEFAULT_PROFILE_NAME, createdAt: Date.now(), monitors: [] });
    // The fallback chooses a unique name if a malformed profile list already
    // contains Default but no active selection.
    if (profileNameTaken(this.allProfiles(), profile.name)) profile.name = 'Profile ' + (this.allProfiles().length + 1);
    this.allProfiles().push(profile);
    this.data.activeProfileId = profile.id;
    return profile;
  }

  add(fields) {
    const profile = this._ensureActiveProfile();
    const m = repair(Object.assign({ createdAt: Date.now() }, fields));
    profile.monitors.unshift(m);
    this.save();
    return m;
  }

  remove(id) {
    const profile = this.activeProfile();
    if (!profile) return false;
    const index = profile.monitors.findIndex((m) => m.id === id);
    if (index === -1) return false;
    profile.monitors.splice(index, 1);
    this.save();
    return true;
  }
}

module.exports = Store;
module.exports.repair = repair;
module.exports.normalizeSettings = normalizeSettings;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
