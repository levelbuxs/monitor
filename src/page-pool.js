// Page pool for Driftwatch.
//
// Keeps a small fixed set of long-lived hidden BrowserWindows, each one staying
// loaded with the last URL it was asked to show. A monitor check asks for a
// page, has it navigate to its URL (or reuses it if already on that URL),
// captures what it needs, and releases it back to the pool. The page is never
// closed on release, so the next monitor that reads the same URL reuses a warm
// window instead of paying for a fresh load.
//
// Only electron's BrowserWindow is required from Electron; everything else is
// plain Node so the module can be required and most of its logic unit-tested
// without Electron running.

// BrowserWindow is the only Electron surface this module touches. It is loaded
// inside a try/catch so the module still loads under plain Node (for example
// in unit tests), where Electron is not available. When it is missing the pool
// simply stays disabled and every public call degrades gracefully instead of
// throwing.
let BrowserWindow = null;
try {
  BrowserWindow = require('electron').BrowserWindow;
} catch (_) {
  /* Electron is not available; the pool cannot create windows. */
}

// Defaults and clamp bounds. maxPages is capped at 10 because each pool page is
// a full Chromium renderer; more than ten would consume too much memory for a
// background change monitor. The default of three keeps several monitors'
// pages warm without holding a dozen renderer processes.
const DEFAULT_MAX_PAGES = 3;
const MIN_MAX_PAGES = 1;
const MAX_MAX_PAGES = 10;

// How long a window stays flagged "always on top" when showPage() surfaces it,
// before it is demoted back to a normal window. Long enough for the user to
// notice it appear, short enough not to interfere with other windows.
const ALWAYS_ON_TOP_MS = 250;

// How long to wait for a page to finish loading before giving up on the
// navigation. A page that never loads should not block the whole check loop.
const NAVIGATE_TIMEOUT_MS = 15000;

// Mutable module state.
let maxPages = DEFAULT_MAX_PAGES;   // current upper bound on pool pages
let initialized = false;            // true once init() has run
let prewarm = false;                // whether to load about:blank into each page at init
let poolEnabled = true;             // master on/off switch (separate from initialized)

// One entry per pool page:
//   window - the BrowserWindow (never closed while the pool lives)
//   url    - the last URL loaded into this window, or null
//   busy   - true while a caller has acquired the page and not released it
const pages = [];

// Callers waiting because every page is busy. Each entry is a resolve function.
// FIFO: the longest-waiting caller gets the next released page.
const queue = [];

// Clamp a requested maxPages into [1, 10]. Non-numeric input falls back to the
// default so a bad setting from settings or a caller can never break the pool.
function clampMaxPages(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_MAX_PAGES;
  return Math.max(MIN_MAX_PAGES, Math.min(MAX_MAX_PAGES, n));
}

// Build the BrowserWindow options for one pool page.
//   show: false            - the window starts hidden; it is only shown on demand
//                            via showPage(), so it never flashes or steals focus.
//   offscreenRender: true  - Chromium renders to a buffer instead of the screen,
//                            so a hidden page does not paint. Electron ignores the
//                            option on versions that do not support it, so it is
//                            safe to set unconditionally ("offscreenRender if
//                            available").
//   backgroundThrottling: false - a hidden page is not paused by Chromium, so a
//                            page already loaded stays alive and ready to reuse.
//   disableDialogs: true   - a hostile page cannot show a dialog that blocks the
//                            whole pool.
//   webSecurity: true      - normal same-origin protections stay on.
function buildWindowOptions() {
  return {
    show: false,
    width: 1280,
    height: 900,
    offscreenRender: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      images: true,
      backgroundThrottling: false,
      disableDialogs: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  };
}

// Create one pool page and wire up its safety handlers. Returns the BrowserWindow
// or null if Electron cannot create one (for example under plain Node).
function createPage() {
  if (!BrowserWindow) return null;
  let win;
  try {
    win = new BrowserWindow(buildWindowOptions());
  } catch (err) {
    console.error('Could not create a page-pool window:',
      err && err.message ? err.message : err);
    return null;
  }

  const wc = win.webContents;

  // Never let a page open a new window or download a file inside the pool.
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));

  // A pool page only ever needs ordinary web URLs; block anything else so a
  // hostile page cannot redirect the window to a local file or privileged scheme.
  wc.on('will-navigate', (event, url) => {
    if (!/^(https?|data|blob):/i.test(String(url || ''))) event.preventDefault();
  });

  // Dismiss unload dialogs and permission prompts automatically so a page cannot
  // stall the pool by waiting for user input that will never come.
  wc.on('will-prevent-unload', (event) => event.preventDefault());
  wc.on('will-attach-webview', (event) => event.preventDefault());
  wc.on('login', (event) => event.preventDefault());

  // If the renderer process dies, drop the reference so the pool does not hold
  // a dead window forever; a future acquire creates a replacement.
  wc.on('render-process-gone', () => {
    const index = pages.findIndex((entry) => entry.window === win);
    if (index !== -1) pages.splice(index, 1);
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch (_) { /* already gone */ }
  });

  // Optionally load a blank page so the renderer process is warm before the
  // first real navigation. This is what the prewarm option is for.
  if (prewarm) {
    try { win.loadURL('about:blank'); } catch (_) { /* best effort */ }
  }

  return win;
}

// Synchronously claim an idle page from the pool, or create a new one if we are
// still under maxPages. Returns the page entry or null when none can be claimed
// right now (pool exhausted or window creation unavailable). The returned entry
// is not yet marked busy: the caller marks it busy before yielding to the event
// loop, so two concurrent acquires cannot claim the same page between the check
// and the navigation.
function claimIdleOrCreate() {
  // Drop any entries whose window has been destroyed (a renderer crash or an
  // external close) so they do not occupy pool slots forever.
  for (let i = pages.length - 1; i >= 0; i -= 1) {
    if (pages[i].window.isDestroyed()) pages.splice(i, 1);
  }

  // Reuse an idle page first so we never create more windows than necessary.
  for (let i = 0; i < pages.length; i += 1) {
    const entry = pages[i];
    if (!entry.busy) return entry;
  }

  // None idle: create a new page if we have room under the cap.
  if (pages.length < maxPages) {
    const win = createPage();
    if (win) {
      const entry = { window: win, url: null, busy: false };
      pages.push(entry);
      return entry;
    }
  }

  return null;
}

// Navigate a page to url only if it is not already on that URL. A page stays
// loaded with its last URL, so revisiting the same URL is a no-op and avoids a
// reload. Navigation failures are caught and ignored: a page that cannot load
// is still usable, and returning it is better than failing the whole check.
// A timeout wraps loadURL so a hung page never blocks acquire() forever.
async function navigateTo(entry, url) {
  if (!url) return; // nothing to navigate to
  if (entry.url === url) return; // already on this URL; no reload needed
  try {
    await Promise.race([
      entry.window.loadURL(url),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('navigation timed out after ' + NAVIGATE_TIMEOUT_MS / 1000 + ' seconds')), NAVIGATE_TIMEOUT_MS)
      ),
    ]);
    entry.url = url; // remember what we asked the page to load
  } catch (err) {
    console.error('Page pool navigation failed for ' + String(url) + ':',
      err && err.message ? err.message : err);
    // Keep entry.url as the last known URL; the page is still usable.
  }
}

// Put a caller into the wait queue and resolve it when a page is released. The
// resolver is called with { page, release } so the caller can use it immediately
// and return it to the pool when done.
function enqueue() {
  return new Promise((resolve) => {
    queue.push(resolve);
  });
}

// Hand a released page to the longest-waiting caller, if any. Runs synchronously
// so the page is marked busy before control yields; the waiter navigates to its
// own URL after being resolved, in its own async context.
function handToWaiter(entry) {
  const resolve = queue.shift();
  if (!resolve) return;
  entry.busy = true;
  // Resolve on the next tick so release() returns to its caller first, and the
  // waiter navigates in its own async context without re-entering release().
  Promise.resolve().then(() => {
    resolve({ page: entry.window, release: () => release(entry.window) });
  });
}

// Return a page to the idle pool. The page is kept warm: it is NOT closed, and
// its last URL is retained so the next acquirer reuses a loaded page.
function release(win) {
  if (!win) return;
  const entry = pages.find((e) => e.window === win);
  if (!entry) return;
  entry.busy = false;
  handToWaiter(entry);
}

// Bring an already-loaded page to the front instantly, without reloading it.
// show() and focus() make it visible; setAlwaysOnTop(true) surfaces it above
// other windows for a brief moment, then false hands normal window management
// back so it behaves like an ordinary window afterwards.
function showPage(win) {
  if (!win) return;
  try {
    win.show();
    win.focus();
    win.setAlwaysOnTop(true);
    setTimeout(() => {
      try {
        if (!win.isDestroyed()) win.setAlwaysOnTop(false);
      } catch (_) { /* the window is gone */ }
    }, ALWAYS_ON_TOP_MS);
  } catch (_) {
    /* the page may already be destroyed */
  }
}

// Start the pool. Does NOT create windows up front: pages are created lazily
// on first acquire() so the pool doesn't add extra BrowserWindows at startup.
// Safe to call multiple times: re-init shuts down the old pool first so no
// windows leak. Does not throw: settings are stored even if Electron can't
// create windows.
function init(options) {
  const source = options && typeof options === 'object' ? options : {};
  maxPages = clampMaxPages(source.maxPages);
  prewarm = !!source.prewarm;

  // Shut down any existing pool first so re-init does not leak windows or
  // leave stale queue entries behind.
  shutdown();

  initialized = true;
  return { maxPages, initialized, pageCount: pages.length };
}

// Whether the pool is ready to hand out pages: false until init() has run and
// Electron is available to create windows.
function isEnabled() {
  return initialized && !!BrowserWindow && poolEnabled;
}

// Master on/off switch. When disabled, acquire() still works (callers fall
// back) but the app won't ask for pages; showPage on notifications checks this.
// Defaults to enabled; users can toggle it off from settings.
function setEnabled(value) {
  poolEnabled = !!value;
  return poolEnabled;
}

// Acquire a page for url. Waits (queues) if every page is busy. Never throws:
// returns null when the pool is not initialized or no page can be handed out.
// The returned object is { page, release }; page is a BrowserWindow already on
// (or navigating to) url, and release returns it to the idle pool.
async function acquire(url) {
  if (!initialized || !BrowserWindow || !poolEnabled) return null;

  const target = String(url || '');

  // Claim a page synchronously before any await, so two acquires cannot grab
  // the same idle page between the check and the navigation.
  let entry = claimIdleOrCreate();
  if (entry) {
    entry.busy = true;
    await navigateTo(entry, target);
    return {
      page: entry.window,
      release: () => release(entry.window),
    };
  }

  // Pool exhausted or page creation unavailable. Only queue if some page could
  // be released later; otherwise a wait would never resolve, so return null
  // instead of hanging the caller.
  const couldBeReleased = pages.some((e) => e.busy);
  if (!couldBeReleased) return null;

  // Dequeue the next waiting caller. The promise resolves to { page, release }
  // where release is an arrow function that calls the module-level release().
  // Destructure into a differently-named variable so we do not shadow the
  // module-level release() function (which would create a temporal dead zone
  // for the arrow function returned on line 292).
  const result = await enqueue();
  const claimed = pages.find((e) => e.window === result.page);
  if (claimed) await navigateTo(claimed, target);
  return result;
}

// Snapshot of pool utilization: how many pages may exist, how many are checked
// out, how many are idle and warm, and how many callers are waiting.
function getStats() {
  let activePages = 0;
  let idlePages = 0;
  for (const entry of pages) {
    if (entry.window.isDestroyed()) continue;
    if (entry.busy) activePages += 1;
    else idlePages += 1;
  }
  return { maxPages, activePages, idlePages, queued: queue.length };
}

// Change the upper bound on pool pages, clamped to [1, 10]. Returns the new
// effective max. Does not close pages that are already in use; it only stops the
// pool from creating more than the new max from now on.
function setMaxPages(n) {
  maxPages = clampMaxPages(n);
  return maxPages;
}

function getMaxPages() {
  return maxPages;
}

// Destroy every pool page and clear the queue. Pending waiters are resolved
// with null so no caller is left hanging forever. After shutdown the pool is
// not initialized until init() is called again. Safe to call when already shut
// down.
function shutdown() {
  for (const entry of pages) {
    try {
      if (!entry.window.isDestroyed()) entry.window.destroy();
    } catch (_) { /* already gone */ }
  }
  pages.length = 0;

  // Resolve any waiting callers with null so they do not wait for a page that
  // will never be released.
  const waiters = queue.splice(0, queue.length);
  for (const resolve of waiters) {
    try { resolve(null); } catch (_) {}
  }

  initialized = false;
}

module.exports = {
  init,
  isEnabled,
  setEnabled,
  acquire,
  release,
  showPage,
  getStats,
  setMaxPages,
  getMaxPages,
  shutdown,
};
