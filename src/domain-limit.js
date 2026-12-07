// Domain rate limiting for Driftwatch.
//
// Keeps the check loop from hammering a single host: at most
// maxConcurrentPerDomain checks per domain may run at the same time, and a
// domain must rest for minIntervalMs between checks. Disabled by default so
// existing behaviour is unchanged until a user opts in.
//
// Pure Node module: no Electron, no filesystem, no timers. Safe to unit test
// with plain `node`.

const DEFAULT_SETTINGS = {
  enabled: false,
  maxConcurrentPerDomain: 2,
  minIntervalMs: 30000,
};

const MIN_CONCURRENT = 1;
const MAX_CONCURRENT = 10;
const MIN_INTERVAL_MS = 0;
const MAX_INTERVAL_MS = 300000;

let settings = Object.assign({}, DEFAULT_SETTINGS);
// Per-domain state keyed by hostname: { activeCount: number, lastCheckAt: number | null }
const domains = new Map();

function clampConcurrent(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.maxConcurrentPerDomain;
  return Math.max(MIN_CONCURRENT, Math.min(MAX_CONCURRENT, n));
}

function clampIntervalMs(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.minIntervalMs;
  return Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, n));
}

function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const enabled = source.enabled !== undefined ? !!source.enabled : DEFAULT_SETTINGS.enabled;
  const maxConcurrentPerDomain = clampConcurrent(source.maxConcurrentPerDomain);
  const minIntervalMs = clampIntervalMs(source.minIntervalMs);
  return { enabled, maxConcurrentPerDomain, minIntervalMs };
}

function domainOf(url) {
  try {
    const parsed = new URL(String(url || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname.toLowerCase();
  } catch (_) {
    return null;
  }
}

function ensureDomain(domain) {
  if (!domains.has(domain)) {
    domains.set(domain, { activeCount: 0, lastCheckAt: null });
  }
  return domains.get(domain);
}

// Called once at startup with { domainRateLimit: {...} } from the store.
// A bare settings object is also accepted for convenience and unit tests.
// Invalid or missing settings fall back to the safe defaults.
function init(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const payload =
    source.domainRateLimit && typeof source.domainRateLimit === 'object' ? source.domainRateLimit : source;
  settings = normalizeSettings(payload);
  return settings;
}

function isEnabled() {
  return !!settings.enabled;
}

// Decide whether a check for this domain may start right now. When the module
// is disabled every URL is allowed immediately.
function canCheck(url) {
  const domain = domainOf(url);
  if (!domain || !isEnabled()) {
    return { allowed: true, waitMs: 0, reason: '' };
  }

  const entry = ensureDomain(domain);
  const now = Date.now();

  // Concurrent checks are the hard cap: queue the caller instead of starting
  // another overlapping fetch for the same host.
  if (entry.activeCount >= settings.maxConcurrentPerDomain) {
    return { allowed: false, waitMs: settings.minIntervalMs, reason: 'concurrent limit' };
  }

  // Space checks apart so a slow or flaky host is not polled back-to-back.
  if (entry.lastCheckAt !== null && now - entry.lastCheckAt < settings.minIntervalMs) {
    return {
      allowed: false,
      waitMs: settings.minIntervalMs - (now - entry.lastCheckAt),
      reason: 'interval limit',
    };
  }

  return { allowed: true, waitMs: 0, reason: '' };
}

// Called when a check for this domain begins: one more check in flight, and
// the interval clock restarts.
function recordStart(url) {
  const domain = domainOf(url);
  if (!domain) return;
  const entry = ensureDomain(domain);
  entry.activeCount += 1;
  entry.lastCheckAt = Date.now();
}

// Called when a check for this domain ends, successfully or not. activeCount
// never drops below zero so a missed or double end cannot corrupt state.
function recordEnd(url) {
  const domain = domainOf(url);
  if (!domain) return;
  const entry = ensureDomain(domain);
  entry.activeCount = Math.max(0, entry.activeCount - 1);
}

// A snapshot of per-domain state for diagnostics or the UI.
function getStats() {
  const stats = new Map();
  for (const [domain, entry] of domains) {
    stats.set(domain, { activeCount: entry.activeCount, lastCheckAt: entry.lastCheckAt });
  }
  return stats;
}

function getSettings() {
  return Object.assign({}, settings);
}

// Revalidate and persist new settings; invalid values clamp to safe bounds.
function setSettings(raw) {
  settings = normalizeSettings(raw);
  return settings;
}

module.exports = {
  init,
  isEnabled,
  canCheck,
  recordStart,
  recordEnd,
  getStats,
  getSettings,
  setSettings,
};
