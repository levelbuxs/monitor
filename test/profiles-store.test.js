const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Store = require('../src/store.js');

function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-profiles-'));
  return { dir, file: path.join(dir, name || 'monitors.json') };
}

// Fresh profile store: no profiles are invented until the user creates one.
{
  const { dir, file } = tempFile();
  const store = new Store(file);
  assert.deepStrictEqual(store.all(), []);
  assert.deepStrictEqual(store.listProfiles(), []);
  assert.strictEqual(store.activeProfileId(), null);
  assert.strictEqual(store.activeProfileName(), '');
  assert.strictEqual(store.activeProfile(), null);
  fs.rmSync(dir, { recursive: true, force: true });
}

// Creating profiles is named + trimmed + case-insensitively unique. Switching
// profiles never merges or moves monitors; inactive monitors remain untouched.
{
  const { dir, file } = tempFile();
  const store = new Store(file);
  const walmart = store.createProfile('  Walmart  ');
  assert.strictEqual(walmart.name, 'Walmart');
  assert.strictEqual(store.activeProfileId(), null, 'Store.createProfile itself does not choose scheduling policy');
  assert.throws(() => store.createProfile('walmart'), /already exists/i);
  assert.throws(() => store.createProfile('   '), /profile name/i);

  assert.strictEqual(store.setActiveProfile(walmart.id), true);
  const added = store.add({ name: 'Walmart price', url: 'https://www.walmart.com/example', intervalSec: 60 });
  assert.strictEqual(store.all().length, 1);

  const other = store.createProfile('Deals');
  assert.strictEqual(store.setActiveProfile(other.id), true);
  assert.deepStrictEqual(store.all(), []);
  store.add({ name: 'Deal', url: 'https://example.com/deal', intervalSec: 30 });

  assert.strictEqual(store.setActiveProfile(walmart.id), true);
  assert.strictEqual(store.all().length, 1);
  assert.strictEqual(store.all()[0].id, added.id);
  assert.strictEqual(store.get(added.id).name, 'Walmart price');

  const listed = store.listProfiles();
  assert.deepStrictEqual(listed.map((p) => p.name).sort(), ['Deals', 'Walmart']);
  assert.strictEqual(listed.find((p) => p.id === walmart.id).monitorCount, 1);
  assert.strictEqual(listed.find((p) => p.id === walmart.id).active, true);
  assert.strictEqual(listed.find((p) => p.id === other.id).monitorCount, 1);

  store.save(); // flush any in-memory changes without changing shape
  const fromDisk = new Store(file);
  assert.strictEqual(fromDisk.listProfiles().length, 2);
  assert.strictEqual(fromDisk.activeProfileId(), walmart.id);
  assert.strictEqual(fromDisk.activeProfileName(), 'Walmart');
  assert.strictEqual(fromDisk.get(added.id).name, 'Walmart price');
  assert.strictEqual(fromDisk.allProfiles().find((p) => p.id === other.id).monitors.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
}

// A removed monitor only leaves the active profile; inactive profiles are safe.
{
  const { dir, file } = tempFile();
  const store = new Store(file);
  const a = store.createProfile('A');
  store.setActiveProfile(a.id);
  const monitor = store.add({ name: 'A', url: 'https://a.example' });
  const b = store.createProfile('B');
  store.setActiveProfile(b.id);
  assert.strictEqual(store.remove(monitor.id), false);
  assert.strictEqual(store.allProfiles().find((p) => p.id === a.id).monitors.length, 1);
  store.setActiveProfile(a.id);
  assert.strictEqual(store.remove(monitor.id), true);
  fs.rmSync(dir, { recursive: true, force: true });
}

// Unchanged saves avoid rewriting monitors.json and refreshing `.bak`; this is
// a safe optimization for routine checks / renderer saves that made no edits.
{
  const { dir, file } = tempFile();
  const store = new Store(file);
  const profile = store.createProfile('Quiet');
  store.setActiveProfile(profile.id);
  store.add({ name: 'Unchanged', url: 'https://example.com' });
  store.save();
  const backupFile = file + '.bak';
  assert.ok(fs.existsSync(backupFile));
  fs.writeFileSync(backupFile, 'backup sentinel', 'utf8');
  store.save();
  assert.strictEqual(fs.readFileSync(backupFile, 'utf8'), 'backup sentinel');
  fs.rmSync(dir, { recursive: true, force: true });
}

// Legacy v1.0.3 flat monitors migrate losslessly into one active Default
// profile. App-wide settings remain app-wide; per-monitor fields remain intact.
{
  const { dir, file } = tempFile();
  const monitor = {
    id: 'legacy-1',
    name: 'Legacy',
    url: 'https://example.com/legacy',
    selector: '#price',
    paused: true,
    nextCheckAt: null,
    lastCheckAt: 1234,
    checkCount: 9,
    current: { hash: 'h', text: 'hello', at: 1 },
    versions: [{ hash: 'old', text: 'old', at: 0 }],
    createdAt: 1,
    intervalSec: 60,
  };
  fs.writeFileSync(file, JSON.stringify({ version: 1, monitors: [monitor], settings: { pausedAll: true, historyDays: 14, notifySound: false } }), 'utf8');

  const store = new Store(file);
  assert.strictEqual(store.listProfiles().length, 1);
  assert.strictEqual(store.activeProfileName(), 'Default');
  assert.strictEqual(store.activeProfileId(), store.listProfiles()[0].id);
  assert.strictEqual(store.get('legacy-1').name, 'Legacy');
  assert.strictEqual(store.get('legacy-1').paused, true);
  assert.strictEqual(store.get('legacy-1').current.text, 'hello');
  assert.strictEqual(store.getSetting('pausedAll'), true);
  assert.strictEqual(store.getSetting('historyDays'), 14);
  assert.strictEqual(store.getSetting('notifySound'), false);
  store.save();
  assert.ok(fs.existsSync(file + '.pre-profiles-v1.0.4'), 'legacy source is backed up before profile rewrite');
  fs.rmSync(dir, { recursive: true, force: true });
}

// An existing empty legacy store migrates to one empty Default profile; app
// settings are preserved. A completely fresh store above starts profile-less.
{
  const { dir, file } = tempFile();
  fs.writeFileSync(file, JSON.stringify({ version: 1, monitors: [], settings: { historyDays: 30 } }), 'utf8');
  const store = new Store(file);
  assert.strictEqual(store.listProfiles().length, 1, 'an existing empty v1.0.3 store migrates to an empty Default profile');
  assert.deepStrictEqual(store.all(), []);
  assert.strictEqual(store.getSetting('historyDays'), 30);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('profiles-store.test.js: all checks passed');
