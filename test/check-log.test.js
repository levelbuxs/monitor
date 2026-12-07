const assert = require('node:assert');
const path = require('node:path');
const CheckLog = require(path.join(__dirname, '..', 'src', 'check-log.js'));

const now = Date.now();

// Defaults: disabled, maxEntries 200.
CheckLog.init({ checkLog: { enabled: false, maxEntries: 200 } });
assert.strictEqual(CheckLog.isEnabled(), false, 'defaults to disabled');
assert.deepStrictEqual(CheckLog.getSettings(), { enabled: false, maxEntries: 200 });

// Disabled: log() does nothing and getLogs() returns [].
CheckLog.log({ id: 'ignored', monitorId: 'm1', url: 'https://example.com/', status: 'ok' });
assert.strictEqual(CheckLog.getLogs().length, 0, 'disabled log() does nothing');
assert.deepStrictEqual(CheckLog.getLogs(), [], 'getLogs() returns [] when disabled');

// Enabled: stores entries newest first.
CheckLog.init({ checkLog: { enabled: true, maxEntries: 200 } });
assert.strictEqual(CheckLog.isEnabled(), true);
CheckLog.log({
  id: 'a', monitorId: 'm1', monitorName: 'Example', url: 'https://example.com/',
  status: 'ok', startedAt: now - 100, finishedAt: now, durationMs: 100, bytes: 1234,
});
CheckLog.log({
  id: 'b', monitorId: 'm2', monitorName: 'Two', url: 'https://example.org/',
  status: 'error', startedAt: now - 50, finishedAt: now - 25, durationMs: 25, bytes: 0,
  error: 'connect timeout',
});
const logs = CheckLog.getLogs();
assert.strictEqual(logs.length, 2, 'stores both entries');
assert.strictEqual(logs[0].id, 'b', 'newest entry is first');
assert.strictEqual(logs[1].id, 'a', 'older entry is second');
assert.strictEqual(logs[0].monitorName, 'Two');
assert.strictEqual(logs[0].status, 'error');
assert.strictEqual(logs[0].error, 'connect timeout', 'error entries carry the message');
assert.strictEqual(logs[1].error, undefined, 'ok entries have no error field');
assert.strictEqual(logs[0].bytes, 0);
assert.strictEqual(logs[1].bytes, 1234);

// Ring buffer drops oldest when exceeding maxEntries (min valid maxEntries is 50).
CheckLog.init({ checkLog: { enabled: true, maxEntries: 50 } });
for (let index = 0; index < 55; index += 1) {
  CheckLog.log({ id: 'e' + index, monitorId: 'm', url: 'https://example.com/', status: 'ok', durationMs: 10 });
}
assert.strictEqual(CheckLog.getLogs().length, 50, 'ring buffer capped at maxEntries');
assert.deepStrictEqual(
  CheckLog.getLogs().map((entry) => entry.id).slice(0, 3),
  ['e54', 'e53', 'e52'],
  'newest entries are first'
);
assert.deepStrictEqual(
  CheckLog.getLogs().map((entry) => entry.id).slice(-3),
  ['e7', 'e6', 'e5'],
  'oldest entries dropped'
);

// getStats() computes ok/error counts and avg duration.
CheckLog.init({ checkLog: { enabled: true, maxEntries: 200 } });
CheckLog.log({ id: 's1', status: 'ok', durationMs: 100 });
CheckLog.log({ id: 's2', status: 'ok', durationMs: 200 });
CheckLog.log({ id: 's3', status: 'error', durationMs: 50 });
const stats = CheckLog.getStats();
assert.deepStrictEqual(stats, { total: 3, ok: 2, error: 1, avgDurationMs: 117 });

// clear() empties buffer.
CheckLog.clear();
assert.deepStrictEqual(CheckLog.getStats(), { total: 0, ok: 0, error: 0, avgDurationMs: 0 });
assert.deepStrictEqual(CheckLog.getLogs(), [], 'clear() empties buffer');

// setSettings clamps maxEntries to 50-1000 and trims the buffer.
CheckLog.init({ checkLog: { enabled: true, maxEntries: 50 } });
assert.deepStrictEqual(CheckLog.getSettings(), { enabled: true, maxEntries: 50 });
CheckLog.setSettings({ maxEntries: 9999 });
assert.strictEqual(CheckLog.getSettings().maxEntries, 1000, 'above max clamps to 1000');
CheckLog.setSettings({ maxEntries: 5 });
assert.strictEqual(CheckLog.getSettings().maxEntries, 50, 'below min clamps to 50');
CheckLog.setSettings({ enabled: false });
assert.strictEqual(CheckLog.isEnabled(), false);

console.log('check-log.test.js: all checks passed');
