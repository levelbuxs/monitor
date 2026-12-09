const assert = require('node:assert');
const { addedText, addedItemsText, removedItemsText, changedItemsText, addedPartsText } = require('../src/changes');

// Text diffs still report inserted text for the simple additions preview.
const added = addedText('Price: $42\nIn stock', 'Price: $45\nIn stock');
assert.strictEqual(added, '$45', 'only the added price should be reported, got ' + JSON.stringify(added));
assert.strictEqual(addedText('', 'first snapshot'), 'first snapshot');

// new items are listed by name and price
const items = [
  { key: '/a', title: 'Widget A', price: '$45' },
  { key: '/e', title: 'Widget E', price: '$12' },
];
const previousItems = [{ key: '/a', title: 'Widget A', price: '$42' }];
assert.strictEqual(addedItemsText(previousItems, items), 'Widget E — $12');
assert.strictEqual(addedItemsText([], items), 'Widget A — $45\nWidget E — $12');
assert.strictEqual(addedItemsText(previousItems, null), '');

// removed products are explicit and include their last known price
const previousWithTwo = [
  { key: '/a', title: 'Widget A', price: '$42' },
  { key: '/b', title: 'Widget B', price: '$19' },
];
assert.strictEqual(removedItemsText(previousWithTwo, items), 'Removed: Widget B — $19');
assert.strictEqual(removedItemsText(previousWithTwo, []), 'Removed: Widget A — $42\nRemoved: Widget B — $19');
assert.strictEqual(removedItemsText([], items), '');

// a price change on an existing item names the item and the old price
assert.strictEqual(changedItemsText(previousItems, items), 'Widget A — $45 (was $42)');
assert.strictEqual(changedItemsText(items, items), '');
assert.strictEqual(changedItemsText([], items), '');

// labelled parts are attributed; unchanged parts stay quiet
const parts = [
  { label: 'Title', text: 'LEGO set' },
  { label: 'Price', text: 'Price: $45' },
];
const previousParts = [
  { label: 'Title', text: 'LEGO set' },
  { label: 'Price', text: 'Price: $42' },
];
assert.strictEqual(addedPartsText(previousParts, parts), 'Price: $45');
assert.strictEqual(addedPartsText(parts, parts), '');
assert.strictEqual(addedPartsText(null, parts), 'Title: LEGO set\nPrice: Price: $45');

// unlabelled parts are not attributed
assert.strictEqual(addedPartsText(previousParts, [{ text: 'a' }, { text: 'b' }]), '');

console.log('changes.test.js: all alert text checks passed');
