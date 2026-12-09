// Pure helpers for Driftwatch v1.0.4 profiles.
//
// A profile owns a separate monitor list. Switching profiles does not reset a
// monitor: scheduling timestamps are frozen while a profile is inactive, and
// checks cancelled by a switch restart with a fresh full interval on return.
// All functions mutate only the profile passed in, so callers can persist the
// result with the normal coalesced Store.save() path.

const MAX_PROFILE_NAME_LENGTH = 80;
const DEFAULT_INTERVAL_SEC = 300;
const MIN_INTERVAL_SEC = 10;
const MAX_INTERVAL_SEC = 30 * 24 * 60 * 60;

// Trim user input without changing any inner spacing. Profile matching is
// case-insensitive so "Walmart" and "walmart" cannot both exist.
function normalizeProfileName(value) {
  return String(value == null ? '' : value).trim();
}

// Case-insensitive name match used by both validation and renderer picking.
function profileNameMatches(profile, name) {
  const left = normalizeProfileName(profile && profile.name).toLowerCase();
  const right = normalizeProfileName(name).toLowerCase();
  return !!left && left === right;
}

// Validate a proposed profile name against existing profile records or names.
function validateProfileName(value, existing = []) {
  const name = normalizeProfileName(value);
  if (!name) return { ok: false, name, error: 'Enter a profile name.' };
  if (name.length > MAX_PROFILE_NAME_LENGTH) {
    return { ok: false, name, error: 'Profile name must be ' + MAX_PROFILE_NAME_LENGTH + ' characters or fewer.' };
  }

  const duplicate = (existing || []).some((entry) => {
    if (entry && typeof entry === 'object') return profileNameMatches(entry, name);
    return normalizeProfileName(entry).toLowerCase() === name.toLowerCase();
  });
  if (duplicate) return { ok: false, name, error: 'A profile with that name already exists.' };
  return { ok: true, name, error: '' };
}

// Freeze scheduling at `now`. Per-monitor `paused` flags are independent of
// profile-level inactivity and are deliberately left untouched. Cancelled
// in-flight check ids are remembered separately for fresh-interval-on-return.
function pauseProfileSchedule(profile, now = Date.now(), cancelledMonitorIds = []) {
  if (!profile) return profile;
  profile.inactiveAt = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  profile.cancelledMonitorIds = Array.from(new Set((cancelledMonitorIds || []).map(String)));
  return profile;
}

// Resume scheduling at `now`, preserving how much time remained at leave.
// `nextCheckAt` itself is left unchanged while inactive; returning shifts it by
// only the time actually spent in another profile, never by scheduled checks
// that could not run. Checks cancelled at switch time get a full fresh interval.
function resumeProfileSchedule(profile, now = Date.now()) {
  if (!profile) return profile;
  const returnAt = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const inactiveAtRaw = profile.inactiveAt === null || profile.inactiveAt === undefined || profile.inactiveAt === ''
    ? NaN
    : Number(profile.inactiveAt);
  const inactiveAt = Number.isFinite(inactiveAtRaw) ? inactiveAtRaw : returnAt;
  const cancelled = new Set(Array.isArray(profile.cancelledMonitorIds) ? profile.cancelledMonitorIds.map(String) : []);
  const monitors = Array.isArray(profile.monitors) ? profile.monitors : [];

  for (const monitor of monitors) {
    if (!monitor) continue;
    if (monitor.paused) {
      monitor.nextCheckAt = null;
      continue;
    }

    const id = String(monitor.id || '');
    if (cancelled.has(id)) {
      monitor.nextCheckAt = returnAt + intervalMs(monitor.intervalSec);
      continue;
    }

    if (monitor.nextCheckAt === null || monitor.nextCheckAt === undefined || monitor.nextCheckAt === '') continue;
    const nextCheckAt = Number(monitor.nextCheckAt);
    if (!Number.isFinite(nextCheckAt)) {
      monitor.nextCheckAt = returnAt;
      continue;
    }

    const remainingAtLeave = Math.max(0, nextCheckAt - inactiveAt);
    // `remainingAtLeave` handles overdue monitors without catching up and
    // avoids shifting monitors by time spent elsewhere when they weren't due.
    monitor.nextCheckAt = returnAt + remainingAtLeave;
  }

  profile.inactiveAt = null;
  profile.cancelledMonitorIds = [];
  return profile;
}

// Clamp per-monitor schedules to Driftwatch's existing interval bounds.
function intervalMs(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL_SEC * 1000;
  return Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, n)) * 1000;
}

module.exports = {
  MAX_PROFILE_NAME_LENGTH,
  normalizeProfileName,
  validateProfileName,
  profileNameMatches,
  pauseProfileSchedule,
  resumeProfileSchedule,
};
