// Checks the local image cache: remote <img> URLs are rewritten to the cache
// scheme, the bytes are stored once, and the custom protocol serves them.

const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-images-'));
app.setPath('userData', userData);

// Without a listener Electron quits as soon as the last test window closes,
// cutting the run short before its final assertions.
app.on('window-all-closed', () => {});

// A tiny cap so eviction can actually be exercised without 3000 files.
process.env.DRIFTWATCH_CACHE_MAX = '5';

const { registerImageProtocol, rewriteAndCache, cacheDir, pruneCache } = require(path.join(__dirname, '..', 'src', 'images.js'));

// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let hostHtml = '';

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/pic.png') || req.url.startsWith('/noext')) {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(PNG);
    return;
  }
  if (req.url.startsWith('/host')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(hostHtml);
    return;
  }
  res.writeHead(404);
  res.end('no');
});

const hardStop = setTimeout(() => {
  console.error('images-check.js: TIMED OUT');
  app.exit(1);
}, 60000);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFile(file, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return true;
    await delay(100);
  }
  return false;
}

async function run() {
  await app.whenReady();
  registerImageProtocol();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const remote = 'http://127.0.0.1:' + server.address().port + '/pic.png';

  const html = '<p>Product</p><img src="' + remote + '" alt="shot">';
  const cached = rewriteAndCache(html);

  const match = /driftwatch-img:\/\/img\/([0-9a-f]{40}\.png)/.exec(cached);
  assert.ok(match, 'remote image should be rewritten to the cache scheme: ' + cached);
  assert.ok(!cached.includes(remote), 'the remote URL should be replaced');
  assert.ok(cached.includes('alt="shot"'), 'other image attributes must survive');

  const name = match[1];
  const file = path.join(cacheDir(), name);
  assert.ok(await waitForFile(file), 'the image should be downloaded to the cache');
  const bytes = fs.readFileSync(file);
  assert.strictEqual(bytes.length, PNG.length, 'cached bytes should match the remote image');
  assert.ok(bytes.equals(PNG), 'cached image content should be identical');

  assert.ok(fs.existsSync(file + '.url'), 'a sidecar should remember the original URL');
  const sidecar = JSON.parse(fs.readFileSync(file + '.url', 'utf8'));
  assert.strictEqual(sidecar.url, remote, 'the sidecar should hold the remote URL');

  // A second snapshot reuses the cached file instead of fetching it again.
  const again = rewriteAndCache(html);
  assert.strictEqual(again, cached, 'the rewrite is stable for the same URL');

  // Lazy grids keep the real image in data-src behind a placeholder src.
  const lazyHtml = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="' + remote + '?lazy=1">';
  const lazyCached = rewriteAndCache(lazyHtml);
  const lazyMatch = /src="driftwatch-img:\/\/img\/([0-9a-f]{40}\.png)"/.exec(lazyCached);
  assert.ok(lazyMatch, 'the lazy data-src URL should be cached instead of the placeholder: ' + lazyCached);
  assert.ok(await waitForFile(path.join(cacheDir(), lazyMatch[1])), 'the lazy image should be downloaded');

  // Lazy loaders often put data-src before a placeholder src; only the real src
  // may change, or the placeholder stays and the cached image never shows.
  const lazyFirst = '<img data-src="' + remote + '?first=1" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
  const cachedFirst = rewriteAndCache(lazyFirst);
  assert.ok(!/data-src="driftwatch-img:/.test(cachedFirst), 'data-src must not be rewritten: ' + cachedFirst);
  assert.ok(
    / src="driftwatch-img:\/\/img\/[0-9a-f]{40}\.png"/.test(cachedFirst),
    'the placeholder src should point at the cached lazy URL: ' + cachedFirst
  );

  // Extensionless image URLs must still render: content type comes from bytes.
  const noext = 'http://127.0.0.1:' + server.address().port + '/noext';
  const noextCached = rewriteAndCache('<img src="' + noext + '">');
  const noextMatch = /driftwatch-img:\/\/img\/([0-9a-f]{40}\.img)/.exec(noextCached);
  assert.ok(noextMatch, 'extensionless images should get a cache entry: ' + noextCached);
  assert.ok(await waitForFile(path.join(cacheDir(), noextMatch[1])), 'the extensionless image should download');

  // The custom protocol actually serves the stored file to a renderer.
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  const page =
    'data:text/html,' +
    encodeURIComponent('<img id="img" src="driftwatch-img://img/' + name + '">');
  await win.loadURL(page);
  await delay(600);
  const loaded = await win.webContents.executeJavaScript(
    '(() => { const img = document.getElementById("img"); return img ? img.naturalWidth : -1; })()'
  );
  assert.strictEqual(loaded, 1, 'the cache protocol should serve the image (naturalWidth)');

  // The page copy renders inside a sandboxed iframe under the app's CSP, so the
  // scheme has to survive both. Mirrors src/renderer/index.html img-src.
  hostHtml =
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' data: https: driftwatch-img:; style-src \'unsafe-inline\'">' +
    '<iframe id="f" sandbox="allow-same-origin" srcdoc="&lt;img id=&#39;img&#39; src=&#39;driftwatch-img://img/' +
    name +
    '&#39;&gt;"></iframe>';

  const host = win;
  await host.loadURL('http://127.0.0.1:' + server.address().port + '/host');
  await delay(800);
  const inFrame = await host.webContents.executeJavaScript(
    '(() => { const f = document.getElementById("f"); const img = f && f.contentDocument && f.contentDocument.getElementById("img"); return img ? img.naturalWidth : -1; })()'
  );
  assert.strictEqual(inFrame, 1, 'a sandboxed page-copy iframe under the app CSP should load cached images');

  await host.loadURL(
    'data:text/html,' + encodeURIComponent('<img id="img" src="driftwatch-img://img/' + noextMatch[1] + '">')
  );
  await delay(700);
  const sniffedWidth = await host.webContents.executeJavaScript(
    '(() => { const img = document.getElementById("img"); return img ? img.naturalWidth : -1; })()'
  );
  assert.strictEqual(sniffedWidth, 1, 'an extensionless cached image should be served with a sniffed image type');

  // A version whose image never downloaded must fall back to the original URL
  // instead of showing a permanently broken image.
  fs.rmSync(file, { force: true });
  await host.webContents.session.clearCache();
  await host.loadURL('about:blank');
  await host.loadURL(
    'data:text/html,' + encodeURIComponent('<img id="img" src="driftwatch-img://img/' + name + '">')
  );
  await delay(1200);
  const fallbackWidth = await host.webContents.executeJavaScript(
    '(() => { const img = document.getElementById("img"); return img ? img.naturalWidth : -1; })()'
  );
  assert.strictEqual(fallbackWidth, 1, 'a missing cache file should fall back to the remembered URL');
  assert.ok(fs.existsSync(file), 'the fallback should cache the image for next time');
  host.destroy();

  // Eviction: over the cap, oldest files go first, down to 90% of the cap.
  const dir = cacheDir();
  for (let index = 0; index < 8; index++) {
    const dummy = path.join(dir, 'dummy' + index + '.png');
    fs.writeFileSync(dummy, PNG);
    const stamp = (Date.now() - (9000 - index * 500)) / 1000;
    fs.utimesSync(dummy, stamp, stamp);
  }
  const imageCount = () => fs.readdirSync(dir).filter((entry) => !entry.endsWith('.url')).length;
  assert.ok(imageCount() > 5, 'the test should start over the cap');
  await pruneCache();
  assert.ok(imageCount() <= 4, 'pruning should leave 90% of the cap, got ' + imageCount());
  assert.strictEqual(fs.existsSync(path.join(dir, 'dummy0.png')), false, 'the oldest file should be evicted first');
  assert.ok(fs.existsSync(file), 'the newest cached image should survive pruning');

  console.log('images-check.js: ALL IMAGE CACHE CHECKS PASSED');
  clearTimeout(hardStop);
  server.close();
  try {
    fs.rmSync(userData, { recursive: true, force: true });
  } catch (_) {
    /* Electron still holds a lock on the temp profile; the OS cleans it up */
  }
  app.exit(0);
}

run().catch((err) => {
  console.error('images-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
  clearTimeout(hardStop);
  try {
    server.close();
  } catch (_) {}
  app.exit(1);
});
