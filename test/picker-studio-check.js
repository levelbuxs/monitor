// Drives the real page studio in a hidden window. It injects the actual source
// file, uses synthetic pointer events (no OS input) and checks the watch/ignore
// modes, pause behaviour, prefill and the IPC payload.

const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert');
const { PICKER_STUDIO_SCRIPT } = require(path.join(__dirname, '..', 'src', 'picker-studio-script.js'));

app.on('window-all-closed', () => {});

const hardStop = setTimeout(() => {
  console.error('picker-studio-check.js: TIMED OUT');
  app.exit(1);
}, 90000);

const PAGE = `<!doctype html><html><head><title>Studio page</title></head>
<body style="margin:0;padding:90px 24px 160px;font:16px sans-serif;background:#fff">
  <h1>Concert</h1>
  <div id="price">Price: $42</div>
  <span class="stock">In stock</span>
  <a id="go" href="https://example.com/somewhere">Buy tickets</a>
  <p class="ad">Sponsored advertisement</p>
  <div class="grid"><div class="card">Card A</div><div class="card">Card B</div><div class="card">Card C</div></div>
  <div id="mixed"><h2>Mixed siblings</h2><div data-pick="mixed-a">First mixed</div><div data-pick="mixed-b">Second mixed</div></div>
  <div id="bundle"><span class="bundle-price">Bundle price $10</span></div>
</body></html>`;

function step(name) {
  console.log('picker-studio-check step: ' + name);
}

let win = null;
let pending = null;
let server = null;

function makeWindow() {
  win = new BrowserWindow({
    show: false,
    width: 1120,
    height: 860,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'picker-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.ipc.on('picker:studio-apply', (_event, payload) => {
    if (pending) pending.resolve({ type: 'apply', payload });
  });
  win.webContents.ipc.on('picker:cancel', () => {
    if (pending) pending.resolve({ type: 'cancel' });
  });
  return win;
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

async function loadAndInject(url, options) {
  await win.loadURL(url);
  await win.webContents.executeJavaScript(
    'window.__DRIFTWATCH_STUDIO_OPTIONS__ = ' + JSON.stringify(options || { watch: [], ignore: [], mode: '' }) + '; true',
    true
  );
  await win.webContents.executeJavaScript(PICKER_STUDIO_SCRIPT, true);
  return win;
}

const SHADOW = "document.querySelector('[data-dw-studio]').shadowRoot";

async function shadowEval(expression) {
  return win.webContents.executeJavaScript('(() => { const root = ' + SHADOW + '; return (' + expression + '); })()', true);
}

async function state() {
  return win.webContents.executeJavaScript('window.__driftwatchStudio.getState()', true);
}

async function stats() {
  return win.webContents.executeJavaScript('window.__driftwatchStudio.getStats()', true);
}

async function setMode(mode) {
  await win.webContents.executeJavaScript(
    'window.__driftwatchStudio.setMode(' + JSON.stringify(mode) + ')',
    true
  );
}

async function pointFor(selector) {
  return win.webContents.executeJavaScript(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`,
    true
  );
}

async function moveAt(selector) {
  const point = await pointFor(selector);
  assert.ok(point, 'element not found: ' + selector);
  return win.webContents.executeJavaScript(
    `document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} })); true`,
    true
  );
}

async function clickAt(selector) {
  const point = await pointFor(selector);
  assert.ok(point, 'element not found: ' + selector);
  return win.webContents.executeJavaScript(
    `(() => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: ${point.x}, clientY: ${point.y} });
      document.dispatchEvent(event);
      return event.defaultPrevented;
    })()`,
    true
  );
}

async function nextFrames() {
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    true
  );
}

async function run() {
  await app.whenReady();

  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';

  makeWindow();
  await loadAndInject(url, { watch: [], ignore: [], mode: '' });

  // 1. browse is the default: page clicks are untouched and no hover work runs
  assert.strictEqual((await state()).mode, null, 'studio should start in browse mode');
  const browsePrevented = await clickAt('#go');
  assert.strictEqual(browsePrevented, false, 'browse mode must not swallow page clicks');
  assert.strictEqual((await state()).watch.length, 0, 'browsing must not select anything');
  const browseStats = await stats();
  await moveAt('#price');
  await moveAt('.stock');
  await nextFrames();
  assert.strictEqual(
    (await stats()).hoverPaints,
    browseStats.hoverPaints,
    'browse mode must not paint hover outlines'
  );
  step('browse mode is inert');

  // 2. watch mode: click parts on, click again to remove, links do not navigate
  await shadowEval("(root.querySelector('[data-dw-mode=\"watch\"]').click(), true)");
  assert.strictEqual((await state()).mode, 'watch', 'the watch button should turn the mode on');
  const watchPrevented = await clickAt('#go');
  assert.strictEqual(watchPrevented, true, 'watch mode should block the page click');
  assert.strictEqual(
    await win.webContents.executeJavaScript('location.href', true),
    url,
    'clicking a link in watch mode must not navigate the page'
  );
  await clickAt('#price');
  await clickAt('.stock');
  let current = await state();
  assert.deepStrictEqual(
    current.watch.map((entry) => entry.selector),
    ['#go', '#price', '.stock'],
    'clicked parts should be watched: ' + JSON.stringify(current.watch)
  );
  await clickAt('#price');
  assert.deepStrictEqual(
    (await state()).watch.map((entry) => entry.selector),
    ['#go', '.stock'],
    'clicking a watched part again should remove it'
  );
  assert.strictEqual(await shadowEval("root.querySelector('[data-dw-count], .dw-count').textContent"), '2', 'the watch count should follow');
  step('watch mode toggles parts');

  // 2b. nth-of-type must count same-tag siblings, not every child of the parent
  await clickAt('[data-pick="mixed-a"]');
  current = await state();
  const mixed = current.watch.find((entry) => /mixed/.test(entry.selector));
  assert.ok(mixed, 'the mixed sibling should be watched: ' + JSON.stringify(current.watch));
  const mixedMatches = await win.webContents.executeJavaScript(
    'document.querySelector(' +
      JSON.stringify(mixed.selector) +
      ') === document.querySelector(\'[data-pick="mixed-a"]\')',
    true
  );
  assert.strictEqual(mixedMatches, true, 'the selector must match the clicked sibling: ' + mixed.selector);
  step('mixed siblings get a correct selector');

  // 3. a card offers all similar items, but starts with just the clicked card
  await clickAt('.grid .card');
  current = await state();
  const card = current.watch.find((entry) => /card/.test(entry.selector));
  assert.ok(card, 'the card should be watched: ' + JSON.stringify(current.watch));
  assert.strictEqual(card.similarCount, 3, 'three similar cards should be found');
  assert.strictEqual(card.useSimilar, false, 'all similar items should be opt-in');
  assert.strictEqual(
    await win.webContents.executeJavaScript('document.querySelectorAll(' + JSON.stringify(card.selector) + ').length', true),
    1,
    'only the clicked card should be watched initially'
  );
  await shadowEval("(root.querySelector('[data-dw-item=\"watch\"] .dw-similar').click(), true)");
  current = await state();
  const groupedCard = current.watch.find((entry) => /card/.test(entry.selector));
  assert.strictEqual(groupedCard.useSimilar, true, 'the similar chip should opt into all matches');
  assert.ok(
    groupedCard.baseSelector && groupedCard.baseSelector !== groupedCard.selector,
    'the original selector should travel with a grouped part so its label can be kept'
  );
  assert.strictEqual(
    await win.webContents.executeJavaScript('document.querySelectorAll(' + JSON.stringify(groupedCard.selector) + ').length', true),
    3,
    'the opt-in selector should match all three cards'
  );
  // Clicking a different card covered by the group must toggle the group, not
  // add a duplicate part.
  await win.webContents.executeJavaScript(
    `(() => {
      const el = document.querySelectorAll('.grid .card')[1];
      const rect = el.getBoundingClientRect();
      document.dispatchEvent(new MouseEvent('click', {
        bubbles: true, cancelable: true,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2),
      }));
      return true;
    })()`,
    true
  );
  current = await state();
  assert.strictEqual(
    current.watch.some((entry) => /card/.test(entry.selector)),
    false,
    'clicking a card in the group should remove the whole group'
  );
  step('similar items are opt-in and tracked as a group');

  // 4. ignore mode: the same click adds and removes a never-watch part
  await shadowEval("(root.querySelector('[data-dw-mode=\"ignore\"]').click(), true)");
  assert.strictEqual((await state()).mode, 'ignore', 'the ignore button should switch mode');
  await clickAt('.ad');
  assert.deepStrictEqual((await state()).ignore.map((entry) => entry.selector), ['.ad'], 'the ad should be ignored');
  await clickAt('.ad');
  assert.strictEqual((await state()).ignore.length, 0, 'clicking the ignored part should remove it');
  await clickAt('.ad');
  assert.strictEqual((await state()).ignore.length, 1, 'it should be addable again');
  const ignoredOutline = await shadowEval(
    "root.querySelector('.dw-mark[data-kind=\"ignore\"]') && getComputedStyle(root.querySelector('.dw-mark[data-kind=\"ignore\"]')).borderStyle"
  );
  assert.strictEqual(ignoredOutline, 'dashed', 'ignored parts should use the dashed red outline');
  step('ignore mode toggles exclusions');

  // 5. pause stops selecting and hover work, then resumes the last mode
  await shadowEval("(root.querySelector('[data-dw-pause]').click(), true)");
  assert.strictEqual((await state()).mode, null, 'the pause button should stop selecting');
  const beforePausedClick = (await state()).watch.length;
  await clickAt('#price');
  assert.strictEqual((await state()).watch.length, beforePausedClick, 'a paused studio must not select');
  const pausedStats = await stats();
  await moveAt('#price');
  await nextFrames();
  assert.strictEqual((await stats()).hoverPaints, pausedStats.hoverPaints, 'a paused studio must not paint hover outlines');
  await shadowEval("(root.querySelector('[data-dw-pause]').click(), true)");
  assert.strictEqual((await state()).mode, 'ignore', 'resume should return to the last mode');
  step('pause stops selection and hover');

  // 6. one pointer pass paints once, not once per raw mousemove
  const beforeMove = await stats();
  for (let i = 0; i < 25; i++) await moveAt('#price');
  await nextFrames();
  const afterMove = await stats();
  assert.ok(
    afterMove.hoverPaints - beforeMove.hoverPaints <= 2,
    'hover painting should be rAF-throttled, painted ' + (afterMove.hoverPaints - beforeMove.hoverPaints)
  );
  step('hover is frame-throttled');

  // 7. apply returns both groups and the page title together
  const applied = waitForResult();
  await win.webContents.executeJavaScript('window.__driftwatchStudio.apply()', true);
  const result = await applied;
  assert.strictEqual(result.type, 'apply', 'apply should send the studio payload');
  assert.strictEqual(result.payload.pageTitle, 'Studio page', 'the page title should travel with the selection');
  assert.ok(
    result.payload.watch.some((entry) => entry.selector === '.stock'),
    'watched parts should be in the payload: ' + JSON.stringify(result.payload.watch)
  );
  assert.deepStrictEqual(result.payload.ignore.map((entry) => entry.selector), ['.ad'], 'ignored parts should be separate');
  step('apply payload is complete');

  // 8. reopening with existing selectors prefills both groups and the mode
  const second = new BrowserWindow({
    show: false,
    width: 1120,
    height: 860,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'picker-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  await second.loadURL(url);
  await second.webContents.executeJavaScript(
    'window.__DRIFTWATCH_STUDIO_OPTIONS__ = ' +
      JSON.stringify({
        watch: ['#price', '.stock', '.not-on-this-page', '#bundle', '.bundle-price'],
        ignore: ['.ad', '.also-missing'],
        mode: 'ignore',
      }) +
      '; true',
    true
  );
  await second.webContents.executeJavaScript(PICKER_STUDIO_SCRIPT, true);
  const prefilled = await second.webContents.executeJavaScript('window.__driftwatchStudio.getState()', true);
  assert.deepStrictEqual(
    prefilled.watch.map((entry) => entry.selector),
    ['#price', '.stock', '.not-on-this-page', '#bundle', '.bundle-price'],
    'existing watched parts should be preselected, including nested and unmatched parts'
  );
  assert.deepStrictEqual(
    prefilled.ignore.map((entry) => entry.selector),
    ['.ad', '.also-missing'],
    'existing exclusions should be preselected, including unmatched ones'
  );
  assert.strictEqual(prefilled.mode, 'ignore', 'the requested mode should be active');
  const prefilledUi = await second.webContents.executeJavaScript(
    `(() => {
      const root = document.querySelector('[data-dw-studio]').shadowRoot;
      return { similarToggles: root.querySelectorAll('.dw-similar').length };
    })()`,
    true
  );
  assert.strictEqual(prefilledUi.similarToggles, 0, 'saved selectors should not offer to rewrite themselves as a similar group');
  step('prefill restores watch, ignore and mode');

  // Clearing both groups must be applicable: that is how the form gets back to
  // watching the whole page.
  const resetApplied = new Promise((resolve) => {
    second.webContents.ipc.once('picker:studio-apply', (_event, payload) => resolve(payload));
  });
  const resetUi = await second.webContents.executeJavaScript(
    `(() => {
      const root = document.querySelector('[data-dw-studio]').shadowRoot;
      root.querySelector('[data-dw-clear="watch"]').click();
      root.querySelector('[data-dw-clear="ignore"]').click();
      const apply = root.querySelector('[data-dw-apply]');
      return {
        disabled: apply.disabled,
        text: apply.textContent,
        watch: window.__driftwatchStudio.getState().watch.length,
        ignore: window.__driftwatchStudio.getState().ignore.length,
      };
    })()`,
    true
  );
  assert.deepStrictEqual(resetUi, {
    disabled: false,
    text: 'Apply whole page',
    watch: 0,
    ignore: 0,
  }, 'clearing both groups should leave a whole-page apply enabled: ' + JSON.stringify(resetUi));
  await second.webContents.executeJavaScript('window.__driftwatchStudio.apply()', true);
  const resetPayload = await Promise.race([
    resetApplied,
    new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 2000)),
  ]);
  assert.deepStrictEqual(resetPayload.watch, [], 'a whole-page reset should send no watched parts');
  assert.deepStrictEqual(resetPayload.ignore, [], 'a whole-page reset should send no ignored parts');
  step('studio can reset to the whole page');

  if (win && !win.isDestroyed()) win.destroy();
  if (second && !second.isDestroyed()) second.destroy();
  server.close();
  console.log('picker-studio-check.js: ALL STUDIO CHECKS PASSED');
  clearTimeout(hardStop);
  app.exit(0);
}

run().catch((err) => {
  console.error('picker-studio-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
  clearTimeout(hardStop);
  if (win && !win.isDestroyed()) win.destroy();
  try {
    server.close();
  } catch (_) {}
  app.exit(1);
});
