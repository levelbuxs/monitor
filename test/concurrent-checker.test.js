// test/concurrent-checker.test.js
//
// Concurrent Checker tests. Plain Node, no Electron.
// Mocks the page pool and checkUrl so the module can be exercised without
// launching a browser.

const assert = require('node:assert');
const path = require('node:path');
const ConcurrentChecker = require(path.join(__dirname, '..', 'src', 'concurrent-checker.js'));
const monitor = require(path.join(__dirname, '..', 'src', 'monitor.js'));

// The real implementation, restored when the test finishes.
const realCheckUrl = monitor.checkUrl;
const realCheckUrlConcurrent = monitor.checkUrlConcurrent;

// A fake checkUrl so the test controls the returned result shape.
let checkUrlCalls = [];
function fakeCheckUrl(url, spec) {
  checkUrlCalls.push({ url, spec });
  return Promise.resolve({
    ok: true,
    url,
    title: 'Fake Page',
    text: 'fake extracted text',
    html: '<html><body>fake</body></html>',
  });
}

async function run() {
  try {
    // ------------------------------------------------------------------
    // 1. Concurrency clamps to [1, 10].
    // ------------------------------------------------------------------
    ConcurrentChecker.init({ acquire: () => ({}), release: () => {} });

    assert.strictEqual(
      ConcurrentChecker.getConcurrency(),
      3,
      'default concurrency is 3',
    );

    ConcurrentChecker.setConcurrency(0);
    assert.strictEqual(
      ConcurrentChecker.getConcurrency(),
      1,
      'concurrency 0 is clamped up to 1',
    );

    ConcurrentChecker.setConcurrency(11);
    assert.strictEqual(
      ConcurrentChecker.getConcurrency(),
      10,
      'concurrency 11 is clamped down to 10',
    );

    ConcurrentChecker.setConcurrency(5);
    assert.strictEqual(
      ConcurrentChecker.getConcurrency(),
      5,
      'concurrency 5 stays 5',
    );

    ConcurrentChecker.setConcurrency(-3);
    assert.strictEqual(
      ConcurrentChecker.getConcurrency(),
      1,
      'negative concurrency is clamped to 1',
    );

    ConcurrentChecker.setConcurrency('not-a-number');
    assert.strictEqual(
      ConcurrentChecker.getConcurrency(),
      1,
      'non-numeric concurrency falls back to 1 instead of NaN',
    );

    // ------------------------------------------------------------------
    // 2. isEnabled() reports a boolean.
    // ------------------------------------------------------------------
    assert.strictEqual(
      ConcurrentChecker.isEnabled(),
      true,
      'concurrent checking is enabled by default',
    );

    // ------------------------------------------------------------------
    // 3. getStats() shape on a fresh module.
    // ------------------------------------------------------------------
    const freshStats = ConcurrentChecker.getStats();
    assert.strictEqual(
      typeof freshStats.concurrentChecks,
      'number',
      'getStats: concurrentChecks is a number',
    );
    assert.strictEqual(
      typeof freshStats.totalChecks,
      'number',
      'getStats: totalChecks is a number',
    );
    assert.strictEqual(
      typeof freshStats.avgDurationMs,
      'number',
      'getStats: avgDurationMs is a number',
    );
    assert.strictEqual(
      freshStats.concurrentChecks,
      0,
      'getStats: no checks in flight yet',
    );
    assert.strictEqual(
      freshStats.totalChecks,
      0,
      'getStats: no checks started yet',
    );
    assert.strictEqual(
      freshStats.avgDurationMs,
      0,
      'getStats: avg duration is 0 with no checks',
    );

    // ------------------------------------------------------------------
    // 4. checkWithPool returns a result shape and does not release the
    //    pool page itself (the coordinator releases it).
    // ------------------------------------------------------------------
    monitor.checkUrlConcurrent = fakeCheckUrl;
    checkUrlCalls.length = 0;

    const pool = {
      acquired: null,
      released: false,
      acquire() {
        this.acquired = { id: 'pooled-page-1' };
        return this.acquired;
      },
      release() {
        this.released = true;
      },
    };
    ConcurrentChecker.init(pool);
    const page = pool.acquire();

    const result = await ConcurrentChecker.checkWithPool(
      'm1',
      'https://example.com/page',
      { selector: 'h1' },
      page,
    );

    assert.strictEqual(result.ok, true, 'checkWithPool: ok is true');
    assert.strictEqual(
      result.text,
      'fake extracted text',
      'checkWithPool: returns extracted text',
    );
    assert.strictEqual(
      result.title,
      'Fake Page',
      'checkWithPool: returns title',
    );
    assert.strictEqual(
      checkUrlCalls.length,
      1,
      'checkWithPool: called checkUrl exactly once',
    );
    assert.strictEqual(
      checkUrlCalls[0].url,
      'https://example.com/page',
      'checkWithPool: passed url to checkUrl',
    );
    // checkWithPool uses the page handed to it; it must not release it — the
    // coordinator owns release (called below).
    assert.strictEqual(
      pool.released,
      false,
      'checkWithPool: does not release the page itself',
    );
    pool.release(page);
    assert.strictEqual(
      pool.released,
      true,
      'coordinator: releases the page after checkWithPool returns',
    );

    // ------------------------------------------------------------------
    // 5. checkWithPool returns { ok: false, error } when checkUrl throws
    //    synchronously (never throws synchronously itself).
    // ------------------------------------------------------------------
    monitor.checkUrlConcurrent = () => { throw new Error('boom'); };
    const thrownResult = await ConcurrentChecker.checkWithPool(
      'm2',
      'https://example.com/page',
      {},
      {},
    );
    assert.strictEqual(
      thrownResult.ok,
      false,
      'thrown error: ok is false',
    );
    assert.strictEqual(
      thrownResult.error,
      'boom',
      'thrown error: error message is captured',
    );

    // ------------------------------------------------------------------
    // 6. checkWithPool returns { ok: false, error } when checkUrl rejects.
    // ------------------------------------------------------------------
    monitor.checkUrlConcurrent = () => Promise.reject(new Error('network down'));
    const rejectedResult = await ConcurrentChecker.checkWithPool(
      'm3',
      'https://example.com/page',
      {},
      {},
    );
    assert.strictEqual(
      rejectedResult.ok,
      false,
      'rejected error: ok is false',
    );
    assert.ok(
      rejectedResult.error,
      'rejected error: error message is present',
    );
    assert.strictEqual(
      rejectedResult.error,
      'network down',
      'rejected error: error message captured from rejection',
    );

    // ------------------------------------------------------------------
    // 7. Stats reflect the checks that ran.
    // ------------------------------------------------------------------
    const stats = ConcurrentChecker.getStats();
    assert.strictEqual(
      stats.totalChecks,
      3,
      'stats: totalChecks counts every checkWithPool call',
    );
    assert.strictEqual(
      stats.concurrentChecks,
      0,
      'stats: all checks finished, none in flight',
    );
    assert.ok(
      stats.avgDurationMs >= 0,
      'stats: avgDurationMs is non-negative',
    );

    console.log('concurrent-checker.test.js: all tests passed');
  } finally {
    // Restore the real checkUrl and leave the module in a clean state.
    monitor.checkUrl = realCheckUrl;
    monitor.checkUrlConcurrent = realCheckUrlConcurrent;
    ConcurrentChecker.init({ acquire: () => ({}), release: () => {} });
    ConcurrentChecker.setConcurrency(3);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

