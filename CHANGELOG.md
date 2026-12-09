# Changelog

## Unreleased

### Added

- Optional standalone `community/` Node service with SQLite-backed account registration and login, salted scrypt password hashing, HttpOnly remembered sessions, same-origin/CSRF checks, rate limits, public Walmart product search, contributor stats, public profile pages, and top-10 leaderboard.
- Per-monitor **Share Walmart products with the Community** opt-in; desktop tokens are stored through Electron `safeStorage` only when **Remember me** is selected, and successful item snapshots are synced asynchronously. Turning sharing off or deleting the monitor unpublishes its feed.
- Item-monitor previews and alerts distinguish new, price-updated, and removed products, with a compact layout that keeps each change type visible.
- Server-side product create/update/remove events, public/private controls, stable owner-scoped product synchronization, last-successful-check timestamps, and explicit protection against a deleted listing reappearing on the next scrape. Limits cap each monitor snapshot at 300 items and each account at 500 active listings.
- Community API/security tests, a JSDOM website-flow smoke test against the live local service, and desktop community-client tests; root `npm run verify` now includes the Community suite, with deployment steps in `community/README.md`.
- Real-time Community updates through Server-Sent Events: public product and leaderboard changes push immediately, private account changes are delivered only to the owner, and UI refreshes are coalesced while preserving unchanged cards to minimize flicker.

### Security

- Production Community sessions use a `__Host-` Secure cookie and reject unsafe origins or cookie names; CSP and additional browser security headers are applied consistently.
- Rate-limit public API reads as well as authentication and writes; only trust forwarded client/protocol headers when explicitly enabled, and use validated rightmost proxy values.
- Bound API body/header sizes and request timeouts, restrict shared Walmart URLs and image hosts, and tighten SQLite plus remembered-token file permissions.
- Validate persisted desktop tokens, reject unsafe session-file symlinks, and atomically write owner-only token files.

### Fixed

- Validate complete monitor-update patches before changing in-memory state, so a rejected URL cannot leave a partial rename or page-title update.

## 1.0.4

### Added

- **Named profiles.** Separate monitor workspaces with their own pages, per-monitor state, history, and schedules. Create + switch profiles from a simple launcher; only one profile can be active at a time. Profiles button + currently active profile in title; Back returns to the profile you were working on and is disabled on first run. Shared app-wide settings remain shared.
- **Profile launcher.** Shown at startup + reopenable in-app. Type a new name + **Create**, or pick an existing profile + **Start**. Typing an existing profile name selects it; matching is trimmed + case-insensitive; names are unique + bounded; invalid names are rejected. No separate create box. First run starts empty.
- **Profile switching.** Leaving a profile pauses it where it was. Per-monitor paused state, page-copy history, check counts, last/next scheduling, inactive scheduling, monitor data + per-profile `nextCheckAt` progress are preserved. Inactive profiles do not check, render, schedule, prune-check, or broadcast monitor work. Scheduling time for inactive profiles is frozen; returning preserves remaining time and does not catch up time spent elsewhere. Checks in the outgoing profile are cancelled + hidden readers torn down; no cancelled check becomes an error or notification. Checks cancelled at switch time restart with a fresh full interval on return. Other checks are not cancelled.
- **Experimental placeholder.** Disabled **Run multiple profiles at once** under **Experimental**; explicitly unavailable. Runtime + persistence enforce one active profile. No simultaneous profiles.
- **v1.0.4 profile storage.** `monitors.json` moves from a flat monitor list to named profiles + `activeProfileId`. Legacy v1.0.3 monitors migrate losslessly into an active **Default** profile; shared settings + per-monitor data survive; original legacy source is copied to `monitors.json.pre-profiles-v1.0.4` when possible; `monitors.json.bak` protection remains. Empty fresh installs start profile-less. `.corrupt-*` recovery + atomic saves remain.
- **Profile checkpoint.** v1.0.4 version + changelog + version checkpoint metadata for tag `v1.0.4`, portable `Driftwatch-v1.0.4-portable.exe`, source `Driftwatch-v1.0.4-source.zip`; pushed when authorized.

### Changed

- **Scheduler scope.** `tick()` reads only active-profile monitors; checks cannot start while no profile is active. Per-domain + concurrency accounting is released on cancellation + errors; in-flight checks are tracked per run + profile; a cancelled check cannot mutate state after a profile switch.
- **Renderer state.** Broadcasts contain active-profile light monitors + profile summaries; inactive monitors aren't serialized; renderer row cache removes inactive rows; history remains lazy. Profile name + monitor ids are preserved across switches.
- **Retention.** Pruning covers every profile, including inactive profiles, while preserving `current`; history retention setting stays shared. Returning to a profile cannot reveal expired versions.
- **Uncommitted v1.0.3 fixes included in v1.0.4 checkpoint.** Webhook toggle payload preserves `webhooks.enabled` + endpoints; notification toggles use `sound` / `taskbar` / `openPage`.

### Optimized (measured + regression-tested)

- **No-op saves.** `Store.save()` returns early when serialized profiles + shared settings are unchanged + primary exists; avoids rewriting `monitors.json` + refreshing `.bak`. Benchmark numbers are reported with verification; no speedup is claimed for changed saves.
- **Broadcast coalescing + diffing.** Existing 100ms coalescing retained; broadcasts skip IPC + renderer renders when all meaningful fields are unchanged; `now` is not a broadcast trigger. Existing renderer keyed reconciliation + signatures retained; renderer receives small `lightMonitor` payloads; full snapshot/HTML + history hydrate only when needed. Full-page snapshot skipping + known-hash optimization retained.
- **Scheduler efficiency.** Only active profiles are scanned + checked; inactive profiles incur no checks / scheduling / rendering / broadcasts / image / history work; checks continue to use concurrent checking + existing snapshot optimization; history pruning no longer limited to active profile.
- **Save coalescing.** Existing 400ms coalesced saves + atomic tmp+rename + `.bak` + flush-on-quit retained. Cancellation + switching share a scheduled save; no profile-specific save storms.
- **Profile rendering.** Profile picker preserves typing + focus during routine updates; renderer updates only changed monitor rows; profiles / title update only when values differ.
- **Safe verification.** `npm test`, renderer + app + profile + picker + history + capture + image + smoke checks, full `npm run verify`, portable `npm run dist`, checkpoint artifacts + tests. No test coverage was skipped or weakened; profile storage test updates read active profile while retaining legacy flat-format fallbacks in tests. Other app-wide optimizations not proven safe + measured were not included.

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
