// Loads secrets from .env files in the app folder, so the packaged app and the
// plain `node` test script read the same file without a dependency.
//
// Real values are never overwritten by a file, and a key that is already set
// somewhere is left alone. Supported lines: KEY=value, KEY="value", KEY='value',
// with # comments. Lines without an "=" are skipped.

const fs = require('node:fs');
const path = require('node:path');

const FILES = ['.env.local', '.env'];

let loaded = false;

function parse(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function loadEnv(dir) {
  const base = dir || path.join(__dirname, '..');
  // Once per process is enough; the app and the test script both call this.
  if (loaded) return;
  loaded = true;

  for (const name of FILES) {
    let text;
    try {
      text = fs.readFileSync(path.join(base, name), 'utf8');
    } catch (_) {
      continue;
    }
    const values = parse(text);
    for (const key of Object.keys(values)) {
      if (!process.env[key]) process.env[key] = values[key];
    }
  }
}

module.exports = { loadEnv, parse };
