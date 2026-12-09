// Real renderer + real v1.0.4 profile picker + lightweight test bridge.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const assert = require('node:assert');

const hardStop = setTimeout(() => {
  console.error('profiles-check.js: TIMED OUT');
  app.exit(1);
}, 60000);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function evaluate(win, expression) {
  return win.webContents.executeJavaScript(expression, true);
}

async function run() {
  await app.whenReady();
  const problems = [];
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 1180,
    height: 820,
    webPreferences: {
      preload: path.join(__dirname, 'profile-preload-stub.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.on('console-message', (...args) => {
    const details = args[1] && typeof args[1] === 'object' ? args[1] : null;
    const level = details ? details.level : args[1];
    const message = details ? details.message : args[2];
    if (level === 'error' || level === 3) problems.push(String(message));
  });

  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await delay(500);

  assert.strictEqual(await evaluate(win, "!document.getElementById('profilePickerRoot').hidden"), true, 'profile picker opens at startup');
  assert.strictEqual(await evaluate(win, "document.getElementById('profileNameInput').placeholder"), 'e.g. Walmart');
  assert.strictEqual(await evaluate(win, "document.querySelector('.profile-picker-actions .btn-ghost').disabled"), true, 'Back is greyed out on first run');
  assert.strictEqual(await evaluate(win, "document.getElementById('profilePrimary').textContent"), 'Create');
  assert.ok(await evaluate(win, "!!document.getElementById('profilesBtn')"), 'Profiles button is present');
  assert.ok(await evaluate(win, "document.querySelector('.experimental-settings').textContent.includes('Run multiple profiles at once')"), 'Experimental multi-profile option is shown');
  assert.strictEqual(await evaluate(win, "document.querySelector('.experimental-settings input').disabled"), true, 'multi-profile toggle is disabled');
  assert.strictEqual(await evaluate(win, "document.querySelector('.experimental-settings input').checked"), false, 'multi-profile toggle is off');

  // Simple creation: type a name + click Create; no second create box appears.
  await evaluate(win, `(() => { const input = document.getElementById('profileNameInput'); input.value = 'Walmart'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await evaluate(win, "document.getElementById('profilePrimary').click()");
  await delay(150);

  assert.strictEqual(await evaluate(win, "document.getElementById('profilePickerRoot').hidden"), true, 'Create logs you into the new profile');
  assert.ok((await evaluate(win, 'document.title')).includes('Walmart'), 'window title mentions active profile');
  assert.ok((await evaluate(win, "document.querySelector('.brand-text h1').textContent")).includes('Walmart'), 'in-app title mentions active profile');
  assert.ok((await evaluate(win, "document.getElementById('profilesBtn').textContent")).includes('Walmart'), 'Profiles button shows active profile');

  // Reopening + Back changes nothing and returns to the active profile.
  await evaluate(win, "document.getElementById('profilesBtn').click()");
  await delay(80);
  assert.strictEqual(await evaluate(win, "document.querySelector('.profile-picker-actions .btn-ghost').disabled"), false, 'Back works inside an active profile');
  assert.ok(await evaluate(win, "document.querySelector('.profile-list').textContent.includes('Walmart')"), 'existing profiles are listed');
  await evaluate(win, "document.querySelector('.profile-picker-actions .btn-ghost').click()");
  await delay(80);
  assert.ok((await evaluate(win, 'document.title')).includes('Walmart'));

  // Create another profile, then switch back through the same picker.
  await evaluate(win, "document.getElementById('profilesBtn').click()");
  await delay(50);
  await evaluate(win, `(() => { const input = document.getElementById('profileNameInput'); input.value = 'Deals'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await evaluate(win, "document.getElementById('profilePrimary').click()");
  await delay(150);
  assert.ok((await evaluate(win, 'document.title')).endsWith('Deals'), 'title follows active profile after create');

  await evaluate(win, "document.getElementById('profilesBtn').click()");
  await delay(50);
  await evaluate(win, `(() => { const radio = document.querySelector('input[name="driftwatch-profile"][value="profile-1"]'); radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await delay(50);
  assert.strictEqual(await evaluate(win, "document.getElementById('profilePrimary').textContent"), 'Start');
  await evaluate(win, "document.getElementById('profilePrimary').click()");
  await delay(150);
  assert.ok((await evaluate(win, 'document.title')).endsWith('Walmart'), 'title follows active profile after switching');

  const calls = await evaluate(win, 'window.api.getCalls()');
  assert.ok(calls.some((call) => call.type === 'profile-create' && call.name === 'Walmart'));
  assert.ok(calls.some((call) => call.type === 'profile-create' && call.name === 'Deals'));
  assert.ok(calls.some((call) => call.type === 'profile-switch' && call.id === 'profile-1'));

  assert.deepStrictEqual(problems, [], 'renderer console errors: ' + problems.join('\n'));
  win.destroy();
  clearTimeout(hardStop);
  console.log('profiles-check.js: ALL CHECKS PASSED');
  app.exit(0);
}

run().catch((err) => {
  clearTimeout(hardStop);
  console.error(err);
  app.exit(1);
});
