# Driftwatch versions

Driftwatch keeps two kinds of version checkpoints:

- **Runnable builds** in `releases/` — double-click a `Driftwatch-v<version>-portable.exe` to run that version.
- **Source snapshots** in `versions/` — extract a `Driftwatch-v<version>-source.zip` to a separate folder when you want to inspect or rebuild that version.

`versions/index.json` records every checkpoint, its date, and SHA-256 hashes. The portable `.exe` files and source zips are intentionally ignored by git so they stay local and do not bloat the repository; the git tags (`v1.0.0`, `v1.0.1`, ...) are the canonical source history.

## Current version

**v1.0.3** — concurrent checking (1-10 pages at once, default 3), background page pool, notification center (sound + taskbar + instant page open + coming-soon methods), reserved monetization stubs. Built on v1.0.2 optional modules and v1.0.1 retention + checkpointing.

## Reverting

### Run the old version

Open `releases/Driftwatch-v1.0.0-portable.exe`. It uses the same Driftwatch data folder, so it sees the same monitors. Data written by v1.0.1 stays backward compatible.

### Run the old source

1. Extract `versions/Driftwatch-v1.0.0-source.zip` into a new folder (not over this one).
2. Run `npm install` and `npm start` in that folder.

### Switch the git working tree

```powershell
git switch --detach v1.0.0   # inspect/run the old source
git switch main              # return to the latest version
```

## Your data

Driftwatch stores monitors in `%APPDATA%\Driftwatch\monitors.json`. v1.0.1 adds automatic backups in the same folder (`monitors.json.bak`) and preserves unreadable files as `monitors.json.corrupt-<timestamp>`. A manual pre-upgrade copy is also saved under `%APPDATA%\Driftwatch\backups\`.

History retention defaults to 7 days. Open a monitor's **History**, then use **Keep history → 7 / 14 / 30 days** to choose a longer window. Changing the setting takes effect immediately; pruned snapshots cannot be restored from the app.

## Creating the next checkpoint

```powershell
npm run verify
npm run dist
git add -A
git commit -m "Driftwatch 1.0.2"
git tag -a v1.0.2 -m "Driftwatch 1.0.2"
npm run checkpoint
```

`npm run checkpoint` archives the tagged source and copies the portable build into `releases/`.
