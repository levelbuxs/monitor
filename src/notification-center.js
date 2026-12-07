// Notification Center for Driftwatch v1.0.3.
//
// Delivers change/error alerts for monitors through three delivery methods:
//   - sound   : a system beep (Electron shell.beep)
//   - taskbar : a desktop / taskbar notification (Electron Notification)
//   - openPage: bring an already-loaded pooled page to the front
//
// The module keeps settings and per-monitor delivery actions in memory only.
// main.js is responsible for reading settings from the store, calling init()
// at startup and persisting any changes it wants to keep across restarts.
//
// Electron's shell and Notification are only touched inside playSound() and
// showTaskbar(), and they are read at call time (not captured at load time),
// so this module loads and is testable in plain Node where Electron is
// unavailable. Tests can monkey-patch require('electron').shell.beep and
// require('electron').Notification without re-requiring this module.

const DEFAULTS = {
  sound: true,
  taskbar: true,
  openPage: false,
};

// Delivery methods implemented in v1.0.3. These are the ones the UI may enable.
const AVAILABLE_METHODS = ['sound', 'taskbar', 'openPage'];

// Delivery methods reserved for a future release (v1.0.4+). They exist only as
// commented-out stubs so the UI can grey them out instead of offering broken
// options. See the notifyTelegram / notifyAndroid / ... stubs at the bottom.
const FUTURE_METHODS = ['telegram', 'android', 'sms', 'whatsapp', 'discord'];

const VALID_ACTIONS = ['sound', 'taskbar', 'openPage', 'none'];

// Electron is required inside playSound() and showTaskbar() rather than once
// at load time. require('electron') is cached by Node so this is cheap, and it
// lets tests swap require.cache['electron'] with a mock that exposes
// shell.beep and Notification. In plain Node Electron's shell and Notification
// are undefined, so the guards below no-op safely and a monitor check never
// fails because notifications failed.

// Current notification settings: { sound, taskbar, openPage, pagePool, ... }.
// Only sound / taskbar / openPage are normalized to booleans; anything else
// (for example pagePool) is copied through untouched.
let settings = Object.assign({}, DEFAULTS);

// Per-monitor delivery action override: monitorId -> 'sound' | 'taskbar' |
// 'openPage' | 'none'. setAction() / getAction() read and write this map. A
// per-monitor override wins over the action passed to notify(), which wins
// over the global default derived from settings.
let actions = new Map();

// Coerce incoming settings into the known shape. Called by init() and
// setSettings() so invalid values never leave the module in a broken state.
function normalizeSettings(input) {
  const merged = Object.assign({}, DEFAULTS, input || {});
  merged.sound = !!merged.sound;
  merged.taskbar = !!merged.taskbar;
  merged.openPage = !!merged.openPage;
  return merged;
}

// Initialize (or re-initialize) the module. Called by main.js at startup with
// { sound, taskbar, openPage, pagePool, ... }. Resets the per-monitor action
// overrides so a fresh configuration starts clean.
function init(input) {
  settings = normalizeSettings(input || {});
  actions = new Map();
  return getSettings();
}

// Whether any delivery method is currently enabled. main.js can consult this
// before calling notify() so it skips notification work entirely when nothing
// is turned on.
function isEnabled() {
  return !!(settings.sound || settings.taskbar || settings.openPage);
}

// Return a copy of the current settings so callers cannot mutate the module's
// internal state through the returned object.
function getSettings() {
  return Object.assign({}, settings);
}

// Merge incoming settings over the current ones and return the normalized copy.
// main.js persists the result to the store.
function setSettings(input) {
  if (!input || typeof input !== 'object') return getSettings();
  settings = normalizeSettings(Object.assign({}, settings, input));
  return getSettings();
}

// Master on/off for all local delivery. Disabling clears every method; enabling
// restores sound + taskbar (and leaves openPage in its current state).
function setEnabled(value) {
  if (value) {
    settings.sound = true;
    settings.taskbar = true;
  } else {
    settings.sound = false;
    settings.taskbar = false;
    settings.openPage = false;
  }
  return getSettings();
}

// The global default delivery action when neither a per-monitor override nor an
// explicit action is provided. Picks the first enabled method, falling back to
// 'none' when nothing is enabled.
function defaultAction() {
  if (settings.sound) return 'sound';
  if (settings.taskbar) return 'taskbar';
  if (settings.openPage) return 'openPage';
  return 'none';
}

// Emit the system beep. Wrapped in try/catch because shell.beep() throws when
// there is no audio device or when Electron is unavailable; a failed beep must
// never interrupt a monitor check.
function playSound() {
  try {
    const electron = require('electron');
    const shell = electron && electron.shell;
    if (shell && typeof shell.beep === 'function') {
      shell.beep();
    }
  } catch (_) {
    // No audio device, or Electron unavailable: silently ignore.
  }
}

// Show a taskbar / desktop notification for a changed or failing monitor.
// Returns the Notification instance (Electron) or null when notifications are
// not supported or could not be shown. main.js can attach its own click
// handler to the returned notification if it wants to open the monitor.
function showTaskbar(monitor, added) {
  try {
    const electron = require('electron');
    const Notification = electron && electron.Notification;
    if (!Notification || typeof Notification.isSupported !== 'function') return null;
    if (!Notification.isSupported()) return null;

    const monitorName = monitor && monitor.name ? String(monitor.name) : 'Driftwatch';
    // Fall back to a generic body when nothing was added, so the notification
    // is still useful instead of showing an empty body.
    const body = added && String(added).trim() ? String(added) : 'New content detected';
    const title = monitorName + ' changed';

    const notification = new Notification({ title, body, silent: false });
    if (typeof notification.show === 'function') notification.show();
    return notification;
  } catch (_) {
    // The notification service is unavailable or permission was denied;
    // showTaskbar() must never throw.
    return null;
  }
}

// Bring an already-captured page for this monitor's URL to the front, so the
// user sees the changed page instantly instead of opening a new tab or
// reloading. pagePool is expected to expose getPage(url) -> page|null and
// showPage(page). Returns true when a pooled page was found and shown, false
// otherwise.
function openPage(pagePool, monitor) {
  try {
    if (!pagePool || !monitor) return false;
    const url = monitor.url ? String(monitor.url) : '';
    if (!url) return false;

    let page = null;
    if (typeof pagePool.getPage === 'function') {
      page = pagePool.getPage(url);
    } else if (Array.isArray(pagePool)) {
      page = pagePool.find((p) => p && (p.url === url || p.monitorUrl === url));
    }

    if (!page) return false;
    if (typeof pagePool.showPage === 'function') {
      pagePool.showPage(page);
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

// Resolve and deliver one notification for a monitor. async per the module
// interface; it resolves once the selected delivery method(s) have been
// triggered. monitor.notify === false opts the monitor out entirely.
async function notify(monitor, added, action) {
  const result = { triggered: [], skipped: [], errors: [] };

  if (!monitor || typeof monitor !== 'object') return result;
  // Master per-monitor switch: a monitor with notify: false never notifies,
  // regardless of the requested action or the global settings.
  if (monitor.notify === false) return result;

  const monitorId = monitor.id ? String(monitor.id) : undefined;

  // Resolution order: per-monitor monitor.notifyAction >
  // per-monitor override from setAction() > action passed by the caller >
  // global default derived from settings.
  const effectiveAction =
    monitor.notifyAction ||
    (monitorId ? actions.get(monitorId) : undefined) ||
    action ||
    defaultAction();

  if (effectiveAction === 'sound') {
    if (settings.sound) {
      try {
        playSound();
        result.triggered.push('sound');
      } catch (err) {
        result.errors.push('sound');
      }
    } else {
      result.skipped.push('sound');
    }
  } else if (effectiveAction === 'taskbar') {
    if (settings.taskbar) {
      try {
        showTaskbar(monitor, added);
        result.triggered.push('taskbar');
      } catch (err) {
        result.errors.push('taskbar');
      }
    } else {
      result.skipped.push('taskbar');
    }
  } else if (effectiveAction === 'openPage') {
    if (settings.openPage) {
      try {
        openPage(settings.pagePool, monitor);
        result.triggered.push('openPage');
      } catch (err) {
        result.errors.push('openPage');
      }
    } else {
      result.skipped.push('openPage');
    }
  }
  // 'none' and any unknown action intentionally trigger nothing.

  return result;
}

// Record the delivery action for a monitor so notify() prefers it over the
// global default. Returns false for an invalid monitorId or action.
function setAction(monitorId, action) {
  if (!monitorId) return false;
  if (!VALID_ACTIONS.includes(action)) return false;
  actions.set(String(monitorId), action);
  return true;
}

// Return the per-monitor delivery action previously set with setAction(), or
// undefined when no override exists (the global default applies instead).
function getAction(monitorId) {
  if (!monitorId) return undefined;
  return actions.get(String(monitorId)) || undefined;
}

// Report which delivery methods are implemented (available) versus reserved for
// a future release. The UI uses this to enable sound / taskbar / openPage
// controls and grey out Telegram, Android, SMS, WhatsApp and Discord.
function getAvailableMethods() {
  return {
    available: AVAILABLE_METHODS.slice(),
    future: FUTURE_METHODS.slice(),
    all: AVAILABLE_METHODS.concat(FUTURE_METHODS).slice(),
    isAvailable(method) { return AVAILABLE_METHODS.includes(method); },
    isFuture(method) { return FUTURE_METHODS.includes(method); },
  };
}

// ---------------------------------------------------------------------------
// Future delivery methods. NOT implemented in v1.0.3.
//
// These are deliberately commented out so they are not exported and cannot be
// called. They are reserved for v1.0.4+, when the UI can stop grey-ing them out
// and wire them to real services. Each stub documents the intended target.
//
// function notifyTelegram(monitor, added) {
//   // TODO: reserved for v1.0.4+. Not implemented.
//   // Deliver a Telegram message via the Bot API (sendMessage).
//   return Promise.resolve({ sent: false, reason: 'not implemented' });
// }
//
// function notifyAndroid(monitor, added) {
//   // TODO: reserved for v1.0.4+. Not implemented.
//   // Send a Firebase Cloud Messaging (FCM) push to an Android device.
//   return Promise.resolve({ sent: false, reason: 'not implemented' });
// }
//
// function notifySms(monitor, added) {
//   // TODO: reserved for v1.0.4+. Not implemented.
//   // Send an SMS via a third-party gateway such as Twilio.
//   return Promise.resolve({ sent: false, reason: 'not implemented' });
// }
//
// function notifyWhatsApp(monitor, added) {
//   // TODO: reserved for v1.0.4+. Not implemented.
//   // Send a WhatsApp message via the WhatsApp Business API.
//   return Promise.resolve({ sent: false, reason: 'not implemented' });
// }
//
// function notifyDiscord(monitor, added) {
//   // TODO: reserved for v1.0.4+. Not implemented.
//   // Post to a Discord channel via an incoming webhook.
//   return Promise.resolve({ sent: false, reason: 'not implemented' });
// }
// ---------------------------------------------------------------------------

module.exports = {
  init,
  isEnabled,
  notify,
  playSound,
  showTaskbar,
  openPage,
  setAction,
  getAction,
  getSettings,
  setSettings,
  setEnabled,
  getAvailableMethods,
};
