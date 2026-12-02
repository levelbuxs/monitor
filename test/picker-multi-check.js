// Drives the real multi-select picker overlay in a hidden window: inject the
// script, dispatch synthetic mousemove + click events, and check selection
// toggling plus the IPC payloads. No OS input is used.

const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert');
const { MULTI_PICKER_SCRIPT } = require(path.join(__dirname, '..', 'src', 'picker-multi-script.js'));

app.on('window-all-closed', () => {});

const hardStop = setTimeout(() => {
  console.error('picker-multi-check.js: TIMED OUT');
  app.exit(1);
}, 90000);

const PAGE = `<!doctype html><html><head><title>Ticket page</title></head>
<body style="margin:0;padding:80px 24px 140px;font:16px sans-serif">
  <h1>Concert</h1>
  <div id="price">Price: $42</div>
  <span class="stock">In stock</span>
  <a id="go" href="https://example.com/somewhere">Buy tickets</a>
  <p>Unrelated footer text</p>
  <div class="grid"><div class="card">A</div><div class="card">B</div><div class="card">C</div></div>
</body></html>`;

function step(name) {
  console.log('picker-multi-check step: ' + name);
}

let pickerWin = null;
let pending = null;

function ensureWindow() {
  if (pickerWin && !pickerWin.isDestroyed()) return pickerWin;

  pickerWin = new BrowserWindow({
    show: false,
    width: 1100,
    height: 850,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'picker-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  pickerWin.webContents.ipc.on('picker:choose-many', (_event, payload) => {
    if (pending) pending.resolve({ type: 'choose-many', payload });
  });
  pickerWin.webContents.ipc.on('picker:cancel', () => {
    if (pending) pending.resolve({ type: 'cancel' });
  });
  pickerWin.on('closed', () => {
    pickerWin = null;
    if (pending) pending.reject(new Error('picker window closed early'));
  });

  return pickerWin;
}

function waitForResult() {
  return new Promise((resolve, reject) => {
    pending = {
      resolve: (value) => {
        pending = null;
        resolve(value);
      },
      reject: (err) => {
        pending = null;
        reject(err);
      },
    };
  });
}

async function loadAndInject(url) {
  const win = ensureWindow();
  await win.loadURL(url);
  await win.webContents.executeJavaScript(MULTI_PICKER_SCRIPT, true);
  return win;
}

async function clickAt(win, selector) {
  const point = await win.webContents.executeJavaScript(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`,
    true
  );
  assert.ok(point, 'element not found: ' + selector);

  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} }));`,
    true
  );
  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} }));`,
    true
  );
}

async function countText(win) {
  return win.webContents.executeJavaScript("document.querySelector('.dw-multi-count').textContent", true);
}

async function run() {
  await app.whenReady();

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';

  // 1. two clicks select two parts, clicking one again removes it
  let win = await loadAndInject(url);
  await clickAt(win, '#price');
  await clickAt(win, '.stock');
  assert.strictEqual(await countText(win), '2 parts selected', 'two parts should be selected');
  step('two parts selected');

  await clickAt(win, '#price');
  assert.strictEqual(await countText(win), '1 part selected', 'clicking a selected part should remove it');
  step('toggle removes a part');

  // 2. a link is selected rather than followed, and confirm returns both
  const beforeUrl = await win.webContents.executeJavaScript('location.href', true);
  await clickAt(win, '#go');
  assert.strictEqual(await countText(win), '2 parts selected', 'the link should be selected, not followed');
  assert.strictEqual(await win.webContents.executeJavaScript('location.href', true), beforeUrl, 'clicking a link must not navigate');
  step('links are selected, not followed');

  const chosen = waitForResult();
  await win.webContents.executeJavaScript("document.querySelector('[data-dw-multi-use]').click();", true);
  const result = await chosen;
  assert.strictEqual(result.type, 'choose-many', 'confirm should send the multi payload');
  assert.strictEqual(result.payload.selectors.length, 2, 'two selectors expected');
  assert.ok(
    result.payload.selectors.some((entry) => entry.selector === '.stock'),
    'the stock selector should be present: ' + JSON.stringify(result.payload.selectors)
  );
  assert.ok(
    result.payload.selectors.some((entry) => entry.selector === '#go'),
    'the link selector should be present'
  );
  step('confirm returned selectors');

  // 3. Enter confirms and Clear empties the selection
  win = await loadAndInject(url);
  await clickAt(win, '#price');
  const cleared = await win.webContents.executeJavaScript(
    "(() => { document.querySelector('[data-dw-multi-clear]').click(); return document.querySelector('.dw-multi-count').textContent; })()",
    true
  );
  assert.strictEqual(cleared, '0 parts selected', 'Clear should empty the selection');
  assert.strictEqual(
    await win.webContents.executeJavaScript("document.querySelector('[data-dw-multi-use]').disabled", true),
    true,
    'the confirm button should be disabled with nothing selected'
  );
  step('clear empties and disables confirm');

  await clickAt(win, '#price');
  await clickAt(win, '.stock');
  const entered = waitForResult();
  await win.webContents.executeJavaScript(
    "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));",
    true
  );
  const enteredResult = await entered;
  assert.strictEqual(enteredResult.type, 'choose-many', 'Enter should confirm');
  assert.deepStrictEqual(
    enteredResult.payload.selectors.map((entry) => entry.selector).sort(),
    ['#price', '.stock'].sort(),
    'both selectors expected from Enter'
  );
  step('enter confirms');

  // 4. Escape cancels without a payload
  win = await loadAndInject(url);
  await clickAt(win, '#price');
  const cancelled = waitForResult();
  await win.webContents.executeJavaScript(
    "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));",
    true
  );
  assert.strictEqual((await cancelled).type, 'cancel', 'Escape should cancel');
  step('escape cancels');

  if (pickerWin && !pickerWin.isDestroyed()) pickerWin.destroy();
  server.close();
  console.log('picker-multi-check.js: ALL MULTI PICKER CHECKS PASSED');
  clearTimeout(hardStop);
  app.exit(0);
}

run().catch((err) => {
  console.error('picker-multi-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
  clearTimeout(hardStop);
  try {
    server.close();
  } catch (_) {}
  app.exit(1);
});
