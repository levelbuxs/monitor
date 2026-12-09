const { app, BrowserWindow, Menu, Notification, Tray, nativeImage, ipcMain, shell, screen, safeStorage } = require('electron');
const path = require('node:path');
const os = require('node:os');
const { roundedWindowRects, windowShapeForBounds } = require('./window-shape');
const Store = require('./store');
const {
  HISTORY_LIMIT,
  HISTORY_DAYS_DEFAULT,
  HISTORY_DAYS_OPTIONS,
  normalizeHistoryDays,
  pruneVersions,
} = require('./history');
const { checkUrl, normalizeText, hashText, parsePartLine, titleForUrl, cancelTitleRead, USER_AGENT } = require('./monitor');
const { PICKER_SCRIPT } = require('./picker-script');
const { MULTI_PICKER_SCRIPT } = require('./picker-multi-script');
const { PICKER_STUDIO_SCRIPT } = require('./picker-studio-script');
const { registerImageProtocol, rewriteAndCache, clearImageCache } = require('./images');
const DiffText = require('./renderer/diff');
const { addedText, addedItemsText, removedItemsText, changedItemsText, addedPartsText } = require('./changes');
const domainLimit = require('./domain-limit');
const checkLog = require('./check-log');
const webhook = require('./webhook');
// v1.0.3 optional modules — all default disabled or safe no-ops so existing
// behavior is completely unchanged until a user opts in via settings.
const pagePool = require('./page-pool');
const concurrentChecker = require('./concurrent-checker');
const notificationCenter = require('./notification-center');
const monetization = require('./monetization-stub'); // all commented out, no runtime effect
const { CommunityClient } = require('./community-client');
// v1.0.4 named profiles: pure scheduling helpers + shared validation.
const {
  normalizeProfileName,
  validateProfileName,
  pauseProfileSchedule,
  resumeProfileSchedule,
} = require('./profiles.js');

const MIN_INTERVAL = 10;
const MAX_INTERVAL = 30 * 24 * 60 * 60;
const MAX_TEXT = 400000;
const MAX_HTML = 150000;
const MAX_SNAPSHOT = 4000000;
const DEFAULT_SETTLE_MS = 5000;
const MAX_PART_TEXT = 60000;
const LIGHT_TEXT_PREVIEW = 240;
const SAVE_DEBOUNCE_MS = 400;
const BROADCAST_DEBOUNCE_MS = 100;
const TICK_MS = 1000;

let mainWindow = null;
let pickerWindow = null;
let tray = null;
let traySignature = '';
let store = null;
let communityClient = null;
let ticker = null;
let isQuitting = false;
let trayHintShown = false;
const inFlight = new Set(); // monitor ids currently checking in the active profile
const inFlightRuns = new Map(); // monitor id -> { profileId, monitorId, url, token }
let saveTimer = null;
let broadcastTimer = null;
let lastBroadcastSignature = '';
const startHidden = process.argv.includes('--hidden');

app.setAppUserModelId('com.levelbuxs.driftwatch');

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(start).catch((err) => {
    console.error(err);
    app.quit();
  });

  app.on('window-all-closed', () => app.quit());
}

function start() {
  // The renderer draws its own title bar and window controls.
  Menu.setApplicationMenu(null);
  // A scale-factor change can move the native shape out of alignment even when
  // the window's DIP bounds look unchanged (for example, dragging between a
  // 100% and a 150% display).
  screen.on('display-metrics-changed', scheduleWindowShape);
  screen.on('display-added', scheduleWindowShape);
  screen.on('display-removed', scheduleWindowShape);
  store = new Store(path.join(app.getPath('userData'), 'monitors.json'));
  // Community sessions are encrypted with the operating system's credential
  // storage; only the public server origin is kept in the normal settings file.
  communityClient = new CommunityClient({
    safeStorage: safeStorage,
    sessionFile: path.join(app.getPath('userData'), 'community-session.bin'),
    getBaseUrl: () => store ? store.getSetting('communityApiUrl', '') : '',
    saveBaseUrl: (value) => { if (store) store.setSetting('communityApiUrl', value); },
  });
  // Retention is applied before the first save so the backup keeps the
  // pre-prune file.
  pruneAllMonitors();
  // Optional v1.0.2 modules: all default disabled, so existing behavior is
  // unchanged until a user opts in via settings.
  domainLimit.init(store.getSetting('domainRateLimit', {}));
  checkLog.init({ checkLog: store.getSetting('checkLog', { enabled: false, maxEntries: 200 }) });
  webhook.init({ webhooks: store.getSetting('webhooks', { enabled: false, endpoints: [] }) });
  // v1.0.3 modules: page pool (hidden background browsers for instant show),
  // concurrent checker (staggered, limited concurrency), notification center
  // (sound/taskbar/openPage + future stubs), monetization stub (commented out).
  // All default to safe values; page pool maxPages defaults to 3.
  pagePool.init({
    maxPages: store.getSetting('pagePoolMaxPages', 3),
    prewarm: store.getSetting('pagePoolPrewarm', true),
  });
  pagePool.setEnabled(store.getSetting('pagePoolEnabled', true));
  concurrentChecker.init(pagePool);
  concurrentChecker.setEnabled(store.getSetting('concurrentCheckerEnabled', true));
  concurrentChecker.setConcurrency(store.getSetting('concurrentCheckerConcurrency', 3));
  notificationCenter.init({
    sound: store.getSetting('notifySound', true),
    taskbar: store.getSetting('notifyTaskbar', true),
    openPage: store.getSetting('notifyOpenPage', false),
    pagePool,
  });
  registerImageProtocol();
  registerIpc();
  createWindow();
  createTray();

  const now = Date.now();
  store.all().forEach((m, i) => {
    m.nextCheckAt = m.paused ? null : now + 1200 + i * 900;
  });
  scheduleSave();

  ticker = setInterval(tick, TICK_MS);
}

const windowShapeTimers = new WeakMap();

function needsManualWindowShape() {
  if (process.platform !== 'win32') return false;
  const build = Number(String(os.release()).split('.')[2] || 0);
  // Windows 11 (22000+) rounds `roundedCorners` windows itself.
  return build > 0 && build < 22000;
}

function applyShapeToWindow(win) {
  if (!needsManualWindowShape() || !win || win.isDestroyed()) return;
  if (win.isMaximized() || win.isFullScreen() || win.isMinimized()) {
    try { win.setShape([]); } catch (_) {}
    return;
  }
  // setShape works in window coordinates. Electron's bounds omit part of the
  // hidden resize border, so extend the region a little; otherwise the native
  // clip can shave pixels from the right edge of the rendered page. Keep the
  // radius equal to the CSS 16px so both corners start at the same place.
  const shape = windowShapeForBounds(win.getBounds());
  try {
    win.setShape(roundedWindowRects(shape.width, shape.height, shape.radius));
  } catch (_) {
    /* setShape is experimental; a rectangular window is a safe fallback */
  }
}

function applyWindowShape() {
  applyShapeToWindow(mainWindow);
}

function scheduleShapeForWindow(win) {
  if (!win || win.isDestroyed()) return;
  const current = windowShapeTimers.get(win);
  if (current) clearTimeout(current);
  windowShapeTimers.set(
    win,
    setTimeout(() => {
      windowShapeTimers.delete(win);
      applyShapeToWindow(win);
    }, 24)
  );
}

function scheduleWindowShape() {
  scheduleShapeForWindow(mainWindow);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: '#eef2fa',
    title: 'Driftwatch',
    frame: false,
    roundedCorners: true,
    hasShadow: true,
    show: false,
    icon: path.join(__dirname, '..', 'assets', 'tray.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // A snapshot is a real page: clicking a link must open it in the browser,
  // never inside the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow ? mainWindow.webContents.getURL() : '';
    if (url === current) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
  mainWindow.once('ready-to-show', () => {
    applyWindowShape();
    if (!startHidden) mainWindow.show();
  });
  // If ready-to-show is missed (a slow first paint), still show the window.
  mainWindow.webContents.on('did-finish-load', () => {
    if (!startHidden && mainWindow && !mainWindow.isVisible()) mainWindow.show();
    sendWindowState();
  });

  ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach((event) => {
    mainWindow.on(event, () => {
      sendWindowState();
      scheduleWindowShape();
    });
  });
  // Apply immediately while resizing, or the old region clips the growing edge.
  mainWindow.on('resize', applyWindowShape);
  mainWindow.on('resized', applyWindowShape);
  mainWindow.on('show', scheduleWindowShape);
  mainWindow.on('restore', scheduleWindowShape);

  // Closing the window keeps checks running: the app lives on in the tray.
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
    hintTrayOnce();
  });

  mainWindow.on('closed', () => {
    const timer = windowShapeTimers.get(mainWindow);
    if (timer) clearTimeout(timer);
    windowShapeTimers.delete(mainWindow);
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function windowStatePayload() {
  const alive = !!mainWindow && !mainWindow.isDestroyed();
  return {
    maximized: alive ? mainWindow.isMaximized() : false,
    fullScreen: alive ? mainWindow.isFullScreen() : false,
  };
}

function sendWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send('window:state', windowStatePayload());
  } catch (_) {
    /* the renderer may not be ready yet */
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  scheduleWindowShape();
}

function createTray() {
  let image = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'tray.png'));
  if (image.isEmpty()) image = nativeImage.createEmpty();
  if (!image.isEmpty()) image = image.resize({ width: 16, height: 16 });

  try {
    tray = new Tray(image);
  } catch (err) {
    console.error('Could not create the tray icon:', err.message);
    tray = null;
    return;
  }

  tray.setToolTip('Driftwatch');
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  updateTray();
}

function updateTray() {
  if (!tray || tray.isDestroyed() || !store) return;

  const monitors = store.all();
  const pausedAll = isPausedAll();
  const running = monitors.filter((m) => !m.paused).length;
  const autostart = autostartEnabled();
  const signature = monitors.length + '|' + pausedAll + '|' + running + '|' + autostart;

  tray.setToolTip(
    'Driftwatch — ' +
      (monitors.length === 0 ? 'no monitors' : monitors.length + (monitors.length === 1 ? ' monitor' : ' monitors')) +
      (pausedAll ? ', all checks paused' : '')
  );

  if (signature === traySignature) return;
  traySignature = signature;

  const status =
    monitors.length === 0
      ? 'No monitors yet'
      : pausedAll
        ? 'All checks paused'
        : running + ' of ' + monitors.length + ' running';

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Driftwatch', click: () => showMainWindow() },
      { type: 'separator' },
      { label: status, enabled: false },
      {
        label: 'Pause all monitors',
        type: 'checkbox',
        checked: pausedAll,
        // Electron hands the handler a menu-item copy whose `checked` can be
        // stale, so flip our own persisted state instead of reading it.
        click: () => setPausedAll(!isPausedAll()),
      },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: autostart,
        click: () => setAutostart(!autostartEnabled()),
      },
      { label: 'Clear image cache', click: () => clearImageCache() },
      { type: 'separator' },
      { label: 'Quit Driftwatch', click: () => quitApp() },
    ])
  );
}

function hintTrayOnce() {
  if (trayHintShown) return;
  trayHintShown = true;
  if (!Notification.isSupported()) return;
  new Notification({
    title: 'Driftwatch is still running',
    body: 'Checks continue in the system tray. Right-click the tray icon to pause or quit.',
  }).show();
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function isPausedAll() {
  return !!store && !!store.getSetting('pausedAll', false);
}

function historyDays() {
  return normalizeHistoryDays(
    store ? store.getSetting('historyDays', HISTORY_DAYS_DEFAULT) : HISTORY_DAYS_DEFAULT
  );
}

function pruneAllMonitors(days) {
  if (!store) return;
  const limit = days === undefined ? historyDays() : days;
  // Retention applies to inactive profiles too; switching back must not reveal
  // history that should already have aged out. `current` is never removed.
  for (const profile of store.allProfiles()) {
    for (const monitor of profile.monitors || []) pruneVersions(monitor, limit);
  }
}

function autostartEnabled() {
  try {
    return !!app.getLoginItemSettings().openAtLogin;
  } catch (_) {
    return false;
  }
}

function setAutostart(value) {
  try {
    app.setLoginItemSettings({ openAtLogin: !!value, args: ['--hidden'] });
  } catch (err) {
    console.error('Could not change the startup setting:', err.message);
  }
  updateTray();
}

// Saves are coalesced: a check every few seconds must not rewrite the whole
// file each time, and concurrent writes could interleave.
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (store) store.save();
  }, SAVE_DEBOUNCE_MS);
}

function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (store) store.save();
}

// State pushes are coalesced: a check start and its completion often land in
// the same second, and publicState serializes every monitor.
function scheduleBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    broadcast();
  }, BROADCAST_DEBOUNCE_MS);
}

// Truncating at a tag boundary keeps the stored snapshot parseable and avoids
// ending halfway through an element when a page is very large.
function capHtml(html, max) {
  if (html.length <= max) return html;
  const boundary = html.lastIndexOf('>', max);
  return boundary > max * 0.6 ? html.slice(0, boundary + 1) : html.slice(0, max);
}

// Parts are only worth storing when there is more than one and at least one is
// labelled: that is what lets an alert say which section changed.
function normalizeParts(rawParts, monitor) {
  if (!Array.isArray(rawParts) || rawParts.length < 2) return null;
  if (!rawParts.some((part) => part && String(part.label || '').trim())) return null;

  return rawParts.slice(0, 12).map((part) => ({
    label: String((part && part.label) || '').trim().slice(0, 60),
    text: normalizeText(part && part.text, monitor).slice(0, MAX_PART_TEXT),
  }));
}

// What the reader should extract for this monitor: one or more parts, a list of
// exclusions, or a product list.
function monitorSpec(monitor) {
  const extras = Array.isArray(monitor.extraSelectors) ? monitor.extraSelectors.filter(Boolean) : [];
  const exclude = Array.isArray(monitor.excludeSelectors) ? monitor.excludeSelectors.filter(Boolean) : [];

  if (monitor.watchMode === 'items') {
    return Object.assign(
      {
        parts: [{ selector: monitor.selector || '', label: '' }],
        exclude: exclude,
        mode: 'items',
        itemTitleSelector: monitor.itemTitleSelector || '',
        itemPriceSelector: monitor.itemPriceSelector || '',
      },
      captureOptions(monitor)
    );
  }

  const parts = [];
  if (monitor.selector) parts.push({ selector: monitor.selector, label: '' });
  extras.forEach((line) => {
    const part = parsePartLine(line);
    if (part.selector) parts.push(part);
  });
  if (!parts.length) parts.push({ selector: '', label: '' });

  return Object.assign({ parts: parts, exclude: exclude, mode: 'page' }, captureOptions(monitor));
}

// Wait/scroll/visual-snapshot controls are capture settings, not part of what is
// watched, so changing them never resets the baseline.
function captureOptions(monitor) {
  return {
    settleMs: clampSettle(monitor && monitor.settleMs),
    scroll: !!(monitor && monitor.scrollBeforeCapture),
    snapshot: !monitor || monitor.fullPageSnapshot !== false,
  };
}

function clampSettle(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_SETTLE_MS;
  return Math.max(0, Math.min(60000, n));
}

// What is being watched, as opposed to settings like the name or interval.
// Editing this starts a fresh baseline: a new selection is a new subject, not a
// change on the page.
function selectionSignature(monitor) {
  return JSON.stringify([
    monitor.url || '',
    monitor.selector || '',
    monitor.watchMode || 'page',
    monitor.extraSelectors || [],
    monitor.excludeSelectors || [],
    monitor.itemTitleSelector || '',
    monitor.itemPriceSelector || '',
  ]);
}

function passesConditions(monitor, added) {
  const conditions = monitor.conditions || {};
  const compact = String(added || '').replace(/\s/g, '');

  const minChars = Number(conditions.minAddedChars) || 0;
  if (minChars > 0 && compact.length < minChars) return false;

  const words = Array.isArray(conditions.words) ? conditions.words.filter(Boolean) : [];
  if (words.length) {
    const haystack = String(added || '').toLowerCase();
    if (!words.some((word) => haystack.includes(String(word).toLowerCase()))) return false;
  }

  const pattern = String(conditions.pattern || '').trim();
  if (pattern) {
    try {
      if (!new RegExp(pattern, 'i').test(added || '')) return false;
    } catch (_) {
      /* an invalid pattern is treated as no pattern */
    }
  }

  return true;
}

function sanitizeConditions(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    words: sanitizeWords(source.words),
    pattern: String(source.pattern || '').trim().slice(0, 200),
    minAddedChars: Math.max(0, Math.min(100000, Math.round(Number(source.minAddedChars) || 0))),
  };
}

function setPausedAll(value) {
  const paused = !!value;
  store.setSetting('pausedAll', paused);

  const now = Date.now();
  store.all().forEach((m, index) => {
    if (paused) m.nextCheckAt = null;
    else if (!m.paused) m.nextCheckAt = now + 500 + index * 400;
  });

  scheduleSave();
  updateTray();
  broadcast();
}

// The renderer only needs text to draw the watchlist. Full-page snapshots can
// be megabytes each, so they are fetched when history opens instead of being
// serialized over IPC on every state broadcast. Older versions only need a
// short preview; the newest previous copy keeps its full text for row diffs.
function lightMonitor(monitor) {
  return Object.assign({}, monitor, {
    current: monitor.current
      ? Object.assign({}, monitor.current, { html: '', snapshot: '' })
      : null,
    versions: (monitor.versions || []).map((version, index) =>
      Object.assign({}, version, {
        html: '',
        snapshot: '',
        text: index === 0 ? version.text : String(version.text || '').slice(0, LIGHT_TEXT_PREVIEW),
      })
    ),
  });
}

function publicState() {
  const activeProfileId = store ? store.activeProfileId() : null;
  return {
    monitors: store ? store.all().map(lightMonitor) : [],
    checking: Array.from(inFlight),
    pausedAll: isPausedAll(),
    historyDays: historyDays(),
    profiles: store ? store.listProfiles() : [],
    activeProfileId,
    activeProfileName: store ? store.activeProfileName() : '',
    // Explicitly communicate the v1.0.4 one-active-profile invariant; the
    // disabled Experimental UI does not imply runtime multi-profile support.
    multipleProfilesAtOnce: false,
    experimental: { runMultipleProfilesAtOnce: false, available: false },
    now: Date.now(),
  };
}

function broadcast() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const payload = publicState();
  // `now` changes every millisecond but no renderer output depends on it; the
  // one-second DOM timer refreshes relative/next times. Skip IPC + rendering
  // when every meaningful field is unchanged. Full page copies are already
  // stripped by lightMonitor, so this JSON check remains inexpensive.
  const signaturePayload = Object.assign({}, payload);
  delete signaturePayload.now;
  const signature = JSON.stringify(signaturePayload);
  if (signature === lastBroadcastSignature) return;
  lastBroadcastSignature = signature;
  mainWindow.webContents.send('state:update', payload);
}

function sanitizeUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch (_) {
    return null;
  }
}

function isWalmartUrl(value) {
  try {
    const hostname = new URL(String(value || '')).hostname.toLowerCase();
    return hostname === 'walmart.com' || hostname.endsWith('.walmart.com');
  } catch (_) {
    return false;
  }
}

function sanitizeSelectors(value, limit = 10) {
  const list = Array.isArray(value) ? value : String(value || '').split('\n');
  const out = [];
  for (const entry of list) {
    const selector = String(entry == null ? '' : entry).trim().slice(0, 300);
    if (!selector) continue;
    if (out.includes(selector)) continue;
    out.push(selector);
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizeWords(value) {
  const list = Array.isArray(value) ? value : String(value || '').split('\n');
  const out = [];
  for (const entry of list) {
    const word = String(entry == null ? '' : entry).trim().slice(0, 120);
    if (!word) continue;
    if (out.some((existing) => existing.toLowerCase() === word.toLowerCase())) continue;
    out.push(word);
    if (out.length >= 50) break;
  }
  return out;
}

function clampInterval(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 300;
  return Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n));
}

function tick() {
  if (!store) return;
  if (isPausedAll()) return;

  // Concurrency cap (default 3, clamped 1-10): never start more checks than
  // the limit allows. Up to N pages can be read in parallel instead of
  // one-at-a-time through a single hidden reader window. This is the core
  // v1.0.3 performance improvement.
  const stats = concurrentChecker.getStats();
  // When concurrent checking is toggled off, restrict in-flight checks to one.
  const concurrencyLimit = concurrentChecker.isEnabled() ? concurrentChecker.getConcurrency() : 1;

  const now = Date.now();
  for (const m of store.all()) {
    if (m.paused) continue;
    if (inFlight.has(m.id)) continue;
    if (stats.concurrentChecks >= concurrencyLimit) break;
    if (!m.nextCheckAt || m.nextCheckAt <= now) {
      const verdict = domainLimit.canCheck(m.url);
      if (!verdict.allowed) {
        // Back off instead of retrying every tick while the domain is limited.
        m.nextCheckAt = now + (verdict.waitMs || domainLimit.getSettings().minIntervalMs || 30000);
        continue;
      }
      domainLimit.recordStart(m.url);
      startCheck(m.id);
      // Refresh stats after each dispatch so we count accurately against the cap.
      const updated = concurrentChecker.getStats();
      if (updated.concurrentChecks === stats.concurrentChecks) {
        // The check didn't actually start (e.g. it was rejected internally);
        // don't count it against our limit for this tick.
      } else {
        stats.concurrentChecks = updated.concurrentChecks;
      }
    }
  }
}

// A blank monitor name should become the page title even when checks are
// paused or the first read fails, so the title is resolved independently of
// the check scheduler.
function nameMonitorFromTitle(monitor) {
  if (!monitor || !monitor.autoName || monitor.pageTitle) return;
  if (monitor.autoNameTitleTried) return;
  const id = monitor.id;
  const url = String(monitor.url || '');
  // One attempt per monitor, so a page that cannot be read does not trigger a
  // hidden title load on every failed check.
  monitor.autoNameTitleTried = true;
  scheduleSave();
  titleForUrl(url)
    .then((title) => {
      const clean = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!clean) return;
      const current = store.get(id);
      if (!current || !current.autoName || String(current.url || '') !== url) return;
      current.name = clean;
      current.pageTitle = clean.slice(0, 160);
      current.autoName = false;
      scheduleSave();
      updateTray();
      scheduleBroadcast();
    })
    .catch(() => {
      /* the hostname placeholder is a safe fallback */
    });
}

// Create a per-check cancellation token. Profile switching calls cancel(); it
// first lets `loadAndExtract` settle, then destroys that check's hidden reader.
// A cancelled result never reaches monitor mutation, notification, or check-log
// code. The `cancelled` flag also guards a result that raced with cancellation.
function createCheckCancellation() {
  return {
    cancelled: false,
    onCancel: null,
    cancel() {
      if (this.cancelled) return;
      this.cancelled = true;
      const onCancel = this.onCancel;
      if (typeof onCancel === 'function') onCancel();
    },
  };
}

// Cancel only checks belonging to `profileId`, returning their monitor ids so
// the profile scheduling logic can apply the fresh-interval-on-return rule.
function cancelInFlightChecksForProfile(profileId) {
  const cancelledMonitorIds = [];
  for (const run of inFlightRuns.values()) {
    if (run.profileId !== profileId) continue;
    cancelledMonitorIds.push(run.monitorId);
    run.token.cancel();
  }
  return cancelledMonitorIds;
}

function profileResult() {
  return {
    ok: true,
    activeProfileId: store.activeProfileId(),
    activeProfileName: store.activeProfileName(),
    profiles: store.listProfiles(),
  };
}

// Switch profiles without resetting anything. The outgoing profile is paused
// where it was; the incoming profile's inactive schedule clocks are restored.
function activateProfile(rawProfileId) {
  if (!store) return { ok: false, error: 'Store is not ready.' };
  const targetId = String(rawProfileId || '');
  const target = store.getProfile(targetId);
  if (!target) return { ok: false, error: 'That profile no longer exists.' };

  const currentId = store.activeProfileId();
  if (currentId === targetId) return profileResult();

  const switchAt = Date.now();
  let cancelledMonitorIds = [];
  if (currentId) {
    const current = store.getProfile(currentId);
    // Cancel checks only in the profile being left; checks cannot belong to an
    // inactive profile. `cancelInFlightChecksForProfile` releases their slots
    // asynchronously in checkMonitor's finally blocks.
    cancelledMonitorIds = cancelInFlightChecksForProfile(currentId);
    if (current) pauseProfileSchedule(current, switchAt, cancelledMonitorIds);
  }

  store.setActiveProfile(targetId);
  // Real elapsed time cannot shift schedules; inactive time is frozen. Use a
  // fresh return timestamp after cancellation, not caller-supplied pause time.
  resumeProfileSchedule(target, Date.now());
  scheduleSave();
  updateTray();
  scheduleBroadcast();
  return profileResult();
}

function createProfileAndSwitch(rawName) {
  if (!store) return { ok: false, error: 'Store is not ready.' };
  const name = normalizeProfileName(rawName);
  const verdict = validateProfileName(
    name,
    store.allProfiles().map((p) => ({ id: p.id, name: p.name }))
  );
  if (!verdict.ok) return { ok: false, error: verdict.error };

  let created;
  try {
    created = store.createProfile(verdict.name);
  } catch (err) {
    return { ok: false, error: err && err.message ? String(err.message) : 'Could not create profile.' };
  }
  return activateProfile(created.id);
}

async function checkMonitor(id) {
  const m = store.get(id);
  if (!m || m.paused || inFlight.has(id)) return;
  if (isPausedAll()) return;

  // A check always belongs to the profile that was active when it started.
  // Switching profiles cancels it before another profile can run.
  const profileId = store.activeProfileId();
  const run = {
    profileId,
    monitorId: id,
    url: String(m.url || ''),
    token: createCheckCancellation(),
  };
  inFlight.add(id);
  inFlightRuns.set(id, run);
  scheduleBroadcast();
  let recorded = false;

  // Optional check log: record when this check started so duration can be
  // computed when it finishes.
  const checkStartedAt = checkLog.isEnabled() ? Date.now() : null;

  try {
    const monitor = store.get(id);
    if (!monitor) return;

    // v1.0.3: run the check through the concurrent checker, which caps
    // in-flight checks at the concurrency limit (default 3, clamp 1-10) and
    // staggers same-tick starts so checks don't all hit the network at once.
    // checkUrl() manages its own hidden reader window for page extraction;
    // the page pool is NOT used for checks themselves. It is only used to
    // surface an already-loaded page instantly when a notification asks to
    // open the webpage (see the openPage handling below).
    const spec = Object.assign(monitorSpec(monitor), {
      knownHash:
        monitor.current && monitor.current.snapshot && monitor.current.hash ? monitor.current.hash : '',
      knownHashOptions: {
        ignoreNumbers: !!monitor.ignoreNumbers,
        ignoreWords: Array.isArray(monitor.ignoreWords) ? monitor.ignoreWords : [],
      },
    });
    const result = await concurrentChecker.checkWithPool(id, monitor.url, spec, null, run.token);

    // Cancellation wins over any success/error result that raced with it. In
    // particular, do not turn a profile switch into a check error or notification.
    if (run.token.cancelled || result.cancelled) return;

    const current = store.get(id);
    if (!current) return;

    const now = Date.now();
    current.lastCheckAt = now;
    current.checkCount = (current.checkCount || 0) + 1;
    current.nextCheckAt = current.paused ? null : now + current.intervalSec * 1000;
    recorded = true;

    if (result.ok) {
      const text = normalizeText(result.text, current).slice(0, MAX_TEXT);
      const html = capHtml(rewriteAndCache(String(result.html || ''), current.url), MAX_HTML);
      const snapshotRaw = String(result.snapshotHtml || '');
      const snapshotRewritten = snapshotRaw ? rewriteAndCache(snapshotRaw, current.url) : '';
      const snapshot = snapshotRewritten ? capHtml(snapshotRewritten, MAX_SNAPSHOT) : '';
      // Compare the capped result with the rewritten markup that was actually
      // capped, not the raw archive, so URL rewrites cannot hide truncation.
      const snapshotTruncated = !!snapshotRewritten && snapshot.length < snapshotRewritten.length;
      const snapshotError = String(result.snapshotError || '');
      const snapshotCssSkipped = !!result.snapshotCssSkipped;
      const snapshotSkipped = !!result.snapshotSkipped;
      // Remember how each copy was captured, so turning the setting off later
      // does not mislabel an older full-page archive as a watched part.
      const snapshotMode = current.fullPageSnapshot === false ? 'part' : 'full';
      // A skipped archive returns no markup; keep the existing copy and its
      // capture metadata instead of replacing them with empty values.
      const existing = current.current;
      const keptSnapshot =
        snapshotSkipped && existing
          ? {
              snapshot: existing.snapshot || '',
              snapshotError: existing.snapshotError || '',
              snapshotTruncated: !!existing.snapshotTruncated,
              snapshotCssSkipped: !!existing.snapshotCssSkipped,
              snapshotMode: existing.snapshotMode || '',
            }
          : {
              snapshot,
              snapshotError,
              snapshotTruncated,
              snapshotCssSkipped,
              snapshotMode,
            };
      const items = Array.isArray(result.items) ? result.items.slice(0, 200) : null;
      const parts = normalizeParts(result.parts, current);
      const hash = hashText(text);
      current.lastError = null;
      if (result.title) current.pageTitle = result.title;
      // A monitor saved without a name is named from the page itself. Drop the
      // hostname placeholder as soon as the first real title arrives.
      if (current.autoName && current.pageTitle) {
        current.name = String(current.pageTitle).trim().slice(0, 120) || current.name;
        current.autoName = false;
      }

      if (!current.current) {
        current.current = {
          hash,
          text,
          html,
          snapshot: keptSnapshot.snapshot,
          snapshotError: keptSnapshot.snapshotError,
          snapshotTruncated: keptSnapshot.snapshotTruncated,
          snapshotCssSkipped: keptSnapshot.snapshotCssSkipped,
          snapshotMode: keptSnapshot.snapshotMode,
          items,
          parts,
          at: now,
        };
        current.status = 'ok';
      } else if (current.current.hash !== hash) {
        const previous = {
          at: current.current.at,
          hash: current.current.hash,
          text: current.current.text,
          html: current.current.html || '',
          snapshot: current.current.snapshot || '',
          snapshotError: current.current.snapshotError || '',
          snapshotTruncated: !!current.current.snapshotTruncated,
          snapshotCssSkipped: !!current.current.snapshotCssSkipped,
          snapshotMode: current.current.snapshotMode || '',
          items: current.current.items || null,
          parts: current.current.parts || null,
        };
        current.versions.unshift(previous);
        current.versions = current.versions.slice(0, HISTORY_LIMIT);
        current.current = {
          hash,
          text,
          html,
          snapshot: keptSnapshot.snapshot,
          snapshotError: keptSnapshot.snapshotError,
          snapshotTruncated: keptSnapshot.snapshotTruncated,
          snapshotCssSkipped: keptSnapshot.snapshotCssSkipped,
          snapshotMode: keptSnapshot.snapshotMode,
          items,
          parts,
          at: now,
        };
        current.status = 'changed';
        current.changes = (current.changes || 0) + 1;
        current.lastChangedAt = now;
        pruneVersions(current, historyDays());

        const itemChanges = [
          addedItemsText(previous.items, items),
          changedItemsText(previous.items, items),
          removedItemsText(previous.items, items),
        ].filter(Boolean).join('\n');
        const added = itemChanges || addedPartsText(previous.parts, parts) || addedText(previous.text, text);
        if (passesConditions(current, added)) {
          current.lastNotifiedAt = now;
          // v1.0.3: route notifications through the notification center. Three
          // delivery methods are supported, each independently toggleable:
          //   sound   - system beep
          //   taskbar - Windows taskbar / desktop notification
          //   openPage- surface the already-loaded page instantly
          // If the monitor has a specific `notifyAction`, only that method is
          // used; otherwise EVERY method whose global setting is enabled fires.
          // 'none' disables notification. Future methods (Telegram, Discord,
          // SMS, WhatsApp, Android, ...) are reserved as commented-out stubs
          // and shown greyed-out in the UI; they are not called here.
          const which = current.notifyAction || null; // null = use global toggles
          const ns = notificationCenter.getSettings();
          const wantSound = which ? which === 'sound' : !!ns.sound;
          const wantTaskbar = which ? which === 'taskbar' : !!ns.taskbar;
          const wantOpenPage = which ? which === 'openPage' : !!ns.openPage;
          const wantNone = which === 'none';
          // Per-monitor master switch: notify=false opts out entirely.
          const monitorNotify = current.notify !== false;

          if (monitorNotify && !wantNone) {
            // Sound: shell.beep(); wrapped in try/catch inside playSound().
            if (wantSound && ns.sound !== false) notificationCenter.playSound();
            // Taskbar: Electron Notification in taskbar / notification center.
            if (wantTaskbar && ns.taskbar !== false) notificationCenter.showTaskbar(current, added);
            // Open page: bring the pooled, already-loaded page to the front
            // instantly instead of opening a new session + reloading.
            if (wantOpenPage && ns.openPage !== false && pagePool.isEnabled()) {
              // acquire() reuses a warm pool page (creating one if needed) and
              // navigates it to this monitor's URL; showPage() brings it to the
              // front already loaded. release() returns it to the pool so it
              // stays warm; the window remains visible for the user.
              const showSlot = await pagePool.acquire(current.url);
              if (showSlot) {
                pagePool.showPage(showSlot.page);
                showSlot.release();
              }
            }
          }

          // Separate, additive webhook alerts (not one of the 3 local methods).
          if (webhook.isEnabled()) {
            webhook.send('change', {
              monitorId: current.id,
              monitorName: current.name,
              url: current.url,
              added: added,
              at: now,
              checkCount: current.checkCount,
            }).catch(() => {});
          }
        }
      } else {
        current.status = 'ok';
        // Keep the page copy current so the rendered view works for monitors that
        // were created before snapshots existed (and for pages that drift).
        current.current.html = html || current.current.html || '';
        if (!snapshotSkipped) {
          if (snapshot) current.current.snapshot = snapshot;
          current.current.snapshotError = snapshotError;
          current.current.snapshotTruncated = snapshotTruncated;
          current.current.snapshotCssSkipped = snapshotCssSkipped;
          current.current.snapshotMode = snapshotMode;
        }
        if (items) current.current.items = items;
        if (parts) current.current.parts = parts;
      }
    } else {
      current.status = 'error';
      current.lastError = result.error;
      // If the first check fails, still try once for the page title rather than
      // leaving a hostname placeholder forever.
      if (current.autoName && !current.pageTitle && !current.autoNameTitleTried) {
        nameMonitorFromTitle(current);
      }

      if (checkLog.isEnabled()) {
        checkLog.log({
          id: current.id,
          monitorId: current.id,
          monitorName: current.name,
          url: current.url,
          status: 'error',
          startedAt: checkStartedAt || now,
          finishedAt: now,
          durationMs: now - (checkStartedAt || now),
          bytes: 0,
          error: String(result.error || ''),
        });
      }
      // v1.0.3: notify via notification center on check error (taskbar).
      // openPage is intentionally not offered on errors — there's nothing useful
      // to show if the page failed to load. notify=false opts out.
      if (current.notify !== false && notificationCenter.getSettings().taskbar) {
        notificationCenter.showTaskbar(current, String(result.error || ''));
      }
      if (webhook.isEnabled()) {
        webhook.send('error', {
          monitorId: current.id,
          monitorName: current.name,
          url: current.url,
          added: String(result.error || ''),
          at: now,
          checkCount: current.checkCount,
        }).catch(() => {});
      }
    }

    if (checkLog.isEnabled() && result.ok) {
      checkLog.log({
        id: current.id,
        monitorId: current.id,
        monitorName: current.name,
        url: current.url,
        status: 'ok',
        startedAt: checkStartedAt || now,
        finishedAt: now,
        durationMs: now - (checkStartedAt || now),
        bytes: result.text ? result.text.length : 0,
      });
    }

    // Public product uploads are separate from page checks: a slow community
    // host never delays local history, notifications, or scheduler release.
    if (result.ok && current.shareWalmart === true && communityClient && current.watchMode === 'items') {
      communityClient.syncMonitor(current, run.profileId).catch((error) => {
        console.error('[community] could not sync monitor ' + current.id + ':', error.message);
      });
    }

    scheduleSave();
    updateTray();
    scheduleBroadcast();
  } catch (err) {
    // Profile switches reject/cancel reads; they are not check failures.
    if (run.token.cancelled || (err && err.cancelled)) return;
    const monitor = store.get(id);
    const message = err && err.message ? String(err.message) : String(err || 'Unknown error');
    console.error('Could not check monitor ' + id + ':', err);
    if (monitor) {
      const now = Date.now();
      if (!recorded) {
        monitor.lastCheckAt = now;
        monitor.checkCount = (monitor.checkCount || 0) + 1;
      }
      monitor.status = 'error';
      monitor.lastError = message.slice(0, 300);
      monitor.nextCheckAt = monitor.paused ? null : now + monitor.intervalSec * 1000;
      if (checkLog.isEnabled()) {
        checkLog.log({
          id: monitor.id,
          monitorId: monitor.id,
          monitorName: monitor.name,
          url: monitor.url,
          status: 'error',
          startedAt: checkStartedAt || now,
          finishedAt: now,
          durationMs: now - (checkStartedAt || now),
          bytes: 0,
          error: message.slice(0, 300),
        });
      }
      // v1.0.3: notify via notification center on unexpected check failure.
      if (monitor.notify !== false && notificationCenter.getSettings().taskbar) {
        notificationCenter.showTaskbar(monitor, message.slice(0, 300));
      }
      if (webhook.isEnabled()) {
        webhook.send('error', {
          monitorId: monitor.id,
          monitorName: monitor.name,
          url: monitor.url,
          added: message.slice(0, 300),
          at: now,
          checkCount: monitor.checkCount,
        }).catch(() => {});
      }
      scheduleSave();
      updateTray();
    }
    scheduleBroadcast();
  } finally {
    // Only the check that still owns a slot may release it. An older cancelled
    // async `finally` must not delete a newer check's inFlight entries.
    const ownsInFlight = inFlightRuns.get(id) === run;
    if (ownsInFlight) {
      inFlight.delete(id);
      inFlightRuns.delete(id);
    }
    // Always release per-domain accounting + in-flight slots, including cancel,
    // error, profile-switch, and missing-monitor paths. No monitor can get stuck.
    domainLimit.recordEnd(run.url);
    if (run.token.cancelled || !ownsInFlight) {
      scheduleBroadcast();
      return;
    }

    // Cancellation checks above guarantee we are still in run.profileId when
    // normal results are applied; `store.get` reads that profile's monitor.
    const monitor = store.get(id);
    if (monitor) {
      const now = Date.now();
      if (monitor.paused) monitor.nextCheckAt = null;
      else if (!monitor.nextCheckAt || monitor.nextCheckAt <= now) {
        monitor.nextCheckAt = now + monitor.intervalSec * 1000;
      }
    }
    scheduleBroadcast();
  }
}

// Checks are fire-and-forget from the scheduler and IPC handlers; keep a
// rejection from escaping as an unhandled promise.
function startCheck(id) {
  checkMonitor(id).catch((err) => {
    console.error('Could not check monitor ' + id + ':', err);
    scheduleBroadcast();
  });
}

// What was added since the previous version; removals are deliberately ignored.
function addedPreview(monitor) {
  const current = String((monitor.current && monitor.current.text) || '');
  const previous = monitor.versions && monitor.versions[0] ? String(monitor.versions[0].text || '') : '';

  if (previous) {
    const ops = DiffText.diffWords(previous.slice(0, 4000), current.slice(0, 4000));
    const added = ops
      .filter((op) => op.t === 'ins')
      .map((op) => op.v.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' ')
      .trim();
    if (added) return added;
  }

  return current.split('\n').find((line) => line.trim()) || 'New content detected';
}

function notifyChange(monitor, added) {
  if (monitor.notify === false) return;
  if (!Notification.isSupported()) return;

  const preview = added || addedPreview(monitor);
  const body = preview.length > 180 ? preview.slice(0, 177) + '…' : preview;

  const notification = new Notification({
    title: monitor.name + ' changed',
    body,
    silent: false,
  });

  notification.on('click', () => {
    showMainWindow();
    if (mainWindow) mainWindow.webContents.send('ui:open-monitor', monitor.id);
  });

  notification.show();

  if (mainWindow && mainWindow.isVisible() && !mainWindow.isFocused()) mainWindow.flashFrame(true);
}

function openPicker(rawUrl, options) {
  const settings = options || {};
  const studio = !!settings.studio;
  const multi = !studio && !!settings.multi;
  const url = sanitizeUrl(rawUrl);
  if (!url) return Promise.resolve({ ok: false, error: 'Enter the page address first, then pick an element.' });

  // The studio is about to load the same page; an outstanding title lookup is
  // no longer useful and would only compete for network and CPU.
  cancelTitleRead();
  if (pickerWindow && !pickerWindow.isDestroyed()) pickerWindow.destroy();

  return new Promise((resolve) => {
    let settled = false;
    let injected = false;
    let revealed = false;
    let revealTimer = null;
    let loadTimer = null;
    let self = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (revealTimer) clearTimeout(revealTimer);
      if (loadTimer) clearTimeout(loadTimer);
      if (self && !self.isDestroyed()) self.destroy();
      if (pickerWindow === self) pickerWindow = null;
      resolve(result);
    };

    const reveal = () => {
      if (revealed || settled) return;
      if (!self || self.isDestroyed()) return;
      revealed = true;
      try {
        self.show();
        applyShapeToWindow(self);
      } catch (_) {
        /* the window closed before it could be shown */
      }
    };

    const host = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const display = host ? screen.getDisplayMatching(host.getBounds()) : screen.getPrimaryDisplay();
    const area = display.workArea;
    const pickerWidth = Math.min(1240, Math.max(700, area.width - 48));
    const pickerHeight = Math.min(880, Math.max(500, area.height - 48));

    try {
      self = new BrowserWindow({
        width: pickerWidth,
        height: pickerHeight,
        x: Math.round(area.x + (area.width - pickerWidth) / 2),
        y: Math.round(area.y + (area.height - pickerHeight) / 2),
        minWidth: Math.min(700, pickerWidth),
        minHeight: Math.min(500, pickerHeight),
        show: false,
        title: (studio ? 'Customize on page — ' : multi ? 'Select parts — ' : 'Pick an element — ') + 'Driftwatch',
        frame: false,
        roundedCorners: true,
        hasShadow: true,
        backgroundColor: '#0f172a',
        icon: path.join(__dirname, '..', 'assets', 'tray.png'),
        webPreferences: {
          preload: path.join(__dirname, 'picker-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          // A hidden picker window is background-throttled by Chromium unless
          // this is off, which made the old picker feel like it was stuck.
          backgroundThrottling: false,
          paintWhenInitiallyHidden: true,
        },
      });
      pickerWindow = self;
    } catch (err) {
      resolve({ ok: false, error: 'Could not open the picker: ' + err.message });
      return;
    }

    const win = self;
    // The studio is normally injected at dom-ready before the page paints. The
    // fallback only shows the window if that takes unusually long, and the load
    // watchdog guarantees the form never waits forever.
    revealTimer = setTimeout(reveal, 5000);
    loadTimer = setTimeout(() => {
      finish({ ok: false, error: 'The page took too long to load. Check the address and try again.' });
    }, 30000);
    const wc = win.webContents;
    win.once('ready-to-show', () => {
      if (injected) reveal();
    });
    // Before the studio chrome exists there is no close button, so Escape must
    // still be able to cancel the frameless window.
    wc.on('before-input-event', (event, input) => {
      if (injected || input.type !== 'keyDown' || input.key !== 'Escape') return;
      event.preventDefault();
      finish({ ok: false, canceled: true });
    });
    // Shape changes are coalesced: calling setShape on every resize event is
    // expensive and made dragging the picker window stutter.
    win.on('resize', () => scheduleShapeForWindow(win));
    win.on('resized', () => scheduleShapeForWindow(win));
    win.on('show', () => scheduleShapeForWindow(win));

    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    wc.ipc.on('picker:choose', (_event, payload) => {
      finish({
        ok: true,
        selector: String((payload && payload.selector) || ''),
        text: String((payload && payload.text) || ''),
        similarSelector: String((payload && payload.similarSelector) || ''),
        similarCount: Number((payload && payload.similarCount) || 0),
        pageUrl: url,
      });
    });
    wc.ipc.on('picker:choose-many', (_event, payload) => {
      const selectors = (Array.isArray(payload && payload.selectors) ? payload.selectors : [])
        .map((entry) => ({
          selector: String((entry && entry.selector) || ''),
          text: String((entry && entry.text) || ''),
          similarSelector: String((entry && entry.similarSelector) || ''),
          similarCount: Number((entry && entry.similarCount) || 0),
        }))
        .filter((entry) => entry.selector);

      finish({ ok: true, multi: true, pageUrl: url, selectors: selectors });
    });
    wc.ipc.on('picker:studio-apply', (_event, payload) => {
      const clean = (list) =>
        (Array.isArray(list) ? list : [])
          .map((entry) => ({
            selector: String((entry && entry.selector) || ''),
            baseSelector: String((entry && entry.baseSelector) || ''),
            text: String((entry && entry.text) || ''),
            similarSelector: String((entry && entry.similarSelector) || ''),
            similarCount: Number((entry && entry.similarCount) || 0),
          }))
          .filter((entry) => entry.selector);

      finish({
        ok: true,
        studio: true,
        pageUrl: url,
        pageTitle: String((payload && payload.pageTitle) || ''),
        watch: clean(payload && payload.watch),
        ignore: clean(payload && payload.ignore),
      });
    });
    wc.ipc.on('picker:cancel', () => finish({ ok: false, canceled: true }));
    win.on('closed', () => finish({ ok: false, canceled: true }));

    // Injecting at dom-ready starts selection before images and fonts finish,
    // which is where most of the old picker's delay came from. Listening on
    // every dom-ready also recovers if a page redirects just as the studio is
    // being injected.
    const initial = settings.initial && typeof settings.initial === 'object' ? settings.initial : {};
    const clean = (value) => (Array.isArray(value) ? value.map(String).filter(Boolean).slice(0, 10) : []);
    const prelude = studio
      ? 'window.__DRIFTWATCH_STUDIO_OPTIONS__ = ' +
        JSON.stringify({
          watch: clean(initial.watch),
          ignore: clean(initial.ignore),
          mode: initial.mode === 'ignore' ? 'ignore' : initial.mode === 'watch' ? 'watch' : '',
        }) +
        ';\n'
      : '';
    const script = prelude + (studio ? PICKER_STUDIO_SCRIPT : multi ? MULTI_PICKER_SCRIPT : PICKER_SCRIPT);

    wc.on('dom-ready', () => {
      if (settled || win.isDestroyed()) return;
      wc.executeJavaScript(script, true)
        .then(() => {
          injected = true;
          if (loadTimer) {
            clearTimeout(loadTimer);
            loadTimer = null;
          }
          reveal();
        })
        .catch(() => {
          // Do not lock a dead page behind the navigation guard: tell the form
          // instead of leaving a blank picker window open.
          finish({ ok: false, error: 'The page studio could not start on this page.' });
        });
    });

    // Once the studio is on the page, a click on a page link must not replace
    // the page and throw the current selection away.
    wc.on('will-navigate', (event) => {
      if (injected) event.preventDefault();
    });

    win.loadURL(url, { userAgent: USER_AGENT }).catch((err) => {
      finish({ ok: false, error: 'Could not open the page: ' + (err && err.message ? err.message : 'unknown error') });
    });
  });
}

function registerIpc() {
  ipcMain.handle('state:get', () => publicState());

  // Community APIs are isolated behind the main process so renderer code never
  // receives the persisted bearer token or performs a raw network request.
  ipcMain.handle('community:get-account', async () => {
    if (!communityClient) return { ok: true, baseUrl: '', connected: false, user: null };
    const account = await communityClient.getAccount();
    return Object.assign({ baseUrl: communityClient.getBaseUrl() }, account);
  });
  ipcMain.handle('community:set-base-url', (_event, rawUrl) => {
    if (!communityClient) return { ok: false, error: 'Community settings are not ready.' };
    try {
      const baseUrl = communityClient.setBaseUrl(rawUrl);
      scheduleSave();
      return { ok: true, baseUrl };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('community:login', async (_event, credentials) => {
    if (!communityClient) return { ok: false, error: 'Community settings are not ready.' };
    try {
      return await communityClient.login(credentials || {});
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('community:logout', async () => {
    if (!communityClient) return { ok: true };
    try {
      return await communityClient.logout();
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('community:open-site', () => {
    const baseUrl = communityClient ? communityClient.getBaseUrl() : '';
    if (!baseUrl) return { ok: false, error: 'Set the Community site address first.' };
    shell.openExternal(baseUrl);
    return { ok: true };
  });

  // v1.0.4 profile launcher: list + create + switch. Creation + selection share
  // `activateProfile`, which pauses the outgoing profile and restores this one.
  ipcMain.handle('profile:list', () => ({
    ok: true,
    profiles: store ? store.listProfiles() : [],
    activeProfileId: store ? store.activeProfileId() : null,
  }));
  ipcMain.handle('profile:create', (_event, name) => createProfileAndSwitch(name));
  ipcMain.handle('profile:switch', (_event, id) => activateProfile(String(id || '')));

  ipcMain.handle('window:state', () => windowStatePayload());
  ipcMain.handle('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
    return windowStatePayload();
  });
  ipcMain.handle('window:toggle-maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    }
    return windowStatePayload();
  });
  ipcMain.handle('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return { ok: true };
  });

  ipcMain.handle('monitor:add', (_event, spec) => {
    const profileId = store.activeProfileId();
    if (!profileId) return { ok: false, error: 'Create a profile first.' };
    const url = sanitizeUrl(spec && spec.url);
    if (!url) return { ok: false, error: 'Please enter a valid http:// or https:// address.' };

    const name = String((spec && spec.name) || '').trim();
    const pageTitle = String((spec && spec.pageTitle) || '').trim().slice(0, 160);
    const selector = String((spec && spec.selector) || '').trim();
    const watchMode = spec && spec.watchMode === 'items' ? 'items' : 'page';
    const shareWalmart = !!(spec && spec.shareWalmart === true);
    if (watchMode === 'items' && !selector) {
      return { ok: false, error: 'Item mode needs a selector for one item, such as a product card.' };
    }
    if (shareWalmart && watchMode !== 'items') {
      return { ok: false, error: 'Walmart sharing is available only for item monitors.' };
    }
    if (shareWalmart && !isWalmartUrl(url)) {
      return { ok: false, error: 'Walmart sharing requires a walmart.com page.' };
    }

    const monitor = store.add({
      name: name || pageTitle || new URL(url).hostname,
      pageTitle: pageTitle,
      autoName: !name,
      url,
      selector: selector,
      watchMode: watchMode,
      shareWalmart: shareWalmart,
      extraSelectors: sanitizeSelectors(spec && spec.extraSelectors),
      excludeSelectors: sanitizeSelectors(spec && spec.excludeSelectors),
      itemTitleSelector: String((spec && spec.itemTitleSelector) || '').trim().slice(0, 300),
      itemPriceSelector: String((spec && spec.itemPriceSelector) || '').trim().slice(0, 300),
      settleMs: clampSettle(spec && spec.settleMs),
      scrollBeforeCapture: !(spec && spec.scrollBeforeCapture === false),
      fullPageSnapshot: !(spec && spec.fullPageSnapshot === false),
      intervalSec: clampInterval(spec && spec.intervalSec),
      notify: !(spec && spec.notify === false),
      sound: !(spec && spec.sound === false),
      ignoreNumbers: !!(spec && spec.ignoreNumbers),
      ignoreWords: sanitizeWords(spec && spec.ignoreWords),
      conditions: sanitizeConditions(spec && spec.conditions),
      status: 'pending',
      nextCheckAt: Date.now(),
    });

    if (monitor.shareWalmart && communityClient) {
      communityClient.enableSource(String(profileId) + ':' + monitor.id);
    }
    updateTray();
    scheduleBroadcast();
    // When checks run, the first read already supplies the title. Resolve it
    // separately only while the scheduler is paused, so adding a monitor never
    // loads the same page twice.
    if (monitor.autoName && !monitor.pageTitle && isPausedAll()) nameMonitorFromTitle(monitor);
    startCheck(monitor.id);
    return { ok: true, id: monitor.id };
  });

  ipcMain.handle('monitor:update', (_event, id, patch) => {
    const m = store.get(id);
    if (!m) return { ok: false, error: 'That monitor no longer exists.' };
    const next = patch || {};
    const beforeSelection = selectionSignature(m);

    const nextMode = next.watchMode !== undefined ? (next.watchMode === 'items' ? 'items' : 'page') : m.watchMode;
    const nextSelector = typeof next.selector === 'string' ? next.selector.trim() : m.selector;
    const nextUrl = typeof next.url === 'string' ? sanitizeUrl(next.url) : m.url;
    const previousShareWalmart = m.shareWalmart === true;
    const profileId = store.activeProfileId();

    // Validate the full state-changing patch before touching the live monitor.
    // A failed URL or sharing check must not leave a half-applied edit in memory.
    if (typeof next.url === 'string' && !nextUrl) {
      return { ok: false, error: 'Please enter a valid http:// or https:// address.' };
    }
    if (next.shareWalmart !== undefined && typeof next.shareWalmart !== 'boolean') {
      return { ok: false, error: 'Walmart sharing must be enabled or disabled.' };
    }
    const nextShareWalmart = next.shareWalmart !== undefined
      ? next.shareWalmart
      : (next.watchMode !== undefined && nextMode !== 'items' ? false : previousShareWalmart);
    if (nextMode === 'items' && !String(nextSelector || '').trim()) {
      return { ok: false, error: 'Item mode needs a selector for one item, such as a product card.' };
    }
    if (nextShareWalmart && nextMode !== 'items') {
      return { ok: false, error: 'Walmart sharing is available only for item monitors.' };
    }
    if (nextShareWalmart && !isWalmartUrl(nextUrl)) {
      return { ok: false, error: 'Walmart sharing requires a walmart.com page.' };
    }

    if (typeof next.name === 'string' && next.name.trim()) {
      m.name = next.name.trim();
      // A user-provided name must win over the eventual page title.
      m.autoName = false;
    }
    if (typeof next.pageTitle === 'string' && next.pageTitle.trim()) {
      m.pageTitle = next.pageTitle.trim().slice(0, 160);
    }
    if (typeof next.url === 'string') m.url = nextUrl;
    if (typeof next.selector === 'string') m.selector = next.selector.trim();
    if (next.watchMode !== undefined) m.watchMode = nextMode;
    m.shareWalmart = nextShareWalmart;
    if (next.extraSelectors !== undefined) m.extraSelectors = sanitizeSelectors(next.extraSelectors);
    if (next.excludeSelectors !== undefined) m.excludeSelectors = sanitizeSelectors(next.excludeSelectors);
    if (typeof next.itemTitleSelector === 'string') m.itemTitleSelector = next.itemTitleSelector.trim().slice(0, 300);
    if (typeof next.itemPriceSelector === 'string') m.itemPriceSelector = next.itemPriceSelector.trim().slice(0, 300);
    if (next.settleMs != null) m.settleMs = clampSettle(next.settleMs);
    if (typeof next.scrollBeforeCapture === 'boolean') m.scrollBeforeCapture = next.scrollBeforeCapture;
    if (typeof next.fullPageSnapshot === 'boolean') m.fullPageSnapshot = next.fullPageSnapshot;
    if (
      next.settleMs != null ||
      next.scrollBeforeCapture !== undefined ||
      next.fullPageSnapshot !== undefined
    ) {
      m.nextCheckAt = Date.now();
    }
    if (
      next.extraSelectors !== undefined ||
      next.excludeSelectors !== undefined ||
      next.watchMode !== undefined ||
      next.shareWalmart !== undefined ||
      next.itemTitleSelector !== undefined ||
      next.itemPriceSelector !== undefined
    ) {
      m.nextCheckAt = Date.now();
    }
    if (next.intervalSec != null) m.intervalSec = clampInterval(next.intervalSec);
    if (typeof next.notify === 'boolean') m.notify = next.notify;
    if (typeof next.sound === 'boolean') m.sound = next.sound;
    if (next.conditions !== undefined) m.conditions = sanitizeConditions(next.conditions);
    if (typeof next.ignoreNumbers === 'boolean') m.ignoreNumbers = next.ignoreNumbers;
    if (next.ignoreWords !== undefined) {
      m.ignoreWords = sanitizeWords(next.ignoreWords);
      m.nextCheckAt = Date.now();
    }
    if (typeof next.paused === 'boolean') {
      m.paused = next.paused;
      m.nextCheckAt = m.paused ? null : Date.now() + 500;
    }

    if (selectionSignature(m) !== beforeSelection) {
      // Start over from the new selection so the first check after editing does
      // not notify about text the old selector never looked at. The archive is
      // kept: silently deleting up to 100 saved versions is worse than keeping
      // old copies that the UI marks as predating the change.
      m.current = null;
      m.rebasedAt = Date.now();
      m.status = 'pending';
      m.lastError = null;
      m.nextCheckAt = m.paused ? null : Date.now();
    }

    if (!isPausedAll()) {
      m.nextCheckAt = m.paused ? null : Math.min(m.nextCheckAt || Date.now(), Date.now() + m.intervalSec * 1000);
    }

    scheduleSave();
    updateTray();
    scheduleBroadcast();
    if (!previousShareWalmart && m.shareWalmart && communityClient) {
      communityClient.enableSource(String(profileId) + ':' + m.id);
    }
    if (previousShareWalmart && !m.shareWalmart && communityClient) {
      communityClient.unshareSource(String(profileId) + ':' + m.id).catch((error) => {
        console.error('[community] could not unshare monitor ' + m.id + ':', error.message);
      });
    }
    return { ok: true };
  });

  ipcMain.handle('monitor:remove', (_event, id) => {
    const monitor = store.get(id);
    const profileId = store.activeProfileId();
    const removed = store.remove(id);
    if (removed && monitor && monitor.shareWalmart && communityClient) {
      communityClient.unshareSource(String(profileId) + ':' + monitor.id).catch((error) => {
        console.error('[community] could not unshare removed monitor ' + monitor.id + ':', error.message);
      });
    }
    updateTray();
    broadcast();
    return { ok: removed };
  });

  ipcMain.handle('monitor:check', (_event, id) => {
    const m = store.get(id);
    if (!m) return { ok: false, error: 'That monitor no longer exists.' };
    m.nextCheckAt = Date.now();
    scheduleSave();
    startCheck(id);
    return { ok: true };
  });

  ipcMain.handle('monitor:preview', async (_event, rawUrl, rawSpec, rawWords) => {
    const url = sanitizeUrl(rawUrl);
    if (!url) return { ok: false, error: 'Please enter a valid http:// or https:// address.' };

    // Build the extraction spec the same way a saved monitor is read, so the
    // Test button understands labelled parts, exclusions and item mode.
    const fields = rawSpec && typeof rawSpec === 'object' ? rawSpec : { selector: String(rawSpec || '') };
    if (fields.watchMode === 'items' && !String(fields.selector || '').trim()) {
      return { ok: false, error: 'Item mode needs a selector for one item, such as a product card.' };
    }
    const spec = monitorSpec({
      selector: String(fields.selector || '').trim(),
      watchMode: fields.watchMode === 'items' ? 'items' : 'page',
      extraSelectors: sanitizeSelectors(fields.extraSelectors),
      excludeSelectors: sanitizeSelectors(fields.excludeSelectors),
      itemTitleSelector: String(fields.itemTitleSelector || ''),
      itemPriceSelector: String(fields.itemPriceSelector || ''),
      settleMs: clampSettle(fields.settleMs),
      scrollBeforeCapture: !!fields.scrollBeforeCapture,
      fullPageSnapshot: fields.fullPageSnapshot !== false,
    });

    const result = await checkUrl(url, spec);
    if (!result.ok) return result;
    const text = normalizeText(result.text, { ignoreWords: sanitizeWords(rawWords) });
    return {
      ok: true,
      title: result.title,
      length: text.length,
      text: text.slice(0, 4000),
      itemCount: Array.isArray(result.items) ? result.items.length : 0,
      waitedMs: result.timing ? result.timing.waitedMs : 0,
      scrolled: !!(result.timing && result.timing.scrolled),
      snapshotBytes: result.snapshotHtml ? result.snapshotHtml.length : 0,
      snapshotError: result.snapshotError || '',
    };
  });

  ipcMain.handle('page:title', async (_event, rawUrl) => {
    const url = sanitizeUrl(rawUrl);
    if (!url) return { ok: false, title: '', error: 'Enter a valid http:// or https:// address.' };
    return { ok: true, title: await titleForUrl(url) };
  });

  ipcMain.handle('picker:open', (_event, rawUrl) => openPicker(rawUrl));
  ipcMain.handle('picker:open-many', (_event, rawUrl) => openPicker(rawUrl, { multi: true }));
  ipcMain.handle('picker:open-studio', (_event, rawUrl, initial) =>
    openPicker(rawUrl, { studio: true, initial: initial || {} })
  );
  ipcMain.handle('picker:cancel-current', () => {
    if (pickerWindow && !pickerWindow.isDestroyed()) pickerWindow.destroy();
    return { ok: true };
  });

  // History asks for the heavy page archives once, when it actually opens.
  ipcMain.handle('history:get', (_event, id) => {
    const monitor = store.get(id);
    if (!monitor) return { ok: false, error: 'That monitor no longer exists.' };
    return {
      ok: true,
      current: monitor.current ? Object.assign({}, monitor.current) : null,
      versions: (monitor.versions || []).map((version) => Object.assign({}, version)),
    };
  });

  ipcMain.handle('app:set-history-days', (_event, days) => {
    if (![7, 14, 30].includes(Number(days))) {
      return { ok: false, error: 'History retention must be 7, 14, or 30 days.' };
    }
    store.setSetting('historyDays', Number(days));
    pruneAllMonitors(Number(days));
    scheduleSave();
    scheduleBroadcast();
    return { ok: true, historyDays: store.getSetting('historyDays', HISTORY_DAYS_DEFAULT) };
  });

  // Optional v1.0.2 modules: each can be toggled on/off independently.
  // All default disabled so existing behavior is unchanged.

  ipcMain.handle('module:get-settings', (_event, moduleName) => {
    switch (moduleName) {
      case 'domainLimit':
        return { ok: true, settings: domainLimit.getSettings(), enabled: domainLimit.isEnabled() };
      case 'checkLog':
        return { ok: true, settings: checkLog.getSettings(), enabled: checkLog.isEnabled() };
      case 'webhook':
        return { ok: true, settings: webhook.getSettings(), enabled: webhook.isEnabled() };
      case 'pagePool':
        return { ok: true, settings: { maxPages: pagePool.getMaxPages(), enabled: pagePool.isEnabled() }, enabled: pagePool.isEnabled() };
      case 'concurrentChecker':
        return { ok: true, settings: { concurrency: concurrentChecker.getConcurrency(), enabled: concurrentChecker.isEnabled() }, enabled: concurrentChecker.isEnabled() };
      case 'notificationCenter': {
        // Strip non-cloneable references (pagePool object) before sending over IPC.
        const settings = notificationCenter.getSettings();
        const clone = Object.assign({}, settings);
        delete clone.pagePool;
        return { ok: true, settings: clone, enabled: notificationCenter.isEnabled() };
      }
      case 'monetization':
        return { ok: true, settings: monetization, enabled: false };
      default:
        return { ok: false, error: 'Unknown module: ' + moduleName };
    }
  });

  ipcMain.handle('module:set-settings', (_event, moduleName, settings) => {
    switch (moduleName) {
      case 'domainLimit':
        domainLimit.setSettings(settings);
        store.setSetting('domainRateLimit', domainLimit.getSettings());
        scheduleSave();
        return { ok: true, settings: domainLimit.getSettings(), enabled: domainLimit.isEnabled() };
      case 'checkLog':
        checkLog.setSettings(settings);
        store.setSetting('checkLog', checkLog.getSettings());
        scheduleSave();
        return { ok: true, settings: checkLog.getSettings(), enabled: checkLog.isEnabled() };
      case 'webhook':
        webhook.setSettings(settings);
        store.setSetting('webhooks', webhook.getSettings());
        scheduleSave();
        return { ok: true, settings: webhook.getSettings(), enabled: webhook.isEnabled() };
      case 'pagePool':
        if (settings && settings.maxPages !== undefined) {
          pagePool.setMaxPages(settings.maxPages);
          store.setSetting('pagePoolMaxPages', pagePool.getMaxPages());
        }
        if (settings && typeof settings.enabled === 'boolean') {
          pagePool.setEnabled(settings.enabled);
          store.setSetting('pagePoolEnabled', settings.enabled);
        }
        if (settings && typeof settings.prewarm === 'boolean') {
          store.setSetting('pagePoolPrewarm', settings.prewarm);
        }
        scheduleSave();
        return {
          ok: true,
          settings: { maxPages: pagePool.getMaxPages(), enabled: pagePool.isEnabled() },
          enabled: pagePool.isEnabled(),
        };
      case 'concurrentChecker':
        if (settings && typeof settings.enabled === 'boolean') {
          concurrentChecker.setEnabled(settings.enabled);
          store.setSetting('concurrentCheckerEnabled', concurrentChecker.isEnabled());
        }
        if (settings && settings.concurrency !== undefined) {
          concurrentChecker.setConcurrency(settings.concurrency);
          store.setSetting('concurrentCheckerConcurrency', concurrentChecker.getConcurrency());
        }
        scheduleSave();
        return {
          ok: true,
          settings: { concurrency: concurrentChecker.getConcurrency(), enabled: concurrentChecker.isEnabled() },
          enabled: concurrentChecker.isEnabled(),
        };
      case 'notificationCenter':
        notificationCenter.setSettings(settings);
        store.setSetting('notifySound', notificationCenter.getSettings().sound);
        store.setSetting('notifyTaskbar', notificationCenter.getSettings().taskbar);
        store.setSetting('notifyOpenPage', notificationCenter.getSettings().openPage);
        scheduleSave();
        return { ok: true, settings: notificationCenter.getSettings(), enabled: notificationCenter.isEnabled() };
      case 'monetization':
        // monetization is a commented-out stub; settings are accepted but not
        // acted upon at runtime. Reserved for v1.0.4+.
        store.setSetting('monetization', settings || {});
        scheduleSave();
        return { ok: true, settings: monetization, enabled: false };
      default:
        return { ok: false, error: 'Unknown module: ' + moduleName };
    }
  });

  ipcMain.handle('module:get-stats', (_event, moduleName) => {
    switch (moduleName) {
      case 'domainLimit':
        return { ok: true, stats: Object.fromEntries(domainLimit.getStats()) };
      case 'checkLog':
        return { ok: true, stats: checkLog.getStats(), logs: checkLog.getLogs() };
      case 'pagePool':
        return { ok: true, stats: pagePool.getStats() };
      case 'concurrentChecker':
        return { ok: true, stats: concurrentChecker.getStats() };
      case 'notificationCenter':
        return { ok: true, stats: notificationCenter.getAvailableMethods() };
      default:
        return { ok: false, error: 'No stats for module: ' + moduleName };
    }
  });

  ipcMain.handle('module:webhook-test', (_event, url) => {
    return webhook.test(url);
  });

  // v1.0.3: notification center IPC handlers.
  ipcMain.handle('notification:get-available-methods', () => {
    return notificationCenter.getAvailableMethods();
  });

  // Per-monitor notification action: sound | taskbar | openPage | none.
  // Stored on the monitor record as notifyAction; default comes from settings.
  ipcMain.handle('monitor:set-notify-action', (_event, id, action) => {
    const m = store.get(id);
    if (!m) return { ok: false, error: 'That monitor no longer exists.' };
    if (!['sound', 'taskbar', 'openPage', 'none'].includes(action)) {
      return { ok: false, error: 'Invalid notify action.' };
    }
    m.notifyAction = action;
    store.save();
    updateTray();
    scheduleBroadcast();
    return { ok: true, action: m.notifyAction };
  });

  ipcMain.handle('monitor:get-notify-action', (_event, id) => {
    const m = store.get(id);
    if (!m) return { ok: false, error: 'That monitor no longer exists.' };
    return { ok: true, action: m.notifyAction || null };
  });

  ipcMain.handle('app:pause-all', (_event, value) => {
    setPausedAll(!!value);
    return { ok: true };
  });

  ipcMain.handle('app:open-external', (_event, rawUrl) => {
    const url = sanitizeUrl(rawUrl);
    if (url) shell.openExternal(url);
    return { ok: !!url };
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  if (ticker) clearInterval(ticker);
  ticker = null;
  flushSave();
  // v1.0.3: destroy all pooled background BrowserWindows on quit so no
  // renderer processes are left behind.
  if (pagePool && typeof pagePool.shutdown === 'function') {
    try { pagePool.shutdown(); } catch (_) { /* best effort */ }
  }
});

app.on('will-quit', () => {
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
});
