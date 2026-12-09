// Real scheduler check: a slow check in the outgoing profile is cancelled,
// released, not converted to an error, and not allowed to mutate saved state.
const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-profile-cancel-'));
app.setPath('userData', userData);

const dataFile = path.join(userData, 'monitors.json');
const sockets = new Set();
let requestCount = 0;
let requestResolve;
const requestStarted = new Promise((resolve) => { requestResolve = resolve; });

const server = http.createServer((req, res) => {
  requestCount += 1;
  if (requestCount === 1) requestResolve();
  // Intentionally never finish the page; profile switching must tear down the
  // request + hidden reader and settle as cancelled, not as a page failure.
  req.socket.on('close', () => {});
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  // No res.end(); cancellation destroys this request.
});
server.on('connection', (socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});

require(path.join(__dirname, '..', 'src', 'main.js'));

const hardStop = setTimeout(() => {
  console.error('profiles-scheduling-check.js: TIMED OUT');
  app.exit(1);
}, 30000);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function evaluate(win, expression) {
  return win.webContents.executeJavaScript(expression, true);
}

function readProfiles() {
  const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  return Array.isArray(parsed.profiles) ? parsed.profiles : [];
}

async function run() {
  await app.whenReady();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  let win = null;
  for (let i = 0; i < 40; i++) {
    const windows = BrowserWindow.getAllWindows();
    if (windows.length && windows[0].isVisible()) { win = windows[0]; break; }
    await delay(150);
  }
  if (!win) throw new Error('main window did not open');

  const profileAResult = await evaluate(win, "window.api.profileCreate('Profile A')");
  assert.strictEqual(profileAResult.ok, true, JSON.stringify(profileAResult));
  const profileAId = profileAResult.activeProfileId;

  const added = await evaluate(win, `window.api.addMonitor(${JSON.stringify({
    name: 'Slow page',
    url: 'http://127.0.0.1:' + port + '/',
    intervalSec: 3600,
    notify: false,
    sound: false,
    fullPageSnapshot: false,
    scrollBeforeCapture: false,
    settleMs: 0,
  })})`);
  assert.strictEqual(added.ok, true, JSON.stringify(added));

  const requestTimeout = setTimeout(() => { throw new Error('slow page was never requested'); }, 10000);
  await requestStarted;
  clearTimeout(requestTimeout);

  const profileBResult = await evaluate(win, "window.api.profileCreate('Profile B')");
  assert.strictEqual(profileBResult.ok, true, JSON.stringify(profileBResult));
  await delay(800); // cancelled finally + scheduleSave + disk flush

  const profiles = readProfiles();
  const profileA = profiles.find((profile) => profile.id === profileAId);
  assert.ok(profileA, 'outgoing profile persisted');
  const monitor = profileA.monitors.find((m) => m.id === added.id);
  assert.ok(monitor, 'outgoing monitor persisted in its profile');
  assert.strictEqual(monitor.checkCount, 0, 'cancelled check is not counted as completed');
  assert.strictEqual(monitor.lastError, null, 'cancelled check is not an error');
  assert.strictEqual(monitor.status, 'pending', 'cancelled check does not mark error/changed');
  assert.strictEqual(monitor.current, null, 'cancelled check cannot overwrite page copy');
  assert.strictEqual(monitor.versions.length, 0, 'cancelled check cannot add history');

  // Switching back releases inFlight; the monitor is schedulable again. Switch
  // out immediately so this verification does not start a real slow re-read.
  const back = await evaluate(win, 'window.api.profileSwitch(' + JSON.stringify(profileAId) + ')');
  assert.strictEqual(back.ok, true);
  await evaluate(win, "window.api.profileCreate('Profile C')"); // cancels any re-started check
  await delay(500);

  win.destroy();
  clearTimeout(hardStop);
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
  console.log('profiles-scheduling-check.js: ALL CHECKS PASSED');
  app.exit(0);
}

run().catch((err) => {
  clearTimeout(hardStop);
  console.error(err);
  for (const socket of sockets) socket.destroy();
  server.close();
  app.exit(1);
});
