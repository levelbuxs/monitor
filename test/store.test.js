const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Store = require(path.join(__dirname, '..', 'src', 'store.js'));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-store-'));
const file = path.join(dir, 'monitors.json');

// 1. a missing file gives an empty store
const store = new Store(file);
assert.deepStrictEqual(store.all(), []);
assert.strictEqual(store.get('nope'), null);
assert.strictEqual(store.getSetting('historyDays', null), 7, 'history retention defaults to 7 days');

// 2. adding a monitor persists it and fills defaults
const added = store.add({ name: 'Tickets', url: 'https://example.com/tickets', selector: '#price', intervalSec: 60 });
assert.ok(added.id, 'monitor gets an id');
assert.strictEqual(added.status, 'pending');
assert.deepStrictEqual(added.versions, []);
assert.deepStrictEqual(added.conditions, { words: [], pattern: '', minAddedChars: 0 });
assert.strictEqual(added.sound, true);
assert.strictEqual(added.watchMode, 'page');
assert.strictEqual(added.shareWalmart, false, 'public product sharing defaults to off');
assert.deepStrictEqual(added.extraSelectors, []);
assert.deepStrictEqual(added.excludeSelectors, []);
assert.strictEqual(added.itemTitleSelector, '');
assert.strictEqual(added.itemPriceSelector, '');

// 3. reload from disk keeps data
const reloaded = new Store(file);
const loaded = reloaded.get(added.id);
assert.ok(loaded, 'monitor survives a reload');
assert.strictEqual(loaded.name, 'Tickets');
assert.strictEqual(loaded.selector, '#price');
assert.strictEqual(loaded.intervalSec, 60);

// 4. current content and versions round-trip
loaded.current = { hash: 'abc', text: 'Price: $42', at: 1700000000000 };
loaded.versions = [{ at: 1699999999000, hash: 'old', text: 'Price: $41' }];
loaded.changes = 1;
reloaded.save();

const again = new Store(file).get(added.id);
assert.strictEqual(again.current.text, 'Price: $42');
assert.strictEqual(again.versions.length, 1);
assert.strictEqual(again.changes, 1);

// 5. a corrupt primary file is preserved and the backup is recovered
const backupFile = file + '.bak';
fs.writeFileSync(file, '{ not json');
const recovered = new Store(file);
assert.ok(recovered.get(added.id), 'a valid backup should be recovered');
assert.strictEqual(recovered.get(added.id).current.text, 'Price: $42');
assert.ok(
  fs.readdirSync(dir).some((name) => name.startsWith('monitors.json.corrupt-')),
  'the unreadable primary must be preserved'
);

// Without a backup the app still starts empty instead of crashing.
fs.rmSync(backupFile, { force: true });
fs.writeFileSync(file, '{ not json');
const broken = new Store(file);
assert.deepStrictEqual(broken.all(), []);
assert.ok(
  fs.readdirSync(dir).filter((name) => name.startsWith('monitors.json.corrupt-')).length >= 2,
  'each unreadable primary is preserved'
);

// 6. removal works and is persisted
broken.add({ name: 'A', url: 'https://example.com', intervalSec: 300 });
assert.strictEqual(broken.all().length, 1);
const id = broken.all()[0].id;
assert.strictEqual(broken.remove(id), true);
assert.strictEqual(broken.remove(id), false);
assert.strictEqual(new Store(file).all().length, 0);

// 7. out-of-range intervals are clamped back to a sane default
const clamped = broken.add({ name: 'B', url: 'https://example.com', intervalSec: 3 });
assert.ok(clamped.intervalSec >= 10, 'interval below the minimum is repaired');

fs.rmSync(dir, { recursive: true, force: true });
console.log('store.test.js: all persistence checks passed');
