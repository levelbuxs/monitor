# Changelog

## 1.0.3

### Added

- **True concurrent checking.** Up to N monitor checks run at the same time instead of one-at-a-time through a single serialized reader. Setting slider `1-10`, default `3`. Checks are staggered ~200ms (clamped 100-300ms) so a burst of checks doesn't hit everything at once.
- New `checkUrlConcurrent()` in `src/monitor.js`: each check gets its own temporary hidden BrowserWindow (hardened, destroyed afterward) instead of sharing the single serialized `queue` + reader.
- **Concurrent checker** (`src/concurrent-checker.js`): `setEnabled`, `setConcurrency`, `getConcurrency`, `getStats`; `tick()` respects `isEnabled` (off → effective concurrency 1) and `concurrentChecks < concurrency`. Persists `concurrentCheckerEnabled` + `concurrentCheckerConcurrency`.
- **Background page pool** (`src/page-pool.js`): up to N hidden warm pages (default 3, clamped 1-10); `setEnabled`, `acquire`, `release`, `showPage`, `setMaxPages`, `getMaxPages`, `getStats`, `shutdown`. Pages created lazily, reused warm, navigated only when URL differs, released to pool. Persists `pagePoolEnabled`, `pagePoolMaxPages`, `pagePoolPrewarm`.
- **Notification center** (`src/notification-center.js`): `playSound`, `showTaskbar`, `openPage`, `setAction`, `getAction`, `setSettings`, `getSettings`, `getAvailableMethods`, `setEnabled`. 
- **Notification delivery rework.** On change, all enabled methods fire; if `monitor.notifyAction` is `sound` / `taskbar` / `openPage` / `none`, only that method fires; `monitor.notify=false` opts out. Three independently toggleable methods in UI: **Sound**, **Taskbar notification**, **Open web page**. Open-page shows the already-loaded pooled page instantly (`pagePool.acquire(url)` + `pagePool.showPage()` + `release()`), no new browser session + reload.
- **Greyed-out future notification methods** in UI + module stubs: Telegram, Android, SMS, WhatsApp, Discord, + any others. Not implemented; shown as "unavailable" / commented-out stubs. Reserved for v1.0.4+.
- **Monetization reserved code** (`src/monetization-stub.js`): entirely commented-out stubs for `init`, `isAuthenticated`, `startTrial`, `checkSubscription`, `gateFeature`, `showLoginPage`, payment webhooks; documents free / pro / enterprise tiers, login/signup, 14-day free trial, Stripe/PayPal, feature gating. No runtime effect. Login/signup page not built; reserved commented-out. For now Driftwatch stays free.
- Per-monitor `notifyAction` IPC (`monitor:set-notify-action`, `monitor:get-notify-action`) with renderer-ready hooks. 
- Verbose comments on all new code explaining what each line does and why.

### Changed

- `checkMonitor` always runs through `concurrentChecker.checkWithPool()`; uses concurrent checking when enabled else falls back to serialized `checkUrl`. 
- `checkMonitor` failure + error paths preserve `inFlight` safety and notify accordingly.
- Renderer settings panel adds module toggles + concurrency + notification + coming-soon sections (responsive + accessible + reduced-motion).
- `pagePool.shutdown()` runs on quit.
- `history-app` / `app-behavior` flaky retries noted; no regressions introduced (verified against v1.0.2 worktree which exhibits same flakiness).

## 1.0.2

### Added

- Optional v1.0.2 modules, all off by default so existing behavior is unchanged:
  - **Domain rate limiting** (`src/domain-limit.js`): per-host concurrency cap and minimum interval between checks, so you never hammer a single site.
  - **Check log / health** (`src/check-log.js`): ring buffer of every check result (ok/error/duration/bytes) with stats for diagnostics.
  - **Webhook alerts** (`src/webhook.js`): POST change and error previews to URLs you configure, with HMAC-SHA256 signing.
- Settings toggles for each module in the watchlist header panel, persisted in `monitors.json`.
- `module:get-settings`, `module:set-settings`, `module:get-stats`, and `module:webhook-test` IPC handlers.

### Changed

- `tick()` checks domain limits before starting a check and backs off when a host is limited.
- `checkMonitor` logs every check to the check log (when enabled) and sends webhook notifications on change/error (when enabled).
- All three modules are pure Node modules with no Electron dependency, fully unit-testable with plain `node`.

## 1.0.1

### Added

- Version checkpoints: tagged source archives in `versions/`, runnable portable builds in `releases/`, and `npm run checkpoint` to record a release.
- History retention setting with a **Keep history** control in the history modal: 7 days by default, switchable to 14 or 30 days.
- Automatic `monitors.json.bak` backups and recovery from the backup when the main data file is unreadable.
- Corrupt data files are preserved as `monitors.json.corrupt-<timestamp>` instead of being silently discarded.

### Changed

- Much smaller state broadcasts: page archives stay out of the watchlist payload, older version text is trimmed for the list, and broadcasts are coalesced.
- Watchlist rendering updates only rows whose data changed instead of rebuilding the whole list.
- Full-page snapshots are skipped when the watched text has not changed, cutting the cost of routine checks.
- History pruning now enforces the selected age window in addition to the existing markup, snapshot, and version-count budgets.
- Data saves are coalesced for checks and edits, reducing disk work during monitor changes.
- Image cache files are validated and written atomically; single-quoted `src`/`data-src` attributes are rewritten correctly.
- A failed or crashed page check always releases its in-flight state and schedules the next attempt instead of leaving a monitor stuck.
- Portable packaging uses a predictable `Driftwatch-<version>-portable.exe` name and skips the unnecessary native-module rebuild scan.
- AppUserModelID now matches the application id used by the Windows build.

### Fixed

- Windows shutdown/save handling continues to flush pending writes.
- Reduced main-thread stalls while adding monitors and checking pages.
- Prevented zero-byte cached images from being served as valid images.

## 1.0.0

- Initial desktop release: web page change monitoring, selectors, item/part tracking, schedules, notifications, page-copy history, image caching, tray controls, and portable Windows packaging.
