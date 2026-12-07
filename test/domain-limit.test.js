// Domain rate limiter tests. Plain Node, no Electron.

const assert = require('node:assert');
const path = require('node:path');
const limit = require(path.join(__dirname, '..', 'src', 'domain-limit.js'));

const example = 'https://example.com/page';
const other = 'https://other.example.com/page';

function fresh() {
  // Reset module state between scenarios.
  limit.init({ enabled: false, maxConcurrentPerDomain: 2, minIntervalMs: 30000 });
}

// 1. disabled always allows, whatever the domain or history.
fresh();
assert.deepStrictEqual(
  limit.canCheck(example),
  { allowed: true, waitMs: 0, reason: '' },
  'disabled: any URL is allowed immediately'
);
assert.strictEqual(limit.isEnabled(), false);
limit.init({ enabled: false });
assert.deepStrictEqual(
  limit.canCheck(example),
  { allowed: true, waitMs: 0, reason: '' },
  'disabled: explicit off is still allowed'
);

// 2. enabled blocks when the concurrent limit is reached.
fresh();
limit.init({ enabled: true, maxConcurrentPerDomain: 1, minIntervalMs: 0 });
limit.recordStart(example);
const blocked = limit.canCheck(example);
assert.strictEqual(blocked.allowed, false, 'concurrent limit: not allowed');
assert.strictEqual(blocked.reason, 'concurrent limit', 'concurrent limit reason');
assert.strictEqual(blocked.waitMs, 0, 'concurrent limit reports minIntervalMs wait (0)');
// A different domain is unaffected by the first domain's in-flight check.
assert.deepStrictEqual(
  limit.canCheck(other),
  { allowed: true, waitMs: 0, reason: '' },
  'concurrent limit: other domain still allowed'
);
limit.recordEnd(example);
assert.deepStrictEqual(
  limit.canCheck(example),
  { allowed: true, waitMs: 0, reason: '' },
  'concurrent limit: allowed again after recordEnd'
);

// 3. enabled blocks when the interval has not elapsed, and reports waitMs.
fresh();
limit.init({ enabled: true, maxConcurrentPerDomain: 5, minIntervalMs: 1000 });
limit.recordStart(example);
limit.recordEnd(example);
const intervalBlocked = limit.canCheck(example);
assert.strictEqual(intervalBlocked.allowed, false, 'interval limit: not allowed');
assert.strictEqual(intervalBlocked.reason, 'interval limit', 'interval limit reason');
assert.ok(intervalBlocked.waitMs > 0, 'interval limit: positive waitMs');
assert.ok(intervalBlocked.waitMs <= 1000, 'interval limit: waitMs not larger than minIntervalMs');

// 4. recordStart / recordEnd transitions allow checks again.
fresh();
limit.init({ enabled: true, maxConcurrentPerDomain: 1, minIntervalMs: 0 });
assert.deepStrictEqual(
  limit.canCheck(example),
  { allowed: true, waitMs: 0, reason: '' },
  'transitions: first check allowed'
);
limit.recordStart(example);
assert.strictEqual(limit.canCheck(example).allowed, false, 'transitions: blocked while in flight');
limit.recordEnd(example);
assert.strictEqual(limit.canCheck(example).allowed, true, 'transitions: allowed once the check ends');
// recordEnd below zero is clamped, never negative.
limit.recordEnd(example);
limit.recordEnd(example);
const stats = limit.getStats();
assert.ok(stats.get('example.com'), 'transitions: domain stats exist');
assert.strictEqual(stats.get('example.com').activeCount, 0, 'transitions: activeCount floored at 0');

// 5. invalid settings fall back to defaults safely.
fresh();
limit.init({});
assert.deepStrictEqual(limit.getSettings(), {
  enabled: false,
  maxConcurrentPerDomain: 2,
  minIntervalMs: 30000,
}, 'defaults: empty settings use defaults');
limit.init(null);
assert.deepStrictEqual(limit.getSettings(), {
  enabled: false,
  maxConcurrentPerDomain: 2,
  minIntervalMs: 30000,
}, 'defaults: null settings use defaults');
limit.init({
  enabled: true,
  maxConcurrentPerDomain: 999,
  minIntervalMs: -500,
  bogus: 'ignored',
});
const clamped = limit.getSettings();
assert.strictEqual(clamped.enabled, true, 'defaults: enabled passed through');
assert.strictEqual(clamped.maxConcurrentPerDomain, 10, 'defaults: concurrent clamped to 10');
assert.strictEqual(clamped.minIntervalMs, 0, 'defaults: interval clamped to 0');
limit.init({
  enabled: 'yes',
  maxConcurrentPerDomain: 'not a number',
  minIntervalMs: undefined,
});
const forgiving = limit.getSettings();
assert.strictEqual(forgiving.enabled, true, 'defaults: truthy string enabled');
assert.strictEqual(forgiving.maxConcurrentPerDomain, 2, 'defaults: NaN concurrent falls back');
assert.strictEqual(forgiving.minIntervalMs, 30000, 'defaults: undefined interval falls back');

// 6. getStats returns a per-domain map and getSettings is a copy.
// Use domains not touched by earlier scenarios so the count is deterministic.
fresh();
limit.init({ enabled: true, maxConcurrentPerDomain: 2, minIntervalMs: 30000 });
limit.recordStart('https://stats-one.example.net/x');
limit.recordStart('https://stats-two.example.net/y');
const allStats = limit.getStats();
assert.strictEqual(allStats.get('stats-one.example.net').activeCount, 1, 'stats: activeCount per domain');
assert.strictEqual(allStats.get('stats-two.example.net').activeCount, 1, 'stats: separate domain tracked');
assert.ok(allStats.get('stats-one.example.net').lastCheckAt <= Date.now(), 'stats: lastCheckAt recorded');
assert.ok(allStats.has('example.com'), 'stats: earlier domains are retained');
const settingsCopy = limit.getSettings();
settingsCopy.enabled = !settingsCopy.enabled;
assert.strictEqual(limit.isEnabled(), true, 'getSettings: returns a copy, not internal state');

console.log('domain-limit: all tests passed');
