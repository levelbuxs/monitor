# Driftwatch

A Windows desktop app that watches web pages on a schedule, keeps a version history, and notifies you when the text you care about changes. Watch a whole page, one CSS selector, several labelled parts, or a product/item grid.

## Run from source

```powershell
npm install
npm start
```

## Build the portable app

```powershell
npm run dist
```

The portable build is written to `dist/Driftwatch-<version>-portable.exe`. It runs without installation.

## Tests

```powershell
npm run verify
```

`verify` runs the unit suite plus the Electron smoke, renderer, tray, monitor, picker, history, capture, and image-cache checks. Individual checks are listed under `scripts` in `package.json`. The separate Community service has its own test command, `npm test --prefix community`; those API tests are not included in the desktop `verify` script.

## History and data

- History retention defaults to **7 days** and can be changed to **14** or **30 days** from a monitor's **History** header.
- Data lives in `%APPDATA%\Driftwatch\monitors.json`.
- The store keeps a `monitors.json.bak` backup and preserves unreadable files as `monitors.json.corrupt-<timestamp>`.

## Optional Community website

The separate [`community/`](community/README.md) app provides registration, sign-in, opt-in Walmart product sharing, contributor stats, and a public leaderboard. It requires **Node.js 22.22+** and a Node-capable host with persistent writable storage; it is not included in the Windows portable executable and will not run on static-only hosting. Run its tests and see the deployment guide in `community/README.md` before uploading it to a host. The desktop app's **Community** button accepts the hosted site's HTTPS origin; publishing remains off unless enabled on an item monitor.

## Development handoff

Arena.ai Agent Mode contributed the Community website, realtime updates, and desktop-sharing integration recorded on this branch. For a branch-specific file map, work summary, verification results, known limitations, and next-step plan, see [`model(arena).txt`](<model(arena).txt>). This handoff describes the contribution; the source code and tests remain authoritative.

## Versions and rollback

Source and portable checkpoints are kept in `versions/` and `releases/`. See [VERSIONS.md](VERSIONS.md) for how to run or restore an older release, and [CHANGELOG.md](CHANGELOG.md) for what changed.

## License

MIT
