'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function tightenDatabasePermissions(filename) {
  if (process.platform === 'win32' || filename === ':memory:') return;
  for (const candidate of [filename, filename + '-wal', filename + '-shm']) {
    try {
      fs.chmodSync(candidate, 0o600);
    } catch (error) {
      if (error && error.code === 'ENOENT') continue;
      throw new Error('Could not restrict permissions on the community database files: ' + (error.message || error));
    }
  }
}

// The database is intentionally separate from Driftwatch's local monitor JSON:
// hosted accounts and published products need a shared, transactional store.
function openDatabase(filename) {
  const fileBacked = filename !== ':memory:';
  // SQLite databases contain password hashes, session metadata, email addresses,
  // and private product drafts. New files and WAL sidecars must not be readable
  // by other host users. Restore the process umask immediately after init.
  const previousUmask = fileBacked && process.platform !== 'win32' ? process.umask(0o077) : null;
  let db = null;
  try {
    if (fileBacked) fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    db = new Database(filename);
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        email_key TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL,
        source_key TEXT NOT NULL,
        marketplace TEXT NOT NULL CHECK (marketplace = 'walmart'),
        title TEXT NOT NULL,
        price TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL DEFAULT 'USD',
        url TEXT NOT NULL,
        image_url TEXT NOT NULL DEFAULT '',
        keywords TEXT NOT NULL DEFAULT '',
        is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        deleted_at INTEGER,
        is_suppressed INTEGER NOT NULL DEFAULT 0 CHECK (is_suppressed IN (0, 1)),
        UNIQUE (user_id, source_id, marketplace, source_key)
      );
      CREATE INDEX IF NOT EXISTS products_public_updated_idx ON products(is_public, deleted_at, updated_at DESC);
      CREATE INDEX IF NOT EXISTS products_owner_idx ON products(user_id, deleted_at, updated_at DESC);
      CREATE INDEX IF NOT EXISTS products_source_idx ON products(user_id, source_id, marketplace, deleted_at);
      CREATE INDEX IF NOT EXISTS products_title_idx ON products(title);

      CREATE TABLE IF NOT EXISTS product_events (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        product_id TEXT,
        source_id TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('new', 'updated', 'removed', 'published', 'unpublished')),
        occurred_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS product_events_user_idx ON product_events(user_id, occurred_at DESC);
    `);
    // Keep upgrades idempotent for servers that started with the first schema.
    const productColumns = db.prepare('PRAGMA table_info(products)').all().map((column) => column.name);
    if (!productColumns.includes('is_suppressed')) {
      db.exec('ALTER TABLE products ADD COLUMN is_suppressed INTEGER NOT NULL DEFAULT 0 CHECK (is_suppressed IN (0, 1))');
    }
    tightenDatabasePermissions(filename);
    return db;
  } catch (error) {
    if (db) {
      try { db.close(); } catch (_) { /* keep the initialization error */ }
    }
    throw error;
  } finally {
    if (previousUmask !== null) process.umask(previousUmask);
  }
}

module.exports = { openDatabase };
