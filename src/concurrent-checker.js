// src/concurrent-checker.js
//
// Concurrent Checker — Driftwatch v1.0.3.
//
// Runs monitor checks through a shared page pool. A single check is wrapped so
// that:
//   * it runs on a pooled page supplied by the caller (src/main.js owns the
//     pool and calls pagePool.acquire() before this function and
//     pagePool.release() after it, in a finally block — see the integration
//     notes below),
//   * checks that start in the same tick are staggered so they do not all hit
//     the network at once,
//   * every check's duration is tracked for stats,
//   * errors are caught and returned as { ok: false, error } instead of
//     throwing, so the coordinator's tick loop keeps running.
//
// The real page read is delegated to checkUrl() in src/monitor.js. That
// function manages its own hidden reader window, so checkWithPool() treats the
// pooled page as the browsing context for the check and delegates to
// checkUrl(url, spec).
//
// CommonJS, 2-space indent.

const path = require('node:path');

// checkUrl(url, spec) lives in src/monitor.js. We hold the module object and
// resolve checkUrl as a property at call time rather than copying the function
// reference. That lets a plain-Node test replace monitorModule.checkUrl with a
// fake without editing this file or using a mocking framework.
const monitorModule = require('./monitor.js');

// Default maximum number of checks allowed in flight at once.
const DEFAULT_CONCURRENCY = 3;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 10;

// Default delay (ms) between checks that start in the same tick. Spreading the
// network starts avoids a thundering herd against the same origin. Kept as a
// named constant so it stays configurable without magic numbers.
const DEFAULT_STAGGER_MS = 200;
const MIN_STAGGER_MS = 100;
const MAX_STAGGER_MS = 300;

// Injected by the coordinator via init(). Holds acquire()/release() for the
// shared page pool. checkWithPool() receives an already-acquired page, so this
// module does not acquire or release pages itself; the coordinator brackets the
// call with acquire() ... release() in main.js's tick loop.
let pagePool = null;

// Master on/off switch. No setter is part of the public interface, so it stays
// enabled by default; isEnabled() reports it.
let enabled = true;

// Maximum checks in flight at once, clamped to [1, 10].
let concurrency = DEFAULT_CONCURRENCY;

// Delay (ms) applied to checks that start in the same tick, clamped to
// [100, 300].
let staggerMs = DEFAULT_STAGGER_MS;

// Live statistics.
let activeChecks = 0;      // checks currently running -> getStats().concurrentChecks
let totalChecks = 0;       // total checks started -> getStats().totalChecks
let totalDurationMs = 0;   // sum of finished check durations -> avgDurationMs

// Timestamp (ms) of the most recent check start, used to stagger same-tick
// starts. 0 means no check has started yet.
let lastStartAt = 0;

function delay(ms) {
  // A promise-based sleep so a check can wait before starting without blocking
  // the event loop.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Shared shape for a check stopped by a profile switch. Cancellation is not a
// check failure, and callers can return before touching saved monitor data.
function cancelledCheckResult() {
  return { ok: false, cancelled: true, error: 'Check cancelled.' };
}

module.exports = {
  /**
   * Inject the page-pool instance. Called once by the coordinator (main.js)
   * before any checks run.
   *
   * @param {object} pool - object with acquire() and release() methods.
   */
  init(pagePool) {
    pagePool = pagePool && typeof pagePool === 'object' ? pagePool : null;
  },

  /**
   * Whether concurrent checking is enabled.
   *
   * @returns {boolean}
   */
  isEnabled() {
    return enabled;
  },

  /**
   * Master on/off switch for concurrent checking.
   *
   * When disabled, checkWithPool falls back to the original shared serialized
   * checkUrl and tick() will not dispatch more than one check at a time.
   * Defaults to enabled. When disabled, effective concurrency is 1.
   *
   * @param {boolean} value
   */
  setEnabled(value) {
    enabled = !!value;
  },

  /**
   * Run one check on a pooled page.
   *
   * The caller (main.js) must already have acquired `page` from the pool and
   * must release it in a finally block after this returns. This function wraps
   * checkUrl(url, spec), staggers the start, tracks duration, and never throws
   * synchronously: any error is returned as { ok: false, error }.
   *
   * @param {string} id - monitor id.
   * @param {string} url - page address to check.
   * @param {object} spec - extraction spec passed to checkUrl.
   * @param {object} page - pooled page acquired by the caller.
   * @param {object} cancelToken - optional token; `cancelled=true` + `cancel()`
   *   stops a check without converting cancellation into a monitor error.
   * @returns {Promise<{ok:boolean, error?:string, ...}>} the checkUrl result.
   */
  async checkWithPool(id, url, spec, page, cancelToken = null) {
    // Never throw synchronously: wrap the entire body so any failure — whether
    // a thrown exception or a rejected promise — becomes a result object the
    // coordinator can handle instead of an exception that would break the tick
    // loop.
    let startAt = 0;
    try {
      // Stagger checks that start in the same tick so they do not hit the
      // network simultaneously. Skipped when concurrent checking is disabled.
      if (cancelToken && cancelToken.cancelled) return cancelledCheckResult();

      if (enabled) await waitForStagger();
      if (cancelToken && cancelToken.cancelled) return cancelledCheckResult();

      const checkUrl = resolveCheckUrl();
      if (typeof checkUrl !== 'function') {
        // src/monitor.js could not be loaded (for example, Electron is not
        // available), so there is nothing to delegate to.
        return { ok: false, error: 'checkUrl is not available (src/monitor.js could not be loaded).' };
      }

      // Mark this check as in flight before it starts so concurrentChecks
      // reflects reality even for very fast checks, and count it for stats.
      activeChecks += 1;
      totalChecks += 1;
      startAt = Date.now();

      // Run the existing page read on the pooled page context. checkUrl manages
      // its own hidden reader window; the pooled page is the browsing context
      // the check runs within.
      const result = await checkUrl(String(url || ''), spec || {}, cancelToken);

      if (cancelToken && cancelToken.cancelled) return cancelledCheckResult();
      return result;
    } catch (err) {
      // Profile-switch cancellation returns a distinct non-error result; other
      // network / selector / timeout failures retain existing error behavior.
      if ((cancelToken && cancelToken.cancelled) || (err && err.cancelled)) return cancelledCheckResult();
      // Any error — network failure, bad selector, timeout — is caught and
      // returned as { ok: false, error } instead of being thrown.
      return {
        ok: false,
        error: err && err.message ? String(err.message) : String(err || 'Unknown error'),
      };
    } finally {
      // Always release the in-flight slot and record the duration, even when
      // the check failed, so stats stay accurate and concurrency accounting
      // never leaks a slot.
      if (activeChecks > 0) activeChecks -= 1;
      if (startAt > 0) {
        totalDurationMs += Date.now() - startAt;
      }
    }
  },

  /**
   * Snapshot of current stats.
   *
   * @returns {{concurrentChecks:number, totalChecks:number, avgDurationMs:number}}
   */
  getStats() {
    return {
      concurrentChecks: activeChecks,
      totalChecks,
      avgDurationMs: totalChecks > 0 ? Math.round(totalDurationMs / totalChecks) : 0,
    };
  },

  /**
   * Set the maximum concurrent checks, clamped to [1, 10]. Non-numeric input
   * falls back to the minimum instead of storing NaN.
   *
   * @param {number} n
   */
  setConcurrency(n) {
    const value = Number(n);
    concurrency = Number.isFinite(value)
      ? Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, value))
      : MIN_CONCURRENCY;
    // If concurrency is lowered below the currently active count we do not
    // abort running checks; the coordinator should not dispatch beyond the new
    // limit going forward.
  },

  /**
   * Get the current maximum concurrent checks.
   *
   * @returns {number}
   */
  getConcurrency() {
    return concurrency;
  },
};

/**
 * Delay the start of a check when another check started recently.
 *
 * When several monitors are due in the same tick, starting them all at once
 * creates a burst of network requests, often to the same origin. The first
 * check starts immediately and each following same-tick check starts roughly
 * staggerMs later, keeping individual delays inside the ~100-300ms window.
 *
 * @returns {Promise<void>}
 */
async function waitForStagger() {
  const now = Date.now();
  const sinceLast = lastStartAt === 0 ? DEFAULT_STAGGER_MS + 1 : now - lastStartAt;

  let delayMs = 0;
  if (sinceLast < staggerMs) {
    delayMs = staggerMs - sinceLast;
  }
  // Clamp the delay into the documented ~[100, 300]ms window so a long idle
  // gap cannot produce an absurdly large wait and a tiny gap never waits less
  // than the floor.
  if (delayMs < 0) delayMs = 0;
  if (delayMs > MAX_STAGGER_MS) delayMs = MAX_STAGGER_MS;

  // Claim the intended start time so the next check in the same tick staggers
  // after this one rather than after the (possibly earlier) call time.
  lastStartAt = now + delayMs;

  if (delayMs > 0) {
    await delay(delayMs);
  }
}

/**
 * Resolve checkUrl from the monitor module as a property at call time so a
 * test can swap in a fake implementation.
 *
 * @returns {Function|null}
 */
function resolveCheckUrl() {
  // When concurrent checking is enabled, prefer the per-check temporary-reader
  // variant (true concurrency); fall back to the shared serialized checkUrl.
  // When concurrent checking is disabled, use checkUrl (serialized queue) and
  // tick() restricts in-flight checks to one at a time.
  if (enabled && monitorModule && typeof monitorModule.checkUrlConcurrent === 'function') {
    return monitorModule.checkUrlConcurrent;
  }
  return monitorModule && typeof monitorModule.checkUrl === 'function' ? monitorModule.checkUrl : null;
}
