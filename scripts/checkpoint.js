#!/usr/bin/env node
// Save a runnable checkpoint for the current package version:
//   versions/Driftwatch-v<version>-source.zip   (source at the matching git tag)
//   releases/Driftwatch-v<version>-portable.exe (electron-builder portable build)
//   versions/index.json                          (checkpoint list and hashes)
//
// Run `npm run dist`, commit + tag the release, then run `npm run checkpoint`.

const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = String(pkg.version || '').trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('checkpoint: package.json has no valid semantic version.');
  process.exit(1);
}

const tag = 'v' + version;
const versionsDir = path.join(root, 'versions');
const releasesDir = path.join(root, 'releases');
fs.mkdirSync(versionsDir, { recursive: true });
fs.mkdirSync(releasesDir, { recursive: true });

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

let sourceFile = null;
try {
  execFileSync('git', ['rev-parse', '--verify', '--quiet', tag], { cwd: root, stdio: 'ignore' });
  sourceFile = path.join(versionsDir, 'Driftwatch-' + tag + '-source.zip');
  execFileSync('git', ['archive', '--format=zip', '--output=' + sourceFile, tag], {
    cwd: root,
    stdio: 'inherit',
  });
  console.log('checkpoint: source saved to ' + path.relative(root, sourceFile));
} catch (_) {
  console.warn('checkpoint: git tag ' + tag + ' does not exist yet; source archive skipped.');
  console.warn('checkpoint: commit and tag the release, then run npm run checkpoint again.');
}

const distDir = path.join(root, 'dist');
const preferred = path.join(distDir, 'Driftwatch-' + version + '-portable.exe');
let built = fs.existsSync(preferred) ? preferred : null;
if (!built && fs.existsSync(distDir)) {
  built =
    fs
      .readdirSync(distDir)
      .filter((name) => /\.exe$/i.test(name) && name.includes(version))
      .map((name) => path.join(distDir, name))
      .sort()[0] || null;
}

let releaseFile = null;
if (!built) {
  console.warn('checkpoint: no portable build found for ' + version + '. Run npm run dist first.');
} else {
  releaseFile = path.join(releasesDir, 'Driftwatch-' + tag + '-portable.exe');
  fs.copyFileSync(built, releaseFile);
  console.log('checkpoint: portable build saved to ' + path.relative(root, releaseFile));
}

const indexPath = path.join(versionsDir, 'index.json');
let entries = [];
try {
  const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  if (Array.isArray(parsed)) entries = parsed;
} catch (_) {
  /* first checkpoint */
}
entries = entries.filter((entry) => entry && entry.version !== version);
entries.push({
  version,
  tag,
  createdAt: new Date().toISOString(),
  source: sourceFile ? path.relative(root, sourceFile).replace(/\\/g, '/') : null,
  sourceSha256: sourceFile && fs.existsSync(sourceFile) ? sha256(sourceFile) : null,
  portable: releaseFile ? path.relative(root, releaseFile).replace(/\\/g, '/') : null,
  portableSha256: releaseFile && fs.existsSync(releaseFile) ? sha256(releaseFile) : null,
});
entries.sort((a, b) => String(a.version).localeCompare(String(b.version), undefined, { numeric: true }));
fs.writeFileSync(indexPath, JSON.stringify(entries, null, 2) + '\n', 'utf8');
console.log('checkpoint: recorded ' + version + ' in ' + path.relative(root, indexPath));
