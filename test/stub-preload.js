// Test-only stand-in for src/preload.js so the real UI can be rendered and
// inspected without a running main process.

const { contextBridge } = require('electron');

const now = Date.now();

// Card A keeps its name and only changes price (word-level highlight), card B is
// untouched and card D is brand new (whole-block highlight).
const currentHtml =
  '<div class="dw-part">' +
  '<div class="grid">' +
  '<div class="card"><span class="name">Widget A</span><span class="price">$45</span></div>' +
  '<div class="card"><span class="name">Widget B</span><span class="price">$19</span></div>' +
  '<div class="card"><span class="name">Widget D</span><span class="price">$7</span></div>' +
  '</div>' +
  '</div>';

const previousHtml =
  '<div class="dw-part">' +
  '<div class="grid">' +
  '<div class="card"><span class="name">Widget A</span><span class="price">$42</span></div>' +
  '<div class="card"><span class="name">Widget B</span><span class="price">$19</span></div>' +
  '<div class="card"><span class="name">Widget C</span><span class="price">$9</span></div>' +
  '</div>' +
  '</div>';

const monitors = [
  {
    id: 'mon-1',
    name: 'Ticket page',
    url: 'https://example.com/tickets',
    selector: '#price',
    intervalSec: 60,
    paused: false,
    notify: true,
    sound: true,
    ignoreNumbers: false,
    ignoreWords: ['2 minutes ago'],
    conditions: { words: ['lego'], pattern: '', minAddedChars: 2 },
    status: 'changed',
    lastCheckAt: now - 12000,
    nextCheckAt: now + 48000,
    changes: 2,
    current: {
      at: now - 12000,
      text: 'Price: $45\nSection A · 2 left',
      html: currentHtml,
      parts: [
        { label: 'Price', text: 'Price: $45' },
        { label: 'Stock', text: 'Section A · 2 left' },
      ],
    },
    versions: [
      {
        at: now - 60000,
        text: 'Price: $42\nSection A · 2 left',
        html: previousHtml,
        parts: [
          { label: 'Price', text: 'Price: $42' },
          { label: 'Stock', text: 'Section A · 2 left' },
        ],
      },
    ],
  },
  {
    id: 'mon-2',
    name: 'Docs changelog',
    url: 'https://example.com/docs',
    selector: '',
    intervalSec: 3600,
    paused: false,
    notify: false,
    sound: false,
    ignoreNumbers: false,
    ignoreWords: [],
    status: 'ok',
    lastCheckAt: now - 300000,
    nextCheckAt: now + 3300000,
    changes: 0,
    current: { at: now - 300000, text: 'Version 3.2 released. Fixed a bug in the parser.', html: '<p>Version 3.2 released.</p>' },
    versions: [],
  },
  {
    id: 'mon-3',
    name: 'Walmart search — LEGO',
    url: 'https://www.walmart.com/search?q=lego',
    selector: '.card',
    watchMode: 'items',
    extraSelectors: ['Rating: .rating'],
    excludeSelectors: ['.sponsored'],
    itemTitleSelector: '',
    itemPriceSelector: '',
    intervalSec: 600,
    paused: false,
    notify: true,
    sound: true,
    ignoreNumbers: false,
    ignoreWords: [],
    conditions: { words: [], pattern: '', minAddedChars: 0 },
    status: 'changed',
    lastCheckAt: now - 20000,
    nextCheckAt: now + 580000,
    changes: 1,
    current: {
      at: now - 20000,
      text: 'Widget A $45\nWidget E $12',
      html: currentHtml,
      items: [
        { key: '/a', title: 'Widget A', price: '$45' },
        { key: '/e', title: 'Widget E', price: '$12' },
      ],
    },
    versions: [
      {
        at: now - 600000,
        text: 'Widget A $42\nWidget C $9',
        html: previousHtml,
        items: [
          { key: '/a', title: 'Widget A', price: '$42' },
          { key: '/c', title: 'Widget C', price: '$9' },
        ],
      },
    ],
  },
];

// A saved full-page visual snapshot for the item monitor. It keeps the page's
// own CSS and a link, but never any scripts.
const fullPageSnapshot =
  '<!doctype html><html><head><base href="https://www.walmart.com/search?q=lego" target="_blank">' +
  '<style>.whole-page { color: rgb(1, 2, 3); }</style></head><body>' +
  '<div id="full-page" class="whole-page">Whole page snapshot</div>' +
  '<a href="/next">Next page</a></body></html>';
monitors[2].current.snapshot = fullPageSnapshot;
monitors[2].versions[0].snapshot = fullPageSnapshot;

const calls = [];
let communityBaseUrl = '';
let communityUser = null;
const listeners = [];
const windowListeners = [];
let windowMaximized = false;
let state = {
  monitors,
  checking: [],
  pausedAll: true,
  historyDays: 7,
  profiles: [{ id: 'profile-1', name: 'Default', monitorCount: monitors.length, active: true }],
  activeProfileId: 'profile-1',
  activeProfileName: 'Default',
  now: Date.now(),
};

const windowState = () => ({ maximized: windowMaximized });

contextBridge.exposeInMainWorld('api', {
  getState: async () => state,
  communityGetAccount: async () => ({ ok: true, baseUrl: communityBaseUrl, connected: !!communityUser, user: communityUser }),
  communitySetBaseUrl: async (value) => {
    calls.push({ type: 'community-set-base-url', value });
    communityBaseUrl = String(value || '');
    return { ok: true, baseUrl: communityBaseUrl };
  },
  communityLogin: async (credentials) => {
    calls.push({ type: 'community-login', credentials });
    communityUser = { id: 'community-user', username: 'Casey' };
    return { ok: true, user: communityUser };
  },
  communityLogout: async () => {
    calls.push({ type: 'community-logout' });
    communityUser = null;
    return { ok: true };
  },
  communityOpenSite: async () => ({ ok: true }),
  // Profile launcher test stand-ins; real wiring lives in src/preload.js.
  profileList: async () => ({ ok: true, profiles: state.profiles, activeProfileId: state.activeProfileId }),
  profileCreate: async (name) => ({ ok: true, activeProfileId: 'new-profile', activeProfileName: name, profiles: [] }),
  profileSwitch: async (id) => ({ ok: true, activeProfileId: id, activeProfileName: id, profiles: state.profiles }),
  getWindowState: async () => windowState(),
  windowMinimize: async () => {
    calls.push({ type: 'window-min' });
    return windowState();
  },
  windowToggleMaximize: async () => {
    calls.push({ type: 'window-max' });
    windowMaximized = !windowMaximized;
    windowListeners.forEach((listener) => listener(windowState()));
    return windowState();
  },
  windowClose: async () => {
    calls.push({ type: 'window-close' });
    return { ok: true };
  },
  onWindowState: (callback) => {
    windowListeners.push(callback);
    return () => {
      const index = windowListeners.indexOf(callback);
      if (index >= 0) windowListeners.splice(index, 1);
    };
  },
  getHistory: async (id) => {
    calls.push({ type: 'history', id });
    const monitor = monitors.find((m) => m.id === id);
    if (!monitor) return { ok: false };
    return {
      ok: true,
      current: monitor.current ? Object.assign({}, monitor.current) : null,
      versions: (monitor.versions || []).map((version) => Object.assign({}, version)),
    };
  },
  getCalls: async () => calls,
  addMonitor: async (spec) => {
    calls.push({ type: 'add', spec });
    return { ok: true, id: 'new' };
  },
  updateMonitor: async (id, patch) => {
    calls.push({ type: 'update', id, patch });
    return { ok: true };
  },
  removeMonitor: async (id) => {
    calls.push({ type: 'remove', id });
    return { ok: true };
  },
  checkNow: async (id) => {
    calls.push({ type: 'check', id });
    return { ok: true };
  },
  preview: async (url, selector, ignoreWords) => {
    calls.push({ type: 'preview', url, selector, ignoreWords });
    return {
      ok: true,
      title: 'Example page title',
      length: 12,
      text: 'Price: $45',
      waitedMs: 1200,
      scrolled: true,
      snapshotBytes: 2048,
    };
  },
  pageTitle: async (url) => {
    calls.push({ type: 'page-title', url });
    return { ok: true, title: 'Example page title' };
  },
  pickPage: async (url, initial) => {
    calls.push({ type: 'pick-page', url, initial });
    return {
      ok: true,
      studio: true,
      pageUrl: url,
      pageTitle: 'Example page title',
      watch: [
        { selector: '#price', text: 'Price: $45', similarSelector: '.product', similarCount: 3 },
        { selector: '.stock', text: '2 left', similarSelector: '', similarCount: 0 },
      ],
      ignore: [{ selector: '.sponsored', text: 'Sponsored', similarSelector: '', similarCount: 0 }],
    };
  },
  pickElement: async (url) => {
    calls.push({ type: 'pick', url });
    return {
      ok: true,
      selector: '#price',
      text: 'Price: $45',
      similarSelector: '.product',
      similarCount: 3,
    };
  },
  pickElements: async (url) => {
    calls.push({ type: 'pick-many', url });
    return {
      ok: true,
      multi: true,
      pageUrl: url,
      selectors: [
        { selector: '#price', text: 'Price: $45' },
        { selector: '.stock', text: '2 left' },
      ],
    };
  },
  setPausedAll: async (value) => {
    state = Object.assign({}, state, { pausedAll: !!value });
    listeners.forEach((listener) => listener(state));
    return { ok: true };
  },
  setHistoryDays: async (days) => {
    calls.push({ type: 'history-days', days });
    state = Object.assign({}, state, { historyDays: days });
    listeners.forEach((listener) => listener(state));
    return { ok: true, historyDays: days };
  },
  moduleGetSettings: async (moduleName) => {
    calls.push({ type: 'module-get-settings', moduleName });
    state.modules = state.modules || {};
    const mod = state.modules[moduleName] || { enabled: false, settings: {} };
    return { ok: true, enabled: mod.enabled, settings: mod.settings };
  },
  moduleSetSettings: async (moduleName, settings) => {
    calls.push({ type: 'module-set-settings', moduleName, settings });
    state.modules = state.modules || {};
    state.modules[moduleName] = { enabled: !!settings.enabled, settings: settings || {} };
    listeners.forEach((listener) => listener(state));
    return { ok: true, enabled: !!settings.enabled, settings: settings || {} };
  },
  moduleGetStats: async (moduleName) => {
    calls.push({ type: 'module-get-stats', moduleName });
    return { ok: true, stats: {} };
  },
  webhookTest: async (url) => {
    calls.push({ type: 'webhook-test', url });
    return { ok: true };
  },
  notificationGetAvailableMethods: async () => {
    calls.push({ type: 'notification-get-available-methods' });
    return {
      ok: true,
      available: ['sound', 'taskbar', 'openPage'],
      future: ['telegram', 'android', 'sms', 'whatsapp', 'discord'],
    };
  },
  monitorSetNotifyAction: async (id, action) => {
    calls.push({ type: 'monitor-set-notify-action', id, action });
    return { ok: true, action };
  },
  monitorGetNotifyAction: async (id) => {
    calls.push({ type: 'monitor-get-notify-action', id });
    return { ok: true, action: null };
  },
  setSnapshotError: async (message) => {
    if (monitors[2] && monitors[2].current) monitors[2].current.snapshotError = String(message || '');
    listeners.forEach((listener) => listener(state));
    return { ok: true };
  },
  openExternal: async (url) => {
    calls.push({ type: 'open', url });
    return { ok: true };
  },

  onState: (callback) => {
    listeners.push(callback);
    return () => {
      const index = listeners.indexOf(callback);
      if (index >= 0) listeners.splice(index, 1);
    };
  },

  onOpenMonitor: () => () => {},
});
