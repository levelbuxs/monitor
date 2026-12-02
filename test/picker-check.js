// Drives the real picker overlay in a hidden window: inject the script, then
// dispatch a mousemove + click at an element (synthetic DOM events, no OS
// input) and check the CSS selector that comes back over IPC.

const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert');
const { PICKER_SCRIPT } = require(path.join(__dirname, '..', 'src', 'picker-script.js'));

const hardStop = setTimeout(() => {
  console.error('picker-check.js: TIMED OUT');
  app.exit(1);
}, 90000);

const PAGE = `<!doctype html><html><head><title>Ticket page</title></head>
<body style="margin:0;padding-top:80px;font:16px sans-serif">
  <h1>Concert</h1>
  <div id="price">Price: $42</div>
  <span class="stock">In stock</span>
  <p>Unrelated footer text</p>
  <div class="grid"><div class="card">A</div><div class="card">B</div><div class="card">C</div></div>
</body></html>`;

function step(name) {
  console.log('picker-check step: ' + name);
}

let pickerWin = null;
let pending = null;

function ensureWindow() {
  if (pickerWin && !pickerWin.isDestroyed()) return pickerWin;

  pickerWin = new BrowserWindow({
    show: false,
    width: 1000,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'picker-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  pickerWin.webContents.ipc.on('picker:choose', (_event, payload) => {
    if (pending) pending.resolve(payload);
  });
  pickerWin.webContents.ipc.on('picker:cancel', () => {
    if (pending) pending.resolve({ canceled: true });
  });
  pickerWin.on('closed', () => {
    pickerWin = null;
    if (pending) pending.reject(new Error('picker window closed early'));
  });

  return pickerWin;
}

function waitForPick() {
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
  await win.webContents.executeJavaScript(PICKER_SCRIPT, true);
  return win;
}

async function pickAt(url, targetSelector) {
  const wait = waitForPick();
  const win = await loadAndInject(url);

  const point = await win.webContents.executeJavaScript(
    `(() => {
      const el = document.querySelector(${JSON.stringify(targetSelector)});
      const rect = el.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`,
    true
  );

  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} }));`,
    true
  );
  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} }));`,
    true
  );

  return wait;
}

async function cancelPick(url) {
  const wait = waitForPick();
  const win = await loadAndInject(url);
  await win.webContents.executeJavaScript(
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));`,
    true
  );
  return wait;
}

async function run() {
  await app.whenReady();

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';

  // 1. an element with a unique id becomes an id selector
  const byId = await pickAt(url, '#price');
  assert.strictEqual(byId.selector, '#price', 'expected #price, got ' + byId.selector);
  assert.ok(String(byId.text).includes('$42'), 'the picked text should come back too');
  step('id selector: ' + byId.selector);

  // 2. a unique class becomes a class selector
  const byClass = await pickAt(url, '.stock');
  assert.strictEqual(byClass.selector, '.stock', 'expected .stock, got ' + byClass.selector);
  step('class selector: ' + byClass.selector);

  // 3. a bare element falls back to a tag path
  const byTag = await pickAt(url, 'h1');
  assert.ok(String(byTag.selector).includes('h1'), 'expected an h1 selector, got ' + byTag.selector);
  step('tag selector: ' + byTag.selector);

  // 4. picking one product offers the whole grid of similar items
  const card = await pickAt(url, '.grid .card');
  assert.ok(card.selector, 'exact selector should come back');
  assert.strictEqual(card.similarCount, 3, 'three similar items expected, got ' + card.similarCount);
  assert.ok(card.similarSelector, 'a similar-items selector should be offered');
  assert.notStrictEqual(card.selector, card.similarSelector, 'the similar selector should be the general one');
  const matched = await pickerWin.webContents.executeJavaScript(
    `document.querySelectorAll(${JSON.stringify(card.similarSelector)}).length`,
    true
  );
  assert.strictEqual(matched, 3, 'similar selector should match all three cards, matched ' + matched);
  step('similar items: ' + card.similarSelector + ' x' + card.similarCount);

  // 5. Escape cancels the picker
  const cancelResult = await cancelPick(url);
  assert.strictEqual(cancelResult.canceled, true, 'Escape should cancel');
  step('escape cancels');

  if (pickerWin && !pickerWin.isDestroyed()) pickerWin.destroy();
  server.close();
  console.log('picker-check.js: ALL PICKER CHECKS PASSED');
  clearTimeout(hardStop);
  app.exit(0);
}

run().catch((err) => {
  console.error('picker-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
  clearTimeout(hardStop);
  app.exit(1);
});
