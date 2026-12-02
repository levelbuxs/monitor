const assert = require('node:assert');
const path = require('node:path');
const { diffWords, stats } = require(path.join(__dirname, '..', 'src', 'renderer', 'diff.js'));

function rebuilt(ops, kind) {
  return ops.filter((op) => op.t === kind || op.t === 'same').map((op) => op.v).join('');
}

// 1. identical text produces a single unchanged run
const same = diffWords('Price: $42 in stock', 'Price: $42 in stock');
assert.deepStrictEqual(same.filter((op) => op.t !== 'same'), [], 'identical text must have no changes');

// 2. a price change marks the removed and added digits
const changed = diffWords('Price: $42 in stock', 'Price: $45 in stock');
assert.ok(changed.some((op) => op.t === 'ins' && op.v.includes('45')), 'new price should be inserted');
assert.ok(changed.some((op) => op.t === 'del' && op.v.includes('42')), 'old price should be removed');
assert.strictEqual(rebuilt(changed, 'del'), 'Price: $42 in stock', 'removals rebuild the old text');
assert.strictEqual(rebuilt(changed, 'ins'), 'Price: $45 in stock', 'additions rebuild the new text');

// 3. whitespace-only differences still diff to something (normalization happens earlier)
const spacing = diffWords('a  b', 'a b');
assert.ok(spacing.some((op) => op.t === 'del') && spacing.some((op) => op.t === 'ins'));

// 4. appended words keep the common prefix intact
const appended = diffWords('In stock', 'In stock (3 left)');
assert.strictEqual(appended[0].t, 'same');
assert.strictEqual(appended[0].v, 'In stock');
assert.ok(appended.some((op) => op.t === 'ins' && op.v.includes('3 left')));

// 5. stats count characters added and removed
const counts = stats(changed);
assert.ok(counts.added > 0 && counts.removed > 0, 'stats should report both sides');

// 6. completely different text
const rebuilt2 = diffWords('Alpha beta', 'Gamma delta');
assert.strictEqual(rebuilt(rebuilt2, 'ins'), 'Gamma delta');
assert.strictEqual(rebuilt(rebuilt2, 'del'), 'Alpha beta');

// 7. long input does not explode (falls back to a coarse block diff)
const longBefore = 'word '.repeat(1200) + 'OLD';
const longAfter = 'word '.repeat(1200) + 'NEW';
const longOps = diffWords(longBefore, longAfter);
assert.ok(longOps.some((op) => op.t === 'ins' && op.v.includes('NEW')));

console.log('diff.test.js: all diff checks passed');
