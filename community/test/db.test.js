'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openDatabase } = require('../server/db');

test('the suppression-column database migration is safe for existing databases and repeatable', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-community-db-'));
  const filename = path.join(directory, 'community.sqlite');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const oldDatabase = new Database(filename);
  oldDatabase.exec(`
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_key TEXT NOT NULL,
      marketplace TEXT NOT NULL,
      title TEXT NOT NULL,
      price TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'USD',
      url TEXT NOT NULL,
      image_url TEXT NOT NULL DEFAULT '',
      keywords TEXT NOT NULL DEFAULT '',
      is_public INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      deleted_at INTEGER,
      UNIQUE (user_id, source_id, marketplace, source_key)
    );
  `);
  oldDatabase.close();

  const originalUmask = process.umask();
  let upgraded = openDatabase(filename);
  assert.equal(process.umask(), originalUmask, 'database initialization restores the process umask');
  if (process.platform !== 'win32') {
    for (const candidate of [filename, filename + '-wal', filename + '-shm']) {
      if (fs.existsSync(candidate)) {
        assert.equal(fs.statSync(candidate).mode & 0o777, 0o600, 'database and WAL files must be owner-readable only');
      }
    }
  }
  const columns = upgraded.prepare('PRAGMA table_info(products)').all();
  const suppression = columns.find((column) => column.name === 'is_suppressed');
  assert.ok(suppression, 'the new suppression field should be added to the previous schema');
  assert.equal(suppression.dflt_value, '0', 'existing and newly migrated rows remain unsuppressed by default');
  upgraded.close();

  upgraded = openDatabase(filename);
  assert.equal(upgraded.prepare('PRAGMA table_info(products)').all().filter((column) => column.name === 'is_suppressed').length, 1);
  upgraded.close();
});
