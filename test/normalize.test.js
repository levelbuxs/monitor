const assert = require('node:assert');
const path = require('node:path');
const { normalizeText, hashText } = require(path.join(__dirname, '..', 'src', 'monitor.js'));

// 1. layout churn normalizes away
assert.strictEqual(normalizeText('  Price: $42 \n\n  In stock  '), 'Price: $42\nIn stock');

// 2. digits can be masked
assert.strictEqual(normalizeText('Price: $42', { ignoreNumbers: true }), 'Price: $#');

// 3. ignored phrases are removed (whole phrase, case-insensitive)
assert.strictEqual(
  normalizeText('Updated 2 minutes ago\nPrice: $42', { ignoreWords: ['2 minutes ago'] }),
  'Updated\nPrice: $42'
);
assert.strictEqual(normalizeText('IN STOCK now', { ignoreWords: ['in stock'] }), 'now');

// 4. regex characters in ignored words are treated literally
assert.strictEqual(normalizeText('a+b price', { ignoreWords: ['a+b'] }), 'price');

// 5. an ignored phrase tolerates extra whitespace in the page
assert.strictEqual(normalizeText('seen  3   min  ago', { ignoreWords: ['3 min ago'] }), 'seen');

// 6. a /pattern/ entry handles churn like a timestamp; hashes must match
const ignoreTimestamp = { ignoreWords: ['/\\d+ minutes? ago/'] };
const churnA = normalizeText('Updated 2 minutes ago\nPrice: $42', ignoreTimestamp);
const churnB = normalizeText('Updated 9 minutes ago\nPrice: $42', ignoreTimestamp);
assert.strictEqual(churnA, churnB, 'timestamp churn should normalize to the same text');
assert.strictEqual(hashText(churnA), hashText(churnB), 'ignored churn must not change the hash');

// 7. real changes still differ
const realChange = normalizeText('Updated 9 minutes ago\nPrice: $45', ignoreTimestamp);
assert.notStrictEqual(hashText(churnA), hashText(realChange));

// 8. several ignored entries at once, and harmless inputs
assert.strictEqual(
  normalizeText('Price $42\n3 watching\nFree shipping', { ignoreWords: ['watching', 'Free shipping'] }),
  'Price $42\n3'
);
assert.strictEqual(normalizeText('abc', { ignoreWords: [] }), 'abc');
assert.strictEqual(normalizeText('abc', { ignoreWords: ['   '] }), 'abc');
assert.strictEqual(normalizeText(null), '');
assert.strictEqual(normalizeText('x', { ignoreWords: 'not-an-array' }), 'x');

// 9. a broken pattern is ignored instead of throwing
assert.strictEqual(normalizeText('abc', { ignoreWords: ['/(/'] }), 'abc');

console.log('normalize.test.js: all normalization checks passed');
