// History retention and storage-budget pruning.
//
// Shared by the main process (scheduled pruning and save) and any future
// renderer code that wants to reason about how long a monitor's versions live.
//
// Age windows live alongside the existing per-budget markup/snapshot trimming.
// A version is kept while its capture time falls inside the selected window;
// once it is outside it, its text stays (it is a historical copy) but its
// page archive and snapshot may be released to protect storage.

const DAY_MS = 24 * 60 * 60 * 1000;

// The most versions a single monitor may keep, regardless of age window.
// Older versions beyond this are dropped entirely.
const HISTORY_LIMIT = 1000;

// Default history window: one week. Users may switch to 14 or 30 days.
const HISTORY_DAYS_DEFAULT = 7;
const HISTORY_DAYS_OPTIONS = [7, 14, 30];

// Storage budgets, in bytes. These only release markup/snapshot payloads;
// versions are never deleted by them.
const MAX_STORED_HTML_BYTES = 25 * 1024 * 1024;
const MAX_STORED_SNAPSHOT_BYTES = 30 * 1024 * 1024;

// Normalize a retention setting to one of the allowed windows.
function normalizeHistoryDays(value, fallback = HISTORY_DAYS_DEFAULT) {
  const days = Number(value);
  if (Number.isFinite(days) && HISTORY_DAYS_OPTIONS.includes(days)) return days;
  const normalizedFallback = Number(fallback);
  return Number.isFinite(normalizedFallback) && HISTORY_DAYS_OPTIONS.includes(normalizedFallback)
    ? normalizedFallback
    : HISTORY_DAYS_DEFAULT;
}

// Return true if data changed, false if nothing was touched.
// Never touches monitor.current.
function pruneVersions(monitor, days, now = Date.now()) {
  const windowMs = normalizeHistoryDays(days) * DAY_MS;
  const cutoff = now - windowMs;

  // Drop versions outside the age window entirely. Versions without a usable
  // timestamp are treated as legacy and dropped too.
  const kept = monitor.versions.filter((version) => {
    const time = Number(version && version.at);
    return Number.isFinite(time) && time >= cutoff;
  });
  let changed = kept.length !== monitor.versions.length;
  monitor.versions = kept.slice(0, HISTORY_LIMIT);
  if (monitor.versions.length !== kept.length) changed = true;

  // Budget pass: release page archives and snapshots on older copies first,
  // keeping the newest ones no matter how large they are.
  let htmlBytes = monitor.current && monitor.current.html ? monitor.current.html.length : 0;
  let snapshotBytes = monitor.current && monitor.current.snapshot ? monitor.current.snapshot.length : 0;

  monitor.versions.forEach((version, index) => {
    if (version.html) {
      htmlBytes += version.html.length;
      if (htmlBytes > MAX_STORED_HTML_BYTES && index >= 9) {
        if (version.html) { version.html = ''; changed = true; }
      }
    }

    if (version.snapshot) {
      snapshotBytes += version.snapshot.length;
      if (snapshotBytes > MAX_STORED_SNAPSHOT_BYTES && index >= 2) {
        if (version.snapshot) { version.snapshot = ''; changed = true; }
      }
    }

    // Only the newest previous version is used to report what is new, so older
    // ones do not need to carry item/part payloads.
    if (index >= 1) {
      if (version.items) { version.items = null; changed = true; }
      if (version.parts) { version.parts = null; changed = true; }
    }
  });

  return changed;
}

module.exports = {
  DAY_MS,
  HISTORY_LIMIT,
  HISTORY_DAYS_DEFAULT,
  HISTORY_DAYS_OPTIONS,
  MAX_STORED_HTML_BYTES,
  MAX_STORED_SNAPSHOT_BYTES,
  normalizeHistoryDays,
  pruneVersions,
};
