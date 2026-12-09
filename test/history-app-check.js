// Boots the real main process and the real renderer (no stub preload) to check
// the snapshot-first history: the page iframe, its clickable links through the
// system browser, arrow navigation between copies, and full markup retention.

const { app, BrowserWindow, shell } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-history-'));
app.setPath('userData', userData);

// The page server is opened before main.js so the startup check can reach it.
// A per-process port keeps parallel test runs from colliding.
const port = 39000 + (process.pid % 1000);
const pageUrl = 'http://127.0.0.1:' + port + '/';
const pageState = { price: '$42' };
const renderPage = () =>
  '<!doctype html><html><head><style>#price { color: rgb(7, 8, 9); }</style>' +
  '<script>window.__archivedScriptRan = true;</script></head><body>' +
  '<p id="price">Price: ' +
  pageState.price +
  '</p>' +
  '<a id="go" href="/landing">Landing</a>' +
  '</body></html>';
const server = http.createServer((req, res) => {
  if (req.url === '/landing') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><h1>Landing</h1></body></html>');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(renderPage());
});
server.on('error', (err) => {
  console.error('history-app-check.js: page server failed -> ' + err.message);
  app.exit(1);
});
server.listen(port, '127.0.0.1');

// Capture the URLs the app sends to the system browser. This must happen before
// main.js destructures `shell`.
const opened = [];
let shellPatched = false;
try {
  shell.openExternal = async (url) => {
    opened.push(String(url));
  };
  shellPatched = true;
} catch (err) {
  shellPatched = false;
}

// Twelve archived copies, all with their markup, plus a live page that differs
// so the startup check creates the current copy without discarding history.
const now = Date.now();
const seededVersions = [];
for (let i = 0; i < 12; i += 1) {
  seededVersions.push({
    at: now - (i + 1) * 60000,
    hash: 'seed-hash-' + i,
    text: 'Price: $' + (41 - i) + '\nLanding',
    html: '<div><p id="price">Price: $' + (41 - i) + '</p><a href="/landing">Landing</a></div>',
  });
}

const dataFile = path.join(userData, 'monitors.json');
fs.writeFileSync(
  dataFile,
  JSON.stringify({
    settings: { pausedAll: false },
    monitors: [
      {
        id: 'snap',
        name: 'Snapshot monitor',
        url: pageUrl,
        selector: 'body',
        intervalSec: 3600,
        paused: false,
        notify: false,
        sound: false,
        ignoreNumbers: false,
        ignoreWords: [],
        conditions: { words: [], pattern: '', minAddedChars: 0 },
        status: 'ok',
        changes: 0,
        checkCount: 0,
        current: null,
        versions: seededVersions,
      },
    ],
  })
);

require(path.join(__dirname, '..', 'src', 'main.js'));

const hardStop = setTimeout(() => {
  console.error('history-app-check.js: TIMED OUT');
  app.exit(1);
}, 60000);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function step(name) {
  console.log('history-app-check step: ' + name);
}

function readMonitor() {
  const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  if (Array.isArray(parsed.monitors)) return parsed.monitors.find((m) => m.id === 'snap');
  const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
  const active = profiles.find((profile) => profile.id === parsed.activeProfileId) || profiles[0];
  return active && Array.isArray(active.monitors) ? active.monitors.find((m) => m.id === 'snap') : null;
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await delay(200);
  }
  throw new Error('timed out waiting for ' + label);
}

async function evaluate(win, expression) {
  return win.webContents.executeJavaScript(expression, true);
}

async function clickHistory(win) {
  return evaluate(
    win,
    `(() => {
      const row = Array.from(document.querySelectorAll('.row')).find(
        (node) => node.textContent.includes('Snapshot monitor')
      );
      if (!row) return false;
      const link = Array.from(row.querySelectorAll('.row-actions .link-btn')).find(
        (node) => /history/i.test(node.textContent)
      );
      if (!link) return false;
      link.click();
      return true;
    })()`
  );
}


app.whenReady().then(async () => {
  try {
    await waitFor(() => readMonitor().current, 12000, 'the startup snapshot');
    assert.ok(readMonitor().current.html, 'the startup check should store markup, not just text');
    step('startup snapshot captured');

    // getAllWindows() also returns the hidden page-reader window used by
    // checks, so find the app window by the renderer it loaded.
    const win = await waitFor(
      () =>
        BrowserWindow.getAllWindows().find((candidate) =>
          /renderer[\\/]index\.html/.test(candidate.webContents.getURL())
        ),
      8000,
      'the app window'
    );
    assert.ok(win, 'the main window should exist');
    win.webContents.on('console-message', (...args) => {
      const details = args[1] && typeof args[1] === 'object' ? args[1] : null;
      const message = details ? details.message : args[2];
      const level = details ? details.level : args[1];
      if (level === 'error' || level === 3) console.error('renderer console: ' + message);
    });
    win.webContents.on('render-process-gone', (_event, details) => console.error('renderer gone: ' + JSON.stringify(details)));
    await delay(1000);
    await waitFor(() => evaluate(win, "document.querySelectorAll('.row').length > 0"), 8000, 'the watchlist');

    assert.strictEqual(await clickHistory(win), true, 'the row should offer History');
    await waitFor(() => evaluate(win, "!!document.querySelector('.history-modal')"), 5000, 'the history modal');
    await delay(500);

    const snapshot = await evaluate(
      win,
      `(() => {
        const modal = document.querySelector('.history-modal');
        const frame = modal.querySelector('iframe.page-copy');
        return {
          activeTab: (modal.querySelector('.view-tabs .tab.is-active') || {}).textContent || '',
          sandbox: frame ? frame.getAttribute('sandbox') || '' : '',
          srcdoc: frame ? frame.srcdoc || '' : '',
          position: (modal.querySelector('.snap-position') || {}).textContent || '',
          frameHeight: frame ? frame.getBoundingClientRect().height : 0,
          olderButtons: modal.querySelectorAll('.snap-nav .snap-btn').length,
        };
      })()`
    );

    assert.strictEqual(snapshot.activeTab, 'Snapshot', 'history should open on the Snapshot tab');
    assert.ok(/allow-popups/.test(snapshot.sandbox), 'the snapshot must allow links to open: ' + snapshot.sandbox);
    assert.ok(
      /allow-same-origin/.test(snapshot.sandbox),
      'the snapshot needs same-origin so keyboard navigation can reach it: ' + snapshot.sandbox
    );
    assert.ok(
      snapshot.srcdoc.includes('<base href="' + pageUrl + '" target="_blank">'),
      'the snapshot needs the page base URL and a blank target'
    );
    const textOf = (markup) => String(markup || '').replace(/<[^>]+>/g, '');
    assert.ok(textOf(snapshot.srcdoc).includes('Price: $42'), 'the snapshot should show the page text');
    assert.ok(/1 of 13/.test(snapshot.position.trim()), 'thirteen copies should be listed: ' + snapshot.position);
    assert.strictEqual(snapshot.olderButtons, 2, 'prev/next snapshot buttons should exist');
    assert.ok(snapshot.frameHeight > 300, 'the snapshot frame should be tall enough to read and scroll');
    // The rail must consult the hydrated archives, not the lightweight state
    // projection, before calling saved copies text-only.
    await waitFor(
      () => evaluate(win, "!document.querySelector('.history-modal .version-textonly') && !document.querySelector('.history-modal .rail-note')"),
      5000,
      'hydrated snapshot rail labels'
    );
    const railLabels = await evaluate(
      win,
      "({ textOnly: document.querySelectorAll('.history-modal .version-textonly').length, note: !!document.querySelector('.history-modal .rail-note') })"
    );
    assert.strictEqual(railLabels.textOnly, 0, 'hydrated copies must not stay labelled text-only');
    assert.strictEqual(railLabels.note, false, 'no false text-only note after archives hydrate');
    step('snapshot view and rail rendered');

    // Click a real anchor inside the snapshot; its target="_blank" must reach
    // the main window's window-open handler and the system browser.
    assert.ok(
      snapshot.srcdoc.includes('<a id="go" href="/landing" target="_blank">'),
      'the stored anchor should be in the snapshot and open outside the app'
    );
    await waitFor(
      () =>
        evaluate(
          win,
          "(() => { const f = document.querySelector('.history-modal iframe.page-copy'); try { return !!(f && f.contentDocument && f.contentDocument.getElementById('go')); } catch (error) { return false; } })()"
        ),
      5000,
      'the snapshot anchor'
    );
    await evaluate(
      win,
      "document.querySelector('.history-modal iframe.page-copy').contentDocument.getElementById('go').click()"
    );
    if (shellPatched) {
      await waitFor(() => opened.length > 0, 3000, 'shell.openExternal');
      assert.strictEqual(opened[0], pageUrl + 'landing', 'snapshot anchor clicks should open in the browser: ' + opened[0]);
      step('snapshot anchor click opened in the browser');
    } else {
      console.log('history-app-check: shell.openExternal could not be patched; only the _blank target was verified');
    }

    // Older copies are one click away, and the markup follows the selection.
    await evaluate(win, "document.querySelectorAll('.history-modal .snap-nav .snap-btn')[1].click()");
    await delay(500);
    const older = await evaluate(
      win,
      `(() => ({
        position: (document.querySelector('.history-modal .snap-position') || {}).textContent || '',
        srcdoc: (document.querySelector('.history-modal iframe.page-copy') || {}).srcdoc || '',
      }))()`
    );
    assert.ok(/2 of 13/.test(older.position.trim()), 'the older copy should be selected: ' + older.position);
    assert.ok(textOf(older.srcdoc).includes('Price: $41'), 'the older snapshot should render its own markup');
    step('older snapshot navigates and renders');

    // Arrow keys pressed inside the sandboxed page must still walk the timeline.
    await evaluate(
      win,
      "document.querySelector('.history-modal iframe.page-copy').contentDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))"
    );
    await delay(500);
    const afterFrameArrow = await evaluate(
      win,
      "(document.querySelector('.history-modal .snap-position') || {}).textContent || ''"
    );
    assert.ok(/1 of 13/.test(afterFrameArrow.trim()), 'arrow keys inside the snapshot should go newer: ' + afterFrameArrow);
    step('keyboard navigation works inside the snapshot');

    // Every archived copy keeps its HTML, not only the ten newest.
    pageState.price = '$99';
    await evaluate(win, 'window.api.checkNow("snap")');
    await waitFor(() => readMonitor().versions.length === 13, 15000, 'the thirteenth version');
    const saved = readMonitor();
    assert.ok(saved.current && saved.current.html, 'the current copy should keep its markup');
    assert.strictEqual(saved.versions.length, 13, 'all thirteen versions should be kept');
    saved.versions.forEach((version, index) => {
      assert.ok(version.html && version.html.length > 0, 'version ' + index + ' lost its markup');
      assert.ok(version.text && version.text.length > 0, 'version ' + index + ' lost its text');
    });
    assert.ok(saved.current.html.includes('$99'), 'the new snapshot should contain the changed page');
    assert.ok(saved.current.snapshot && saved.current.snapshot.length > 200, 'a full-page visual snapshot should be stored');
    assert.ok(saved.current.snapshot.includes('data-dw-snapshot="css"'), 'the visual snapshot should inline the page CSS');
    assert.ok(saved.current.snapshot.includes('color: rgb(7, 8, 9)'), 'the page rule should survive into the archive');
    assert.ok(saved.current.snapshot.includes('<base'), 'the visual snapshot should carry a base URL');
    assert.ok(!/<script/i.test(saved.current.snapshot), 'the visual snapshot must not archive scripts');
    step('all 13 versions kept their markup');

    // The new copy renders as a full page, with its own CSS and no scripts.
    await evaluate(win, "document.querySelectorAll('.history-modal .version')[0].click()");
    await delay(700);
    const archived = await evaluate(
      win,
      `(() => {
        const modal = document.querySelector('.history-modal');
        const frame = modal && modal.querySelector('iframe.page-copy');
        return {
          mode: (modal && modal.querySelector('.snap-mode') || {}).textContent || '',
          sandbox: frame ? frame.getAttribute('sandbox') || '' : '',
          srcdoc: frame ? frame.srcdoc || '' : '',
        };
      })()`
    );
    assert.strictEqual(archived.mode, 'Full page', 'the new copy should be labelled as a full-page archive');
    assert.ok(/allow-popups/.test(archived.sandbox), 'the full-page archive needs clickable links');
    assert.ok(/allow-same-origin/.test(archived.sandbox), 'the full-page archive needs keyboard navigation');
    assert.ok(archived.srcdoc.includes('data-dw-snapshot="css"'), 'the rendered archive should keep the page CSS');
    assert.ok(textOf(archived.srcdoc).includes('$99'), 'the rendered archive should show the captured content');
    assert.ok(!/<script/i.test(archived.srcdoc), 'the rendered archive must not run page scripts');
    step('full-page archive renders with CSS and no scripts');

    console.log('history-app-check.js: ALL SNAPSHOT CHECKS PASSED');
    clearTimeout(hardStop);
    server.close();
    try {
      fs.rmSync(userData, { recursive: true, force: true });
    } catch (_) {
      /* Chromium may still hold files in the temp folder; it is disposable */
    }
    app.exit(0);
  } catch (err) {
    console.error('history-app-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
    clearTimeout(hardStop);
    server.close();
    app.exit(1);
  }
});
