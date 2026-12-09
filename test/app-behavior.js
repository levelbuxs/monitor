// Boots the real main process (src/main.js) against a throwaway user-data
// folder and checks that closing the window hides it to the tray instead of
// quitting, and that it can be reopened. A window appears briefly.

const { app, BrowserWindow, Menu } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-app-'));
app.setPath('userData', userData);

// A paused monitor with a saved baseline, so editing it can be checked without
// reaching the network.
const dataFile = path.join(userData, 'monitors.json');
fs.writeFileSync(
  dataFile,
  JSON.stringify({
    settings: { pausedAll: false },
    monitors: [
      {
        id: 'seed',
        name: 'Seeded monitor',
        url: 'http://127.0.0.1:1/',
        selector: '#price',
        intervalSec: 3600,
        paused: true,
        notify: false,
        sound: false,
        ignoreNumbers: false,
        ignoreWords: [],
        conditions: { words: [], pattern: '', minAddedChars: 0 },
        status: 'changed',
        changes: 1,
        checkCount: 1,
        current: { at: Date.now(), hash: 'seed-hash', text: 'Price: $1', html: '<p id="price">$1</p>' },
        versions: [{ at: Date.now() - 1000, hash: 'old-hash', text: 'Price: $0', html: '<p id="price">$0</p>' }],
      },
      {
        id: 'seed2',
        name: 'Second seeded monitor',
        url: 'http://127.0.0.1:1/',
        selector: '#price',
        intervalSec: 3600,
        paused: true,
        notify: false,
        sound: false,
        ignoreNumbers: false,
        ignoreWords: [],
        conditions: { words: [], pattern: '', minAddedChars: 0 },
        status: 'changed',
        changes: 1,
        checkCount: 1,
        current: { at: Date.now(), hash: 'seed2-hash', text: 'Price: $1', html: '<p id="price">$1</p>' },
        versions: [{ at: Date.now() - 1000, hash: 'old2-hash', text: 'Price: $0', html: '<p id="price">$0</p>' }],
      },
    ],
  })
);

// Loading main.js registers its window/tray/IPC setup.
require(path.join(__dirname, '..', 'src', 'main.js'));

const hardStop = setTimeout(() => {
  console.error('app-behavior.js: TIMED OUT');
  app.exit(1);
}, 40000);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function step(name) {
  console.log('app-behavior step: ' + name);
}

// v1.0.4 stores monitors inside named profiles. These assertions read the
// active profile; legacy flat-file checks retain a fallback for clarity.
function readSavedMonitors() {
  const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  if (Array.isArray(parsed.monitors)) return parsed.monitors;
  const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
  const active = profiles.find((profile) => profile.id === parsed.activeProfileId) || profiles[0];
  return active && Array.isArray(active.monitors) ? active.monitors : [];
}

async function waitForAppRenderer(win) {
  let ready = null;
  for (let i = 0; i < 30 && !ready; i++) {
    try {
      ready = await win.webContents.executeJavaScript("document.readyState === 'complete' && typeof window.api === 'object' ? 'ready' : null");
    } catch (_) {
      ready = null;
    }
    if (!ready) await delay(100);
  }
  return ready;
}

app.whenReady().then(async () => {
  let server = null;
  try {
    await delay(2500);

    // A local page for the real (main-process) preview path.
    const pageState = { stock: 'In stock' };
    const renderPage = () =>
      '<!doctype html><html><head><title>Real page title</title></head><body>' +
      '<p id="price">Price: $42</p><p id="stock">' +
      pageState.stock +
      '</p>' +
      '<div class="card"><h3>Widget A</h3><span class="price">$42</span></div>' +
      '<div class="card"><h3>Widget B</h3><span class="price">$19</span></div>' +
      '</body></html>';
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(renderPage());
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const pageUrl = 'http://127.0.0.1:' + server.address().port + '/';

    let windows = [];
    for (let i = 0; i < 40; i++) {
      windows = BrowserWindow.getAllWindows();
      if (windows.length === 1 && windows[0].isVisible()) break;
      await delay(200);
    }
    assert.strictEqual(windows.length, 1, 'one window should exist, got ' + windows.length);
    const win = windows[0];
    assert.strictEqual(win.isVisible(), true, 'window should start visible');
    step('window opened');

    // Closing must not destroy the window or quit the app.
    win.close();
    await delay(600);
    assert.strictEqual(win.isDestroyed(), false, 'close must not destroy the window');
    assert.strictEqual(win.isVisible(), false, 'close should hide the window to the tray');
    step('close hid the window instead of quitting');

    // App is still alive after the close (the test could not continue otherwise),
    // and the window reopens the way the tray item does.
    win.show();
    await delay(300);
    assert.strictEqual(win.isVisible(), true, 'window should reopen from the tray');
    step('window reopened');

    // The window is frameless and the custom controls drive the real window.
    assert.strictEqual(Menu.getApplicationMenu(), null, 'the application menu should be removed, not only hidden');
    assert.strictEqual(win.isMenuBarVisible(), false, 'the stock menu bar should be removed');
    assert.strictEqual(win.isResizable(), true, 'the frameless window should still be resizable');
    const chrome = await win.webContents.executeJavaScript(
      "({ controls: document.querySelectorAll('.window-controls .window-btn').length, drag: getComputedStyle(document.querySelector('.topbar')).getPropertyValue('-webkit-app-region').trim() })"
    );
    assert.strictEqual(chrome.controls, 3, 'three custom window controls should exist');
    assert.strictEqual(chrome.drag, 'drag', 'the custom title bar should be draggable');

    await win.webContents.executeJavaScript("document.getElementById('winMax').click()");
    await delay(400);
    assert.strictEqual(win.isMaximized(), true, 'the custom maximize button should maximize the window');
    await win.webContents.executeJavaScript("document.getElementById('winMax').click()");
    await delay(400);
    assert.strictEqual(win.isMaximized(), false, 'the custom restore button should restore the window');

    await win.webContents.executeJavaScript("document.getElementById('winMin').click()");
    await delay(400);
    assert.strictEqual(win.isMinimized(), true, 'the custom minimize button should minimize the window');
    win.restore();
    await delay(300);
    assert.ok(await waitForAppRenderer(win), 'the app renderer should be ready after restore');
    step('custom window controls drive the real window');

    // The page picker uses the same frameless shell and its own close control.
    const pickerResult = win.webContents.executeJavaScript(
      'window.api.pickElement(' + JSON.stringify(pageUrl) + ')'
    );
    let picker = null;
    for (let i = 0; i < 30 && !picker; i++) {
      await delay(200);
      picker = BrowserWindow.getAllWindows().find((candidate) => {
        if (candidate === win || candidate.isDestroyed()) return false;
        const wc = candidate.webContents;
        return wc && !wc.isDestroyed() && String(wc.getURL()).startsWith(pageUrl);
      });
    }
    assert.ok(picker, 'opening the element picker should create a picker window for the page');
    assert.strictEqual(picker.isMenuBarVisible(), false, 'the picker should not show a menu bar');
    assert.strictEqual(picker.isResizable(), true, 'the frameless picker should still resize');
    let pickerChrome = null;
    for (let i = 0; i < 25 && !pickerChrome; i++) {
      try {
        pickerChrome = await picker.webContents.executeJavaScript(
          "(() => { const close = document.querySelector('[data-dw-window-control]'); const banner = document.querySelector('div[style*=\"-webkit-app-region:drag\"]'); return close && banner ? { close: true, banner: true, title: document.title } : null; })()"
        );
      } catch (_) {
        pickerChrome = null;
      }
      if (!pickerChrome) await delay(200);
    }
    assert.ok(pickerChrome, 'the picker should finish injecting its custom chrome');
    assert.strictEqual(pickerChrome.close, true, 'the picker should offer its own close button');
    assert.strictEqual(pickerChrome.banner, true, 'the picker should draw a draggable instruction banner');
    await picker.webContents.executeJavaScript(
      "document.querySelector('[data-dw-window-control]').click()"
    );
    for (let i = 0; i < 20 && !picker.isDestroyed(); i++) await delay(100);
    assert.strictEqual(picker.isDestroyed(), true, 'the picker close button should cancel the picker');
    const pickerOutcome = await Promise.race([
      pickerResult.catch((err) => ({ error: String(err && err.message ? err.message : err) })),
      delay(1200).then(() => ({ timedOut: true })),
    ]);
    assert.strictEqual(pickerOutcome.canceled, true, 'closing the picker should resolve as canceled');
    step('picker uses the frameless shell');

    // The new page studio is wired through the real main-process IPC: opening
    // it prefills watch/ignore parts, and applying sends both groups back.
    const studioResult = win.webContents.executeJavaScript(
      'window.api.pickPage(' +
        JSON.stringify(pageUrl) +
        ', ' +
        JSON.stringify({ watch: ['#price'], ignore: ['#stock'], mode: 'ignore' }) +
        ')'
    );
    let studioWindow = null;
    for (let i = 0; i < 25 && !studioWindow; i++) {
      await delay(200);
      studioWindow = BrowserWindow.getAllWindows().find((candidate) => {
        if (candidate === win || candidate.isDestroyed()) return false;
        const wc = candidate.webContents;
        return wc && !wc.isDestroyed() && String(wc.getURL()).startsWith(pageUrl);
      });
    }
    assert.ok(studioWindow, 'the page studio should open a window');
    let studioReady = null;
    for (let i = 0; i < 25 && !studioReady; i++) {
      try {
        studioReady = await studioWindow.webContents.executeJavaScript(
          `(() => {
            const host = document.querySelector('[data-dw-studio]');
            const root = host && host.shadowRoot;
            const apply = root && root.querySelector('[data-dw-apply]');
            return apply ? window.__driftwatchStudio.getState() : null;
          })()`,
          true
        );
      } catch (_) {
        studioReady = null;
      }
      if (!studioReady) await delay(200);
    }
    assert.ok(studioReady, 'the page studio should inject its UI');
    assert.deepStrictEqual(studioReady.watch.map((entry) => entry.selector), ['#price'], 'watch parts should be prefilled');
    assert.deepStrictEqual(studioReady.ignore.map((entry) => entry.selector), ['#stock'], 'ignored parts should be prefilled');
    assert.strictEqual(studioReady.mode, 'ignore', 'the requested studio mode should be active');
    await studioWindow.webContents.executeJavaScript(
      "document.querySelector('[data-dw-studio]').shadowRoot.querySelector('[data-dw-apply]').click()",
      true
    );
    const studioOutcome = await Promise.race([
      studioResult.catch((err) => ({ error: String(err && err.message ? err.message : err) })),
      delay(2500).then(() => ({ timedOut: true })),
    ]);
    assert.strictEqual(studioOutcome.ok, true, 'applying the studio should resolve: ' + JSON.stringify(studioOutcome));
    assert.strictEqual(studioOutcome.studio, true, 'the result should be marked as a studio result');
    assert.deepStrictEqual(studioOutcome.watch.map((entry) => entry.selector), ['#price'], 'watch selectors should return');
    assert.deepStrictEqual(studioOutcome.ignore.map((entry) => entry.selector), ['#stock'], 'ignore selectors should return separately');
    assert.strictEqual(studioOutcome.pageTitle, 'Real page title', 'the studio should return the page title');
    step('studio IPC prefills and applies');

    // Closing the form while its studio is still opening must not leave an
    // orphan picker window behind.
    await win.webContents.executeJavaScript("document.getElementById('addBtn').click()");
    await delay(300);
    await win.webContents.executeJavaScript(`(() => {
      const input = document.getElementById('f-url');
      input.value = ${JSON.stringify(pageUrl)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await delay(300);
    await win.webContents.executeJavaScript(
      "document.querySelector('.monitor-modal [data-pick-parts]').click()"
    );
    let orphanPicker = null;
    for (let i = 0; i < 25 && !orphanPicker; i++) {
      await delay(150);
      orphanPicker = BrowserWindow.getAllWindows().find((candidate) => {
        if (candidate === win || candidate.isDestroyed()) return false;
        const wc = candidate.webContents;
        return wc && !wc.isDestroyed() && String(wc.getURL()).startsWith(pageUrl);
      });
    }
    assert.ok(orphanPicker, 'the form should open the page studio');
    await win.webContents.executeJavaScript(
      "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"
    );
    for (let i = 0; i < 30 && !orphanPicker.isDestroyed(); i++) await delay(100);
    assert.strictEqual(orphanPicker.isDestroyed(), true, 'closing the form should cancel the loading studio');
    await delay(300);
    const formGone = await win.webContents.executeJavaScript(
      "document.querySelector('.monitor-modal') === null"
    );
    assert.strictEqual(formGone, true, 'Escape should close the monitor form');
    step('closing the form cancels a loading studio');

    // The monitors file exists with persisted settings.
    assert.ok(fs.existsSync(dataFile), 'monitors.json should be written');
    const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.ok(parsed.settings && parsed.settings.pausedAll === false, 'pausedAll setting should persist');
    step('settings persisted');

    // Renaming keeps the saved baseline...
    await win.webContents.executeJavaScript("window.api.updateMonitor('seed', { name: 'Seeded rename' })");
    await delay(500);
    let saved = readSavedMonitors().find((m) => m.id === 'seed');
    assert.ok(saved.current && saved.versions.length === 1, 'renaming must not throw away the baseline');
    step('rename kept the baseline');

    // A rejected multi-field edit must not mutate earlier fields before URL
    // validation fails; check live IPC state, not only the next disk save.
    const beforeRejectedUpdate = await win.webContents.executeJavaScript("window.api.getState()");
    const rejectedCombined = await win.webContents.executeJavaScript(
      "window.api.updateMonitor('seed', { name: 'Should not stick', pageTitle: 'Partial title', url: 'javascript:alert(1)' })"
    );
    assert.strictEqual(rejectedCombined.ok, false, 'an unsupported URL should be rejected');
    const afterRejectedUpdate = await win.webContents.executeJavaScript("window.api.getState()");
    const beforeRejectedMonitor = beforeRejectedUpdate.monitors.find((m) => m.id === 'seed');
    const afterRejectedMonitor = afterRejectedUpdate.monitors.find((m) => m.id === 'seed');
    assert.strictEqual(afterRejectedMonitor.name, beforeRejectedMonitor.name, 'rejected edits must not partially rename a monitor');
    assert.strictEqual(afterRejectedMonitor.pageTitle, beforeRejectedMonitor.pageTitle, 'rejected edits must not partially update the page title');
    step('rejected monitor updates are atomic');

    // ...but changing what is watched starts from a clean baseline, so the first
    // check after editing cannot look like a change.
    await win.webContents.executeJavaScript("window.api.updateMonitor('seed', { selector: '.price' })");
    await delay(500);
    saved = readSavedMonitors().find((m) => m.id === 'seed');
    assert.strictEqual(saved.selector, '.price', 'the new selector should be saved');
    assert.strictEqual(saved.current, null, 'changing the selector should clear the baseline');
    assert.ok(saved.rebasedAt, 'the change of subject should be recorded');
    assert.strictEqual(saved.versions.length, 1, 'the archive should be kept, not silently deleted');
    step('selection change reset the baseline');

    // Changing the page URL is also a new subject to watch.
    await win.webContents.executeJavaScript("window.api.updateMonitor('seed2', { url: 'http://127.0.0.1:1/other' })");
    await delay(500);
    const moved = readSavedMonitors().find((m) => m.id === 'seed2');
    assert.strictEqual(moved.current, null, 'changing the URL should clear the baseline');
    assert.strictEqual(moved.versions.length, 1, 'versions from the old page are archived, not deleted');
    step('url change reset the baseline');

    // Item mode without a selector is rejected instead of watching the whole page.
    const rejected = await win.webContents.executeJavaScript(
      "window.api.updateMonitor('seed', { watchMode: 'items', selector: '' })"
    );
    assert.strictEqual(rejected.ok, false, 'item mode without a selector must be rejected');
    const unchanged = readSavedMonitors().find((m) => m.id === 'seed');
    assert.strictEqual(unchanged.watchMode, 'page', 'the rejected edit must not change the saved monitor');
    assert.strictEqual(unchanged.selector, '.price', 'the rejected edit must not change the selector');
    step('item mode without a selector rejected');

    const invalidWalmartShare = await win.webContents.executeJavaScript(
      'window.api.addMonitor(' + JSON.stringify({
        name: 'Invalid Walmart share',
        url: pageUrl,
        watchMode: 'items',
        selector: '.card',
        shareWalmart: true,
      }) + ')'
    );
    assert.strictEqual(invalidWalmartShare.ok, false, 'a local or non-Walmart page must not be published as a Walmart listing');
    step('Walmart sharing validates the monitored site');

    // The real preview IPC path understands labelled parts and item mode (the
    // renderer test only reaches the stub preload).
    const labelled = await win.webContents.executeJavaScript(
      'window.api.preview(' +
        JSON.stringify(pageUrl) +
        ', { selector: "#price", extraSelectors: ["Stock: #stock"], excludeSelectors: [], watchMode: "page" }, [])'
    );
    assert.strictEqual(labelled.ok, true, 'labelled preview should work: ' + (labelled.error || ''));
    assert.ok(
      labelled.text.includes('Stock\nIn stock'),
      'labelled part lines should be parsed by the main process: ' + JSON.stringify(labelled.text)
    );
    step('preview parsed labelled parts');

    const itemsPreview = await win.webContents.executeJavaScript(
      'window.api.preview(' + JSON.stringify(pageUrl) + ', { selector: ".card", watchMode: "items" }, [])'
    );
    assert.strictEqual(itemsPreview.ok, true, 'item preview should work: ' + (itemsPreview.error || ''));
    assert.strictEqual(itemsPreview.itemCount, 2, 'item preview should report both cards');
    step('preview parsed item mode');

    // A lightweight title lookup lets a blank monitor name use the page title.
    const titleResult = await win.webContents.executeJavaScript(
      'window.api.pageTitle(' + JSON.stringify(pageUrl) + ')'
    );
    assert.strictEqual(titleResult.ok, true, 'the title lookup should work: ' + (titleResult.error || ''));
    assert.strictEqual(titleResult.title, 'Real page title', 'the document title should be returned');
    step('page title lookup');

    const autoNamed = await win.webContents.executeJavaScript(
      'window.api.addMonitor(' +
        JSON.stringify({
          url: pageUrl + 'auto-title',
          name: '',
          intervalSec: 3600,
          notify: false,
          sound: false,
          settleMs: 0,
          scrollBeforeCapture: false,
          fullPageSnapshot: false,
        }) +
        ')'
    );
    assert.strictEqual(autoNamed.ok, true, 'the unnamed monitor should be added: ' + (autoNamed.error || ''));
    await delay(2400);
    const autoNamedSaved = readSavedMonitors().find((m) => m.id === autoNamed.id);
    assert.strictEqual(autoNamedSaved.name, 'Real page title', 'a blank name should be filled from the page title');
    assert.strictEqual(autoNamedSaved.autoName, false, 'the auto name should only be applied once');
    step('blank name used the page title');

    // Pausing all checks must not leave a blank monitor named after its host.
    await win.webContents.executeJavaScript('window.api.setPausedAll(true)');
    await delay(200);
    const pausedNamed = await win.webContents.executeJavaScript(
      'window.api.addMonitor(' +
        JSON.stringify({
          url: pageUrl + 'paused-title',
          name: '',
          intervalSec: 3600,
          notify: false,
          sound: false,
          settleMs: 0,
          scrollBeforeCapture: false,
          fullPageSnapshot: false,
        }) +
        ')'
    );
    assert.strictEqual(pausedNamed.ok, true, 'the paused monitor should be added: ' + (pausedNamed.error || ''));
    let pausedSaved = null;
    for (let i = 0; i < 25; i++) {
      await delay(150);
      pausedSaved = readSavedMonitors().find((m) => m.id === pausedNamed.id);
      if (pausedSaved && pausedSaved.name === 'Real page title') break;
    }
    assert.strictEqual(pausedSaved.name, 'Real page title', 'a paused monitor should still take the page title');
    assert.strictEqual(pausedSaved.autoName, false, 'the independent title lookup should finish auto naming');
    await win.webContents.executeJavaScript('window.api.setPausedAll(false)');
    await delay(200);
    step('blank name resolves while checks are paused');

    // A labelled two-part monitor: its parts must be stored, and the previous
    // part texts kept for "which part changed" attribution.
    const added = await win.webContents.executeJavaScript(
      'window.api.addMonitor(' +
        JSON.stringify({
          name: 'Parts flow',
          url: pageUrl + 'parts',
          selector: '#price',
          extraSelectors: ['Stock: #stock'],
          intervalSec: 3600,
          notify: false,
          sound: false,
          settleMs: 0,
          fullPageSnapshot: false,
          scrollBeforeCapture: false,
        }) +
        ')'
    );
    assert.strictEqual(added.ok, true, 'labelled monitor should be added: ' + (added.error || ''));
    await delay(2800);

    const readPartsMonitor = () =>
      readSavedMonitors().find((m) => m.id === added.id);

    let partsMonitor = readPartsMonitor();
    assert.ok(partsMonitor.current, 'the first check should store a baseline');
    assert.ok(Array.isArray(partsMonitor.current.parts), 'the baseline should store each labelled part');
    assert.strictEqual(partsMonitor.current.parts.length, 2, 'both parts should be stored');
    step('labelled parts stored');

    pageState.stock = 'Sold out';
    await win.webContents.executeJavaScript('window.api.checkNow(' + JSON.stringify(added.id) + ')');
    await delay(2800);

    partsMonitor = readPartsMonitor();
    assert.strictEqual(partsMonitor.changes, 1, 'the stock change should be recorded');
    assert.ok(
      partsMonitor.versions[0].parts &&
        partsMonitor.versions[0].parts.some((part) => part.label === 'Stock' && part.text.includes('In stock')),
      'the previous part text should be archived for attribution'
    );
    assert.ok(
      partsMonitor.current.parts.some((part) => part.label === 'Stock' && part.text.includes('Sold out')),
      'the new part text should be stored'
    );
    assert.ok(partsMonitor.lastNotifiedAt, 'a condition-free monitor should pass its alert gate');
    step('labelled change archived with parts');

    // The custom close button hides to the tray, and a second close still does
    // not destroy the window.
    await win.webContents.executeJavaScript("document.getElementById('winClose').click()");
    await delay(450);
    assert.strictEqual(win.isVisible(), false, 'the custom close button should hide the window');
    assert.strictEqual(win.isDestroyed(), false, 'custom close must not destroy the window');
    win.show();
    await delay(250);
    win.close();
    await delay(400);
    assert.strictEqual(win.isDestroyed(), false, 'second close must not destroy the window either');
    step('custom close hides to the tray');

    console.log('app-behavior.js: ALL APP CHECKS PASSED');
    clearTimeout(hardStop);
    if (server) server.close();
    try {
      fs.rmSync(userData, { recursive: true, force: true });
    } catch (_) {
      /* Chromium may still hold files in the temp folder; it is disposable */
    }
    app.exit(0);
  } catch (err) {
    console.error('app-behavior.js: FAILED -> ' + (err && err.stack ? err.stack : err));
    clearTimeout(hardStop);
    if (server) server.close();
    app.exit(1);
  }
});
