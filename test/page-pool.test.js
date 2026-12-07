// Page pool tests. Plain Node where possible.
//
// BrowserWindow requires Electron, so window-level behaviour (acquire / release
// / showPage with a real window) is not exercised here. Instead this test
// verifies everything that runs without Electron: the init guard, the maxPages
// clamp, the defaults, and the getStats shape. Any code path that touches a
// BrowserWindow is guarded so it never throws under plain `node`.

const assert = require('node:assert');
const path = require('node:path');
const pool = require(path.join(__dirname, '..', 'src', 'page-pool.js'));

// --- Pure Node: configuration and clamping (no windows needed) ---

// Default maxPages is 3 before anything is initialized.
assert.strictEqual(pool.getMaxPages(), 3, 'default maxPages is 3');

// The pool is disabled before init() has run.
assert.strictEqual(pool.isEnabled(), false, 'pool is disabled before init');

// setMaxPages clamps into [1, 10] and returns the new effective max.
assert.strictEqual(pool.setMaxPages(0), 1, '0 clamps up to 1');
assert.strictEqual(pool.getMaxPages(), 1, 'maxPages stays 1 after clamping 0');
assert.strictEqual(pool.setMaxPages(11), 10, '11 clamps down to 10');
assert.strictEqual(pool.getMaxPages(), 10, 'maxPages stays 10 after clamping 11');
assert.strictEqual(pool.setMaxPages(5), 5, '5 stays 5');
assert.strictEqual(pool.getMaxPages(), 5, 'maxPages stays 5');
assert.strictEqual(pool.setMaxPages(-3), 1, 'negative clamps up to 1');
assert.strictEqual(pool.getMaxPages(), 1, 'maxPages stays 1 after clamping negative');
assert.strictEqual(pool.setMaxPages('not a number'), 3, 'NaN falls back to default 3');
assert.strictEqual(pool.getMaxPages(), 3, 'maxPages back to default 3 after NaN');
assert.strictEqual(pool.setMaxPages(3.7), 4, '3.7 rounds to 4');
assert.strictEqual(pool.getMaxPages(), 4, 'maxPages is 4 after rounding');

// Restore the default so later assertions are deterministic.
pool.setMaxPages(3);
assert.strictEqual(pool.getMaxPages(), 3, 'maxPages restored to 3');

// getStats returns the expected shape before init: all counts are numbers.
const before = pool.getStats();
assert.strictEqual(typeof before.maxPages, 'number', 'stats.maxPages is a number');
assert.strictEqual(typeof before.activePages, 'number', 'stats.activePages is a number');
assert.strictEqual(typeof before.idlePages, 'number', 'stats.idlePages is a number');
assert.strictEqual(typeof before.queued, 'number', 'stats.queued is a number');
assert.strictEqual(before.maxPages, 3, 'stats.maxPages is 3 before init');
assert.strictEqual(before.activePages, 0, 'no pages active before init');
assert.strictEqual(before.idlePages, 0, 'no pages idle before init');
assert.strictEqual(before.queued, 0, 'no one queued before init');

// init with no options uses the defaults and does not throw.
pool.init({});
assert.strictEqual(pool.getMaxPages(), 3, 'init({}) uses default maxPages 3');

const after = pool.getStats();
assert.strictEqual(after.maxPages, 3, 'stats.maxPages is 3 after init({})');
assert.strictEqual(typeof after.activePages, 'number', 'stats.activePages is a number after init');
assert.strictEqual(typeof after.idlePages, 'number', 'stats.idlePages is a number after init');
assert.strictEqual(typeof after.queued, 'number', 'stats.queued is a number after init');

// Everything from here on touches acquire(), which is async (it may wait if the
// pool is exhausted), so it runs inside an async function.
async function runAsyncTests() {
  // acquire() before init returns null (init guard) and never throws.
  assert.strictEqual(
    await pool.acquire('https://example.com/'),
    null,
    'acquire returns null before init'
  );

  // acquire() after init: either hands out a page (when Electron can create one)
  // or returns null (when it cannot). It never throws and never hangs.
  const acquired = await pool.acquire('https://example.com/');
  if (acquired) {
    assert.ok(acquired.page, 'acquired page exists');
    assert.strictEqual(typeof acquired.release, 'function', 'release is a function');
    pool.release(acquired.page);
  } else {
    assert.strictEqual(acquired, null, 'acquire returns null when no page available');
  }

  // release() is a safe no-op for values that are not pool pages and does not throw.
  pool.release(null);
  pool.release(undefined);
  pool.release({});

  // shutdown() is safe to call and leaves the pool uninitialized.
  pool.shutdown();
  assert.strictEqual(pool.isEnabled(), false, 'pool is disabled after shutdown');
  assert.strictEqual(
    await pool.acquire('https://example.com/'),
    null,
    'acquire returns null after shutdown'
  );

  // getStats shape is still valid after shutdown.
  const done = pool.getStats();
  assert.strictEqual(typeof done.maxPages, 'number', 'stats.maxPages is a number after shutdown');
  assert.strictEqual(typeof done.activePages, 'number', 'stats.activePages is a number after shutdown');
  assert.strictEqual(typeof done.idlePages, 'number', 'stats.idlePages is a number after shutdown');
  assert.strictEqual(typeof done.queued, 'number', 'stats.queued is a number after shutdown');
}

runAsyncTests().then(() => {
  console.log('page-pool: all tests passed');
}).catch((err) => {
  console.error('page-pool: test failed:', err);
  process.exit(1);
});
