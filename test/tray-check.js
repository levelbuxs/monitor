// Checks the tray icon asset and that Electron can create the tray on this
// machine (icon loads, menu builds). The tray icon appears briefly.

const { app, Menu, Tray, nativeImage } = require('electron');
const path = require('node:path');
const assert = require('node:assert');

const hardStop = setTimeout(() => {
  console.error('tray-check.js: TIMED OUT');
  app.exit(1);
}, 30000);

function step(name) {
  console.log('tray-check step: ' + name);
}

function run() {
  // 1. the icon asset exists and decodes to a real image
  const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
  const image = nativeImage.createFromPath(iconPath);
  assert.strictEqual(image.isEmpty(), false, 'tray.png should decode');
  const size = image.getSize();
  assert.strictEqual(size.width, 64, 'icon width should be 64, got ' + size.width);
  assert.strictEqual(size.height, 64, 'icon height should be 64, got ' + size.height);
  step('icon loaded ' + size.width + 'x' + size.height);

  const small = image.resize({ width: 16, height: 16 });
  assert.strictEqual(small.getSize().width, 16);
  step('icon resized to 16px');

  // 2. the menu shape used by the app builds correctly
  let pausedAll = false;
  let autostart = false;
  let cleared = false;
  const trayMenu = Menu.buildFromTemplate([
    { label: 'Open Driftwatch', click: () => {} },
    { type: 'separator' },
    { label: '1 of 1 running', enabled: false },
    { label: 'Pause all monitors', type: 'checkbox', checked: pausedAll, click: () => (pausedAll = !pausedAll) },
    { label: 'Start with Windows', type: 'checkbox', checked: autostart, click: () => (autostart = !autostart) },
    { label: 'Clear image cache', click: () => (cleared = true) },
    { type: 'separator' },
    { label: 'Quit Driftwatch', click: () => {} },
  ]);
  assert.strictEqual(trayMenu.items.length, 8, 'tray menu should have eight items');
  step('menu built with ' + trayMenu.items.length + ' items');

  // 3. the pause item toggles the flag on every click
  const pauseItem = trayMenu.items[3];
  pauseItem.click(pauseItem, undefined, {});
  assert.strictEqual(pausedAll, true, 'first click should pause');
  pauseItem.click(pauseItem, undefined, {});
  assert.strictEqual(pausedAll, false, 'second click should resume');
  step('pause checkbox toggles');

  // the autostart entry toggles independently
  const startupItem = trayMenu.items[4];
  assert.strictEqual(startupItem.label, 'Start with Windows');
  startupItem.click(startupItem, undefined, {});
  assert.strictEqual(autostart, true, 'autostart should switch on');
  step('start-with-windows toggles');

  const cacheItem = trayMenu.items[5];
  assert.strictEqual(cacheItem.label, 'Clear image cache');
  cacheItem.click(cacheItem, undefined, {});
  assert.strictEqual(cleared, true, 'the cache entry should clear the cache');
  step('clear image cache wired');

  // 4. a tray can actually be created with that icon and menu
  const tray = new Tray(small);
  assert.ok(!tray.isDestroyed(), 'tray should be alive');
  tray.setToolTip('Driftwatch — test');
  tray.setContextMenu(trayMenu);
  step('tray created');

  tray.destroy();
  console.log('tray-check.js: ALL TRAY CHECKS PASSED');
  clearTimeout(hardStop);
  app.exit(0);
}

app.whenReady().then(() => {
  try {
    run();
  } catch (err) {
    console.error('tray-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
    clearTimeout(hardStop);
    app.exit(1);
  }
});
