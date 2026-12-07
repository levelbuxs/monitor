// Notification Center tests.
//
// Runs in plain Node. Electron's shell.beep and Notification are monkey-patched
// by swapping require.cache['electron'].exports with a mock, so no real beep or
// desktop notification ever fires and no Electron runtime is required.
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');
const NotificationCenter = require(path.join(__dirname, '..', 'src', 'notification-center.js'));

// Load and cache the real electron module, then save its exports so they can be
// restored after the tests. require.resolve() returns the path under which
// electron is cached.
const realElectronExports = require('electron');
const electronPath = require.resolve('electron');
const electronCache = Module._cache[electronPath];

// Mutable mock that notification-center reads at call time (it requires
// electron lazily inside playSound() and showTaskbar()). Replacing
// require.cache[electron].exports makes require('electron') return this mock.
const mockElectron = { shell: undefined, Notification: undefined };
electronCache.exports = mockElectron;

function restoreElectron() {
  electronCache.exports = realElectronExports;
}

const monitor = {
  id: 'm1',
  name: 'Example',
  url: 'https://example.com/page',
  notify: true,
};

(async () => {
  try {

    // ------------------------------------------------------------------
    // 1. notify with action 'sound' calls playSound -> shell.beep
    // ------------------------------------------------------------------
    let beepCalls = 0;
    mockElectron.shell = { beep: () => { beepCalls += 1; } };
    mockElectron.Notification = undefined;
    NotificationCenter.init({ sound: true, taskbar: false, openPage: false });

    const soundResult = await NotificationCenter.notify(monitor, 'Price: $42', 'sound');
    assert.strictEqual(beepCalls, 1, 'sound action must trigger shell.beep exactly once');
    assert.deepStrictEqual(soundResult.triggered, ['sound'], 'sound result must report sound as triggered');

    // ------------------------------------------------------------------
    // 2. notify with action 'taskbar' calls showTaskbar -> Notification
    // ------------------------------------------------------------------
    let notificationCalls = 0;
    let showCalls = 0;
    let lastOptions = null;
    class MockNotification {
      constructor(options) {
        notificationCalls += 1;
        lastOptions = options;
      }
      show() {
        showCalls += 1;
        this.shown = true;
      }
      static isSupported() {
        return true;
      }
    }
    mockElectron.shell = undefined;
    mockElectron.Notification = MockNotification;
    NotificationCenter.init({ sound: false, taskbar: true, openPage: false });

    const taskbarResult = await NotificationCenter.notify(monitor, 'Price: $42', 'taskbar');
    assert.strictEqual(notificationCalls, 1, 'taskbar action must construct exactly one Notification');
    assert.strictEqual(showCalls, 1, 'Notification.show() must be called');
    assert.strictEqual(lastOptions.title, 'Example changed', 'notification title must name the monitor');
    assert.strictEqual(lastOptions.body, 'Price: $42', 'notification body must contain the added text');
    assert.deepStrictEqual(taskbarResult.triggered, ['taskbar'], 'taskbar result must report taskbar as triggered');

    // ------------------------------------------------------------------
    // 3. notify with action 'openPage' calls pagePool.showPage
    // ------------------------------------------------------------------
    const shownPages = [];
    const pagePool = {
      getPage: (url) => (url === 'https://example.com/page' ? { url } : null),
      showPage: (page) => { shownPages.push(page); },
    };
    mockElectron.shell = undefined;
    mockElectron.Notification = undefined;
    NotificationCenter.init({ sound: false, taskbar: false, openPage: true, pagePool });

    const openPageResult = await NotificationCenter.notify(monitor, 'Price: $42', 'openPage');
    assert.strictEqual(shownPages.length, 1, 'openPage action must show the pooled page once');
    assert.strictEqual(shownPages[0].url, 'https://example.com/page', 'the page shown must match the monitor URL');
    assert.deepStrictEqual(openPageResult.triggered, ['openPage'], 'openPage result must report openPage as triggered');

    // ------------------------------------------------------------------
    // 4. getAvailableMethods reports implemented vs future methods
    // ------------------------------------------------------------------
    const methods = NotificationCenter.getAvailableMethods();
    assert.deepStrictEqual(methods.available, ['sound', 'taskbar', 'openPage']);
    assert.deepStrictEqual(methods.future, ['telegram', 'android', 'sms', 'whatsapp', 'discord']);
    assert.deepStrictEqual(methods.all, [
      'sound', 'taskbar', 'openPage',
      'telegram', 'android', 'sms', 'whatsapp', 'discord',
    ]);
    assert.strictEqual(methods.isAvailable('sound'), true);
    assert.strictEqual(methods.isAvailable('taskbar'), true);
    assert.strictEqual(methods.isAvailable('openPage'), true);
    assert.strictEqual(methods.isAvailable('telegram'), false);
    assert.strictEqual(methods.isFuture('telegram'), true);
    assert.strictEqual(methods.isFuture('android'), true);
    assert.strictEqual(methods.isFuture('sms'), true);
    assert.strictEqual(methods.isFuture('whatsapp'), true);
    assert.strictEqual(methods.isFuture('discord'), true);
    assert.strictEqual(methods.isFuture('sound'), false);

    // ------------------------------------------------------------------
    // 5. isEnabled / getSettings / setSettings round trip
    // ------------------------------------------------------------------
    NotificationCenter.init({ sound: true, taskbar: false, openPage: false });
    assert.strictEqual(NotificationCenter.isEnabled(), true, 'isEnabled must be true when a method is on');

    NotificationCenter.init({ sound: false, taskbar: false, openPage: false });
    assert.strictEqual(NotificationCenter.isEnabled(), false, 'isEnabled must be false when nothing is on');

    const current = NotificationCenter.getSettings();
    assert.deepStrictEqual(current, { sound: false, taskbar: false, openPage: false });
    // getSettings() must return a copy: mutating it must not affect the module.
    current.sound = true;
    assert.strictEqual(NotificationCenter.getSettings().sound, false);

    const updated = NotificationCenter.setSettings({ taskbar: true });
    assert.strictEqual(updated.sound, false, 'setSettings must keep unset fields');
    assert.strictEqual(updated.taskbar, true, 'setSettings must apply incoming fields');
    assert.strictEqual(updated.openPage, false, 'setSettings must keep unset fields');

    // ------------------------------------------------------------------
    // 6. setAction / getAction per-monitor override
    // ------------------------------------------------------------------
    assert.strictEqual(NotificationCenter.setAction('m1', 'taskbar'), true);
    assert.strictEqual(NotificationCenter.getAction('m1'), 'taskbar');
    assert.strictEqual(NotificationCenter.getAction('unknown-monitor'), undefined);
    // An invalid action is rejected and leaves the existing override unchanged.
    assert.strictEqual(NotificationCenter.setAction('m1', 'bogus'), false);
    assert.strictEqual(NotificationCenter.getAction('m1'), 'taskbar');

    restoreElectron();
    console.log('notification-center.test.js: all notification center checks passed');
  } catch (err) {
    restoreElectron();
    console.error(err);
    process.exit(1);
  }
})();
