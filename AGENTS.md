# Driftwatch — agent instructions

## Project overview

**Driftwatch v1.0.4** is a Windows-only desktop app that watches web pages on a schedule, keeps a version history, and notifies the user when the text they care about changes. It is an **Electron** app in **CommonJS**, package name `driftwatch`, product name `Driftwatch`, app id `com.levelbuxs.driftwatch`, license **MIT**.

- **Repo root:** `C:\Users\oskar\OneDrive\Desktop\monitor version 1F`
- **Branch:** `main`; remote `origin` = `https://github.com/levelbuxs/monitors.git`
- **Current version:** `1.0.4` (also see `CHANGELOG.md`, `VERSIONS.md`)
- **Checkpoints:** git tag `v1.0.4`, source `versions/Driftwatch-v1.0.4-source.zip`, portable `releases/Driftwatch-v1.0.4-portable.exe`, index `versions/index.json`
- **Do not revert** the v1.0.0 → v1.0.4 checkpoints unless the user explicitly asks.
- **Don't run git commit / push / tag / stash** unless the user explicitly asks.

### Features

- Watch whole pages or one CSS selector; **labelled extra parts**; **exclusions**; **item mode** (each match is an item with title/price/link); CSS picker (`picker-*`, `picker-studio-*`).
- Schedules per monitor (`intervalSec`, min 10s, max 30 days); pause per monitor + pause-all; tray; start with Windows; notifications; sound; **page-copy history** (text + cleaned markup + full-page snapshot); word-level diffs; per-part change attribution.
- **Version history retention:** 7 / 14 / 30 days, default **7 days**; also `HISTORY_LIMIT=1000`; HTML/snapshot/item/part budgets; `MAX_TEXT=400000`, `MAX_HTML=150000`, `MAX_SNAPSHOT=4000000`, `MAX_STORED_HTML_BYTES=25 MiB`, `MAX_STORED_SNAPSHOT_BYTES=30 MiB`, `MAX_PART_TEXT`.
- **Ignore:** `ignoreNumbers`, `ignoreWords`, `conditions` (`words`, `pattern`, `minAddedChars`); what-was-added alerts; invalid regex treated as no pattern.
- **Page archive:** watched markup + full-page snapshot; image cache rewriting (`driftwatch-img:`); single/double-quoted `src`/`data-src`; `data-src` wins over placeholder `src`; sidecar `.url` remote fallback; atomic writes; zero-byte files rejected; pruning.
- **Rebased selections:** changing what's watched resets baseline, keeps archive; `rebasedAt`.
- **Capture options:** `settleMs`, `scrollBeforeCapture`, `fullPageSnapshot`; `watchMode` `page` | `items`; `extraSelectors`, `excludeSelectors`, `itemTitleSelector`, `itemPriceSelector`.
- **Snapshot optimization:** skip full-page snapshot rebuild when watched text hash unchanged (`knownHash`, `knownHashOptions`, `snapshotSkipped`, `snapshotMode`, `snapshotTruncated`, `snapshotCssSkipped`, `snapshotError`); keep previous snapshot when `snapshotSkipped`.
- **Storage safety:** atomic tmp+rename saves; `monitors.json.bak`; recover from backup; preserve corrupt as `monitors.json.corrupt-<timestamp>`; pre-upgrade backups in `%APPDATA%\Driftwatch\backups`.
- **Performance:** coalesced `scheduleSave`, `scheduleBroadcast`; keyed watchlist row reconciliation; smaller `lightMonitor` broadcasts; hydrate full history only when history opens; `renderNow` / `scheduleRender`; history retention `pruneVersions`.
- **Version checkpointing:** `scripts/checkpoint.js`, `npm run checkpoint`, `npm run release`, `versions/`, `releases/`, `versions/index.json`, `VERSIONS.md`, `CHANGELOG.md`.

## Commands

```powershell
npm install
npm start                 # run Electron app
npm test                  # unit tests
npm run smoke
npm run test:ui
npm run test:tray
npm run test:app          # app-behavior
npm run test:picker
npm run test:picker-multi
npm run test:picker-studio
npm run test:profiles
npm run test:history-app
npm run test:capture
npm run test:images
npm run verify            # everything
Get-ChildItem src -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }
```

**Build portable (Windows):**

```powershell
npm run dist              # electron-builder --win portable
# output: dist/Driftwatch-<version>-portable.exe
# artifactName: Driftwatch-${version}-portable.${ext}
```

- `npm run build` — older electron-packager directory build (not the main release path).
- `npm run dist:installer` — NSIS installer (not current target; current target `win.target=portable`).
- `npm run checkpoint` — requires committed source + matching git tag; runs `git archive`, copies portable exe, writes `versions/index.json` + SHA-256.
- `npm run release` — `npm run dist && npm run checkpoint`; create + push tag only if user asks.

**Release order used for checkpoints:** commit code → commit checkpoint metadata as needed → tag `vX.Y.Z` → `npm run dist` → `npm run checkpoint` → commit `versions/index.json`. Re-point tag if checkpoint script needs the final tagged commit. Keep `releases/*.exe`, `versions/*.zip`, `dist/`, `node_modules/`, `.env*`, `.freebuff`, `threads/`, logs out of git. Binary exe + source zip can remain locally / OneDrive but are not committed.

**Packaging notes:** `npmRebuild=false`; no app icon set (Electron default); no code-signing certificate; `appId=com.levelbuxs.driftwatch`; AppUserModelID `com.levelbuxs.driftwatch`. Electron Builder may print workspace-root / no-node-modules scan / author-missed warnings; harmless when build + tests pass. Portable checkpoint sources are created with `git archive`, so uncommitted edits are not in source checkpoint.

## Source layout

### `src/`

- `main.js` — app startup, tray, windows, IPC, scheduler (`tick`, `startCheck`, `checkMonitor`, `monitorSpec`, `captureOptions`, `pruneAllMonitors`, `historyDays`), notification dispatch, check logging, webhook dispatch, version checkpoint hooks, picker windows, session hardening. Checks have `try/catch/finally`; `inFlight` always released; `nextCheckAt` always advanced; no stuck monitor.
- `profiles.js` — v1.0.4 named profile validation + scheduling helpers; pure functions for trimmed unique names, inactive-time freezing, preserved remaining schedule, cancelled-check fresh intervals. One active profile; shared app settings; disabled multi-profile experimental placeholder. Store persists per-profile monitors + shared settings; legacy flat monitors migrate to **Default**; `.pre-profiles-v1.0.4` + `.bak`. Renderer profile launcher (**Create** / **Start** / **Back** / **Profiles**); active title; `profile:list` / `profile:create` / `profile:switch`.
- `monitor.js` — hidden reader(s); `checkUrl` (serialized shared reader + queue); **`checkUrlConcurrent`** (per-check temporary hidden reader); `attempt`; `loadAndExtract`; `normalizeSpec`; `extractorSource`; `snapshotSource`; `scrollSource`; `normalizeText`; `hashText`; `titleForUrl`. Hidden reader navigation allows `http`, `https`, `data`, `blob`; deny popups/downloads; block login + insecure content; harden session.
- `concurrent-checker.js` — v1.0.3 concurrency wrapper. `init`, `isEnabled`, `setEnabled`, `checkWithPool`, `getStats`, `setConcurrency`, `getConcurrency`. **Concurrency 1-10, default 3**; `enabled` default true. Stagger ~200ms, clamped **100-300ms**. Chooses `checkUrlConcurrent` when enabled, `checkUrl` when disabled. Falls back safely; never throws; always releases `activeChecks`. Note: Chromium shared-session per-origin socket pooling may serialize requests to the **same origin**; cross-origin concurrency verified; nothing in Driftwatch itself serializes checks.
- `page-pool.js` — v1.0.3 warm hidden page pool. `init`, `isEnabled`, `setEnabled`, `acquire`, `release`, `showPage`, `getStats`, `setMaxPages`, `getMaxPages`, `shutdown`. **Pool size 1-10, default 3**; `poolEnabled`; hidden pages created lazily; reused warm; navigate only if URL differs; `navigateTo` has a 15s timeout; `showPage` `show` + `focus` + brief `setAlwaysOnTop`, **no reload**; `release` does not close. **Pool pages accelerate instant page-open on notification; checks themselves use `checkUrl` / `checkUrlConcurrent`, not pool pages.**
- `notification-center.js` — `playSound`, `showTaskbar`, `openPage`, `notify`, `setAction`, `getAction`, `setEnabled`, `setSettings`, `getSettings`, `getAvailableMethods`. **Available:** `sound`, `taskbar`, `openPage`. **Future (commented-out / greyed out):** `telegram`, `android`, `sms`, `whatsapp`, `discord` + ideas. `monitor.notify=false` opts out. `monitor.notifyAction` `sound` | `taskbar` | `openPage` | `none`. If no per-monitor action, **all globally enabled methods fire**; if per-monitor action is set, only it fires. 
- `webhook.js` — v1.0.2 optional additive webhooks. `init`, `isEnabled`, `send`, `test`, `getSettings`, `setSettings`. Events `change`, `error`. Endpoints `{ id, url, enabled, events, secret? }`. JSON payload `{ event, monitorId, monitorName, url, added, at, checkCount }`. HTTP POST; 10s timeout; 2xx success; `X-Driftwatch-Signature` HMAC-SHA256 when secret. Never throws synchronously. **Not one of the 3 local notification methods.**
- `domain-limit.js` — v1.0.2 optional per-domain rate limiting. `init`, `isEnabled`, `canCheck`, `recordStart`, `recordEnd`, `getStats`, `getSettings`, `setSettings`. Default disabled; `maxConcurrentPerDomain` 1-10 default 2; `minIntervalMs` 0-300000 default 30000. Per-hostname in-flight + interval; `recordEnd` floors at 0. `tick()` backs off when `canCheck` denies.
- `check-log.js` — v1.0.2 optional check log. `init`, `isEnabled`, `log`, `getLogs`, `clear`, `getStats`, `getSettings`, `setSettings`. Default disabled; `maxEntries` 50-1000 default 200. In-memory ring buffer, newest first, never throws. Entry `{ id, monitorId, monitorName, url, status: ok|error, startedAt, finishedAt, durationMs, bytes, error? }`. Stats `{ total, ok, error, avgDurationMs }`. `checkMonitor` logs ok/error; no persistence.
- `monetization-stub.js` — **fully commented-out, no runtime effect**; `module.exports = {}`. Planned v1.0.4+ comments: `init`, `isAuthenticated`, `startTrial`, `checkSubscription`, `gateFeature`, `showLoginPage`, `handlePaymentWebhook`. Free vs pro vs enterprise; 14-day trial; login/signup; Stripe/PayPal; feature gating; webhooks; concurrency >3; 30-day history; team sharing; API. **Do not implement without explicit plan.**
- `history.js` — `pruneVersions`, `normalizeHistoryDays`, constants. Keeps recent versions by age + budgets; `current` untouched; newest history keeps archive; older lose snapshot/html / `items` / `parts`. 
- `store.js` — JSON persistence + repair; `DEFAULTS`; `DEFAULT_SETTINGS`; `historyDays`; `pausedAll`; atomic sync `save`; backup; `load` recovery; `getSetting`; `setSetting`; `add`; `remove`. `add()` saves; `remove()` saves. `flushSave` on quit. 
- `images.js` — local image cache `%APPDATA%\Driftwatch\cache\images`; custom `driftwatch-img` protocol; `rewriteAndCache`; `clearImageCache`; atomic `.tmp` + rename; `.url` sidecars; `sniffMime`; `MAX_BYTES=5 MiB`; `MAX_PER_SNAPSHOT=80`; `MAX_INFLIGHT=4`; `MAX_FILES=3000`; `pruneCache`. 
- `picker-script.js`, `picker-multi-script.js`, `picker-studio-page.js`, `picker-studio-script.js`, `picker-preload.js`, `picker-multi` / `picker-studio` renderer flows — point-and-click CSS picking, multi-select, exclusions, studio mode, similar items, prefill/apply.
- `window-shape.js`, `changes.js`, `diff` renderer helper, `preload.js`, `renderer/*`.

### `src/renderer/`

- `app.js` — watchlist; keyed rows; summary; history modal; snapshot-first history + Changes; full hydration; retention control **Keep history 7/14/30**; `setHistoryDays`; **Optional modules panel** `.module-settings-panel`; module toggles (`domainLimit`, `checkLog`, `webhook`, `pagePool`, `concurrentChecker`); **Concurrent checking slider 1-10 default 3**; **notification toggles sound + taskbar + openPage**; greyed-out future methods; per-monitor hooks. 
- `monitor-form.js`, `monitor-form.css`, `styles.css`, `chrome.css`, `motion.css`, `index.html`, `diff.js`.
- `styles.css` includes module panel + retention + concurrency + future-method styles; responsive; reduced motion; a11y focus; contrast. 

### `test/`

Unit: `diff`, `store`, `history`, `webhook`, `check-log`, `domain-limit`, `monetization-stub`, `page-pool`, `concurrent-checker`, `notification-center`, `normalize`, `changes`, `window-shape`.  
Electron: `smoke`, `renderer-check`, `tray-check`, `app-behavior`, `picker-check`, `picker-multi-check`, `picker-studio-check`, `history-app-check`, `capture-check`, `images-check`. `stub-preload.js`, temp test helpers. New v1.0.2 + v1.0.3 unit tests are wired into `npm test`. **Don't silence, skip, delete, or weaken tests to get green; if a test looks wrong, explain why.**

## Data & persistence

- **User data:** `%APPDATA%\Driftwatch\monitors.json`, **not** this repo. Never modify or delete real user data; never create secrets in repo. 
- **Monitor fields:** `id`, `name`, `url`, `selector`, `extraSelectors`, `excludeSelectors`, `watchMode`, `itemTitleSelector`, `itemPriceSelector`, `intervalSec`, `paused`, `notify`, `sound`, `notifyAction`, `ignoreNumbers`, `ignoreWords`, `conditions`, `settleMs`, `scrollBeforeCapture`, `fullPageSnapshot`, `status`, `lastError`, `lastCheckAt`, `nextCheckAt`, `lastChangedAt`, `lastNotifiedAt`, `changes`, `checkCount`, `pageTitle`, `current`, `versions`, `rebasedAt`, `autoName`. 
- **Versions:** `versions[].at`, `hash`, `text`, `html`, `snapshot`, `items`, `parts`, `snapshotMode`, `snapshotError`, `snapshotTruncated`, `snapshotCssSkipped`. 
- **Settings:** `pausedAll`, `historyDays` (7/14/30), `domainRateLimit`, `checkLog`, `webhooks`, `pagePoolEnabled`, `pagePoolMaxPages`, `pagePoolPrewarm`, `concurrentCheckerEnabled`, `concurrentCheckerConcurrency`, `notifySound`, `notifyTaskbar`, `notifyOpenPage`, `monetization` (accepted but inert reserved key); `pagePoolMaxPages`, `concurrentCheckerConcurrency` clamped 1-10; `concurrentChecker` default enabled. 
- **Backups:** `monitors.json.bak` refreshed on save; corrupt `monitors.json` renamed `.corrupt-*`; restore from `.bak` when possible; login/session data lives in Electron session, not repo. 

## Scheduling & check pipeline

1. `tick()` every second; skip `paused`, `isPausedAll`, `inFlight`; `nextCheckAt` due; domain rate limit; concurrency `concurrentChecks < concurrencyLimit` (or 1 when disabled); `startCheck(id)`.
2. `startCheck` catches rejections. `checkMonitor` re-fetches monitor; builds `monitorSpec`; adds `knownHash` + `knownHashOptions`; calls `concurrentChecker.checkWithPool(id, url, spec, null)`. 
3. Success: `normalizeText`, `slice(MAX_TEXT)`, rewrite+cache HTML/snapshot, `capHtml`, `hashText`, `items`, `parts`, `title`, `pageTitle`, `autoName`. 
4. **No current:** create baseline. **Hash changed:** push `previous`, keep `current`, prune, compute `added` (`addedItemsText` → `changedItemsText` → `addedPartsText` → `addedText`); `passesConditions`; notify + webhook. **Unchanged:** keep current; update `html`; preserve snapshot if `snapshotSkipped`; update items/parts. 
5. Errors set `status=error`, `lastError`, schedule; error notify (not `openPage`); log; no stuck `inFlight`. 
6. Save + tray + broadcast coalesced. 

## Notifications (v1.0.3 details)

On change, when `passesConditions`, trigger according to `current.notifyAction` or global `notificationCenter` settings:

- `sound` → `playSound()` only if `ns.sound`
- `taskbar` → `showTaskbar()` only if `ns.taskbar`
- `openPage` → `pagePool.acquire(url)` + `pagePool.showPage(page)` + `release()` only if `ns.openPage`, **already loaded page shown instantly, no new session + reload**
- `none` → nothing
- unset → every enabled method
- `notify=false` → nothing local

Future `telegram`, `android`, `sms`, `whatsapp`, `discord`, and other ideas are placeholders only. 

## Known issues

- **Flaky Electron tests:** `test:app` (app-behavior; picker `Render frame was disposed`, `one window...`, picker-window timing), `test:history-app` (12s startup snapshot; retries; **also reproduces on v1.0.2 baseline**), `test:images`, `smoke`. Retry a known flaky test before diagnosing; verify regression against v1.0.2 if uncertain. No need to "fix" by weakening tests. 
- **Same-origin concurrency:** Chromium shared-session per-origin socket pooling can serialize requests to one host; cross-origin concurrency verified; concurrency across N links still limited by host. Unique sessions would break shared login; don't change lightly.
- **Sessions:** main/picker/title windows historically use `sandbox: false` in places; hidden readers + pool are hardened but `sandbox: false` still present in some windows; don't claim full sandbox hardening. AppUserModelID fixed. 
- **Original `scripts/autosync.js`:** auto-commits all changes after ~8s and pushes `origin/main`; it was paused for v1.0.1+ work. Don't run `npm run sync` / `npm run sync:once` or restart it unless the user explicitly asks. Don't push. 
- **No** `AGENTS.md` before this file; no project `CLAUDE.md`, `opencode.json`, `.opencode`, ESLint, Prettier, TypeScript, CI, app icon, code signing. 
- **Packaging:** Electron Builder prints harmless warnings; can print `EBUSY` if stale hidden test/app processes hold `dist`; kill stray `Driftwatch.exe`, `electron`, `node`, `7za` processes, clear `dist`, retry. OneDrive locks can interfere; don't delete shared user files. 

## Conventions for agents

- **Plan first** every new module before coding. Keep modules independent, individually **addable / removable**, **toggleable on/off** where applicable, default-safe / no-op when disabled. Strict file ownership when using parallel sub-agents; coordinator integrates `main.js`, `preload.js`, renderer, tests. 
- **No slop.** Build advanced, genuinely useful code; don't break existing behavior; preserve public IPC + renderer selectors; keep changes consistent with existing style; don't edit generated/dist/user data; don't add dependencies without need. 
- **Verbose comments.** From now on, comment added code: what each added line/function does, **why** it's there, and its purpose; explain non-obvious choices. 
- **Style:** CommonJS, `const`, 2-space indent, single quotes, semicolons in `src/`, match existing patterns. Windows paths with spaces must be quoted. 
- **Tests:** prefer test-first; add unit tests for pure modules; add Electron checks for real IPC/renderer; run `npm test` + targeted `test:*` + `npm run verify`. Known flaky retries. Full `npm run verify`, `npm run dist`, `node --check`, checkpoint only after code tests pass. 
- **Safety:** don't delete/reset/overwrite unfamiliar user work; check `git status` first; preserve `.bak`, `.corrupt`, checkpoint exe/source; don't leak secrets; don't run destructive git operations; don't auto-commit. 
- **Scope:** currently v1.0.3 shipped; next candidate v1.0.4 reserved for commented-out notification channels + monetization. Consider ETag/Last-Modified, visual change lens, smart ignore regions, change confidence, export, folders, check health. 

## Recovering a version

- **Run old portable exe:** `releases/Driftwatch-v1.0.0-portable.exe`, `...v1.0.1...`, `...v1.0.2...`, `...v1.0.3...`. Same Driftwatch data folder; backup `%APPDATA%\Driftwatch\monitors.json`. 
- **Source zip:** extract `versions/Driftwatch-vX.Y.Z-source.zip` to separate folder; `npm install`; `npm start`. 
- **Git:** `git switch --detach v1.0.3`; return `git switch main`. 
- **Restore data:** use `monitors.json.bak`, `monitors.json.corrupt-*`, or `%APPDATA%\Driftwatch\backups`. 
- **This repo's `VERSIONS.md`** has full checkpoint + rollback instructions. 

## OpenCode session start for this repo

```powershell
cd "C:\Users\oskar\OneDrive\Desktop\monitor version 1F"
opencode
```

New session ≠ new memory. Re-read this file, `CHANGELOG`, `VERSIONS`, `git status`, `git log`, `git diff`. `/new` starts blank; `/sessions` returns; `/compact` / `/undo` / `/redo` per OpenCode availability. `AGENTS.md` is the persistent project instruction layer. `AGENTS.md` applies in this directory and nested dirs. 
