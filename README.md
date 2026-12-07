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

`verify` runs the unit suite plus the Electron smoke, renderer, tray, monitor, picker, history, capture, and image-cache checks. Individual checks are listed under `scripts` in `package.json`.

## History and data

- History retention defaults to **7 days** and can be changed to **14** or **30 days** from a monitor's **History** header.
- Data lives in `%APPDATA%\Driftwatch\monitors.json`.
- The store keeps a `monitors.json.bak` backup and preserves unreadable files as `monitors.json.corrupt-<timestamp>`.

## Versions and rollback

Source and portable checkpoints are kept in `versions/` and `releases/`. See [VERSIONS.md](VERSIONS.md) for how to run or restore an older release, and [CHANGELOG.md](CHANGELOG.md) for what changed.

## License

MIT
