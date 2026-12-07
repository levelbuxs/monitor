const assert = require('node:assert');
const path = require('node:path');
const History = require(path.join(__dirname, '..', 'src', 'history.js'));

const { DAY_MS, HISTORY_DAYS_DEFAULT, HISTORY_DAYS_OPTIONS, normalizeHistoryDays, pruneVersions } = History;

assert.strictEqual(HISTORY_DAYS_DEFAULT, 7);
assert.deepStrictEqual(HISTORY_DAYS_OPTIONS, [7, 14, 30]);
assert.strictEqual(normalizeHistoryDays(undefined), 7);
assert.strictEqual(normalizeHistoryDays('14'), 14);
assert.strictEqual(normalizeHistoryDays(30), 30);
assert.strictEqual(normalizeHistoryDays(5), 7);
assert.strictEqual(normalizeHistoryDays(5, 14), 14);
assert.strictEqual(normalizeHistoryDays('nope', '30'), 30);

const now = Date.UTC(2026, 0, 31, 12, 0, 0);
const day = DAY_MS;
const makeVersion = (daysAgo, extra) =>
  Object.assign(
    {
      at: now - daysAgo * day,
      hash: 'hash-' + daysAgo,
      text: 'version ' + daysAgo,
      html: '',
      snapshot: '',
      items: [{ key: daysAgo }],
      parts: [{ label: 'Part', text: 'text' }],
    },
    extra || {}
  );

// 7 days is the default: keep versions inside the window, drop older ones.
const seven = {
  current: { at: now, hash: 'current', text: 'current', html: '<p>now</p>', snapshot: '' },
  versions: [makeVersion(1), makeVersion(6), makeVersion(8), makeVersion(15), makeVersion(31)],
};
assert.strictEqual(pruneVersions(seven, 7, now), true);
assert.deepStrictEqual(
  seven.versions.map((version) => version.hash),
  ['hash-1', 'hash-6']
);
assert.strictEqual(seven.current.text, 'current', 'the current copy is never pruned');
assert.strictEqual(seven.versions[0].items.length, 1, 'the newest previous version keeps its item payload');
assert.strictEqual(seven.versions[1].items, null, 'older versions release item payloads');
assert.strictEqual(seven.versions[1].parts, null, 'older versions release part payloads');
assert.strictEqual(pruneVersions(seven, 7, now), false, 'pruning is idempotent');

// Switching to 14 or 30 days keeps more of the same stored history.
const fourteen = { versions: [makeVersion(1), makeVersion(8), makeVersion(13), makeVersion(20)] };
pruneVersions(fourteen, 14, now);
assert.deepStrictEqual(
  fourteen.versions.map((version) => version.hash),
  ['hash-1', 'hash-8', 'hash-13']
);
const thirty = { versions: [makeVersion(1), makeVersion(8), makeVersion(20), makeVersion(29), makeVersion(31)] };
pruneVersions(thirty, 30, now);
assert.deepStrictEqual(
  thirty.versions.map((version) => version.hash),
  ['hash-1', 'hash-8', 'hash-20', 'hash-29']
);

// Undated legacy entries are dropped rather than kept forever.
const legacy = { versions: [{ at: null, text: 'legacy' }, makeVersion(1), { text: 'no timestamp' }] };
pruneVersions(legacy, 7, now);
assert.deepStrictEqual(
  legacy.versions.map((version) => version.hash),
  ['hash-1']
);

// The markup budget is a second safety net for fast-changing pages: the newest
// copies keep their archive even when the window still has newer versions.
const heavy = { current: null, versions: [] };
for (let index = 0; index < 12; index += 1) {
  heavy.versions.push(makeVersion(0.01 * index, { html: 'x'.repeat(3 * 1024 * 1024), snapshot: '' }));
}
assert.strictEqual(pruneVersions(heavy, 7, now), true);
assert.strictEqual(heavy.versions.length, 12, 'the age window keeps every recent version');
assert.ok(heavy.versions.slice(0, 9).every((version) => version.html), 'the newest copies keep their markup');
assert.ok(heavy.versions.slice(9).every((version) => !version.html), 'older copies lose markup after the budget');

// Full-page snapshots have their own budget and keep the newest copies.
const snapshots = { current: null, versions: [] };
for (let index = 0; index < 6; index += 1) {
  snapshots.versions.push(makeVersion(0.01 * index, { html: '', snapshot: 's'.repeat(12 * 1024 * 1024) }));
}
pruneVersions(snapshots, 7, now);
assert.ok(snapshots.versions[0].snapshot, 'the newest snapshot is kept');
assert.ok(snapshots.versions[1].snapshot, 'the second snapshot is kept');
assert.ok(snapshots.versions.slice(2).every((version) => !version.snapshot), 'older snapshots are released');

console.log('history.test.js: retention and storage budget checks passed');
