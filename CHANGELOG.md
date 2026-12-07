# Changelog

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
