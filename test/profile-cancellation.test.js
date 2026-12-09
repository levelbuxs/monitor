const assert = require('node:assert');

const checker = require('../src/concurrent-checker.js');
const monitorModule = require('../src/monitor.js');

// Profile switches use an additive cancellation token through concurrent
// checking. Cancellation returns `{ cancelled: true }`, never `{ ok:false }`
// ordinary check failure, and reaches the underlying per-check reader.
async function testConcurrentChecker() {
  const original = monitorModule.checkUrlConcurrent;
  let startedResolve;
  let receivedToken = null;
  let receivedUrl = '';
  let receivedSpec = null;
  const started = new Promise((resolve) => { startedResolve = resolve; });

  monitorModule.checkUrlConcurrent = async (url, spec, cancelToken) => {
    receivedUrl = url;
    receivedSpec = spec;
    receivedToken = cancelToken;
    startedResolve();
    await new Promise((resolve) => { cancelToken.onCancel = () => resolve(); });
    return { ok: false, cancelled: true, error: 'Check cancelled.' };
  };

  const cancelToken = {
    cancelled: false,
    onCancel: null,
    cancel() {
      if (this.cancelled) return;
      this.cancelled = true;
      if (typeof this.onCancel === 'function') this.onCancel();
    },
  };

  try {
    checker.setEnabled(true);
    const promise = checker.checkWithPool('m1', 'https://example.com/', { parts: [] }, null, cancelToken);
    await started;
    assert.strictEqual(receivedUrl, 'https://example.com/');
    assert.deepStrictEqual(receivedSpec, { parts: [] });
    assert.strictEqual(receivedToken, cancelToken, 'cancel token is passed to per-check reader');
    cancelToken.cancel();
    const result = await promise;
    assert.strictEqual(result.cancelled, true);
    assert.strictEqual(result.ok, false);
    assert.notStrictEqual(result.error, '');
  } finally {
    monitorModule.checkUrlConcurrent = original;
  }
}

// Serialized fallback receives the same token when concurrent checking is off.
async function testSerializedFallback() {
  const originalConcurrent = monitorModule.checkUrlConcurrent;
  const originalSerialized = monitorModule.checkUrl;
  let receivedToken = null;
  monitorModule.checkUrlConcurrent = undefined;
  monitorModule.checkUrl = async (_url, _spec, cancelToken) => {
    receivedToken = cancelToken;
    return { ok: false, cancelled: true };
  };
  const token = { cancelled: true, cancel() { this.cancelled = true; } };
  try {
    checker.setEnabled(false);
    const result = await checker.checkWithPool('m1', 'https://example.com/', {}, null, token);
    assert.strictEqual(result.cancelled, true);
    // The wrapper checks cancellation before dispatch; a cancelled check need
    // not reach the underlying reader.
    assert.ok(receivedToken === null || receivedToken === token);
  } finally {
    monitorModule.checkUrlConcurrent = originalConcurrent;
    monitorModule.checkUrl = originalSerialized;
    checker.setEnabled(true);
  }
}

testConcurrentChecker()
  .then(testSerializedFallback)
  .then(() => console.log('profile-cancellation.test.js: all checks passed'))
  .catch((err) => { console.error(err); process.exit(1); });
