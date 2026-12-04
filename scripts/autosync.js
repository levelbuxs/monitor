#!/usr/bin/env node
'use strict';

/**
 * Driftwatch auto-sync
 *
 * Watches this repository and, a few seconds after anything changes, commits the
 * change and pushes it to origin/main (levelbuxs/monitors). No dependencies.
 *
 *   node scripts/autosync.js           watch and sync continuously
 *   node scripts/autosync.js --once    sync right now and exit
 *   node scripts/autosync.js --verbose echo log lines to the console
 *
 * Design notes
 *  - Never stages build output, dependencies, secrets or chat worktrees.
 *  - Commit identity/messages are ordinary commits, so history stays readable.
 *  - A failed push (offline, expired token) keeps the commit locally and is
 *    retried on the next change and every few minutes after that.
 *  - If the remote moved on, it rebases once and retries; a conflicted rebase
 *    is aborted and left for you rather than forcing anything.
 *  - Changes that arrive while a sync is running are queued, never dropped.
 *  - Only one watcher can run at a time (pid file in the temp folder).
 *  - Logs live outside the repo so the watcher can never trigger itself.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LOG_FILE = path.join(os.tmpdir(), 'driftwatch-autosync.log');
const PID_FILE = path.join(os.tmpdir(), 'driftwatch-autosync.pid');
const LOG_MAX_BYTES = 512 * 1024;

const DEBOUNCE_MS = Number(process.env.DRIFTWATCH_SYNC_DEBOUNCE_MS || 8000);
const RETRY_MS = Number(process.env.DRIFTWATCH_SYNC_RETRY_MS || 5 * 60 * 1000);
const ONCE = process.argv.includes('--once');
const VERBOSE = ONCE || process.argv.includes('--verbose');

// Folders that must never be committed, even if .gitignore is edited later.
const SKIP_DIRS = new Set([
  'node_modules', 'dist', '.git', '.freebuff', 'threads', 'build', 'out', '.cache',
]);
// Transient files and likely secrets: never worth a sync.
const SKIP_FILE = /(^\.env($|\.)|\.log$|\.tmp$|\.pid$|~$|^\.DS_Store$|\.pem$|\.key$|\.p12$|^id_(rsa|ed25519|ecdsa)|^credentials\.json$|^\.npmrc$)/i;
// Belt-and-braces guard applied to whatever git actually staged.
const STAGED_GUARD = [
  /^node_modules\//, /^dist\//, /^\.freebuff\//, /^threads\//, /^\.env/, /\.log$/,
  /\.pem$/, /\.key$/, /\.p12$/, /(^|\/)id_(rsa|ed25519|ecdsa)/i,
  /(^|\/)credentials\.json$/, /(^|\/)\.npmrc$/,
];
// A push the server refused because the remote branch has moved on.
const REJECTED_PUSH = /non-fast-forward|fetch first|\[rejected\]|failed to push some refs/i;

const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0', // never hang a background process on a prompt
  GCM_INTERACTIVE: 'never', // use the stored credential, never pop a dialog
};

let busy = false;
let pending = false;
let timer = null;
let retryTimer = null;

// ---------------------------------------------------------------- utilities

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > LOG_MAX_BYTES) {
      fs.writeFileSync(LOG_FILE, `${line} (log rotated)\n`);
    }
    fs.appendFileSync(LOG_FILE, `${line}\n`);
  } catch (_) {
    /* logging must never break syncing */
  }
  if (VERBOSE) process.stdout.write(`${line}\n`);
}

function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function tryGit(args, options = {}) {
  try {
    const out = execFileSync('git', args, {
      cwd: ROOT,
      env: GIT_ENV,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: options.timeout || 120000,
      windowsHide: true,
    });
    return { ok: true, out: String(out).trim(), err: '' };
  } catch (error) {
    const stderr = error && error.stderr ? String(error.stderr) : '';
    const message = stderr || (error && error.message) || 'unknown git error';
    return { ok: false, out: '', err: message };
  }
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// The lock lives in the temp folder first, outside the repo so the watcher can
// never trigger itself. If temp is unwritable, .git is the fallback: any repo we
// can commit to can hold that file, and .git is never watched.
const LOCK_FILES = [PID_FILE, path.join(ROOT, '.git', 'driftwatch-autosync.pid')];

function readLock(file) {
  try {
    return Number(fs.readFileSync(file, 'utf8').trim()) || 0;
  } catch (_) {
    return 0;
  }
}

function acquireLock() {
  for (const file of LOCK_FILES) {
    const existing = readLock(file);
    if (existing && existing !== process.pid && isAlive(existing)) return false;
  }
  for (const file of LOCK_FILES) {
    try {
      fs.writeFileSync(file, String(process.pid));
      return true;
    } catch (_) {
      /* try the next location */
    }
  }
  log('warning: no writable pid lock; running without single-instance protection');
  return true;
}

function releaseLock() {
  for (const file of LOCK_FILES) {
    if (readLock(file) !== process.pid) continue;
    try {
      fs.unlinkSync(file);
    } catch (_) {
      /* already gone */
    }
  }
}

function shouldIgnore(relativePath) {
  if (!relativePath) return false; // unknown path: treat as a real change
  const parts = String(relativePath).split(/[\\/]+/).filter(Boolean);
  if (parts.some((part) => SKIP_DIRS.has(part))) return true;
  return SKIP_FILE.test(parts[parts.length - 1] || '');
}

// ---------------------------------------------------------------- the sync

function pushOnce() {
  return tryGit(['push', 'origin', 'HEAD:refs/heads/main'], { timeout: 180000 });
}

/**
 * Push, and if the remote has moved on, rebase our commits onto it once and try
 * again. Returns true when the branch is on the remote at the end.
 */
function pushWithRecovery(reason) {
  let push = pushOnce();
  if (push.ok) {
    log(`pushed to origin/main (${reason})`);
    return true;
  }

  if (!REJECTED_PUSH.test(push.err)) {
    log(`push failed (${reason}), will retry: ${oneLine(push.err)}`);
    return false;
  }

  log(`push rejected (${reason}), fetching and rebasing onto origin/main`);
  if (!tryGit(['fetch', 'origin', 'main'], { timeout: 120000 }).ok) {
    log(`fetch failed (${reason}); keeping commits local and retrying later`);
    return false;
  }

  const rebase = tryGit(['rebase', '--autostash', 'origin/main'], { timeout: 120000 });
  if (!rebase.ok) {
    tryGit(['rebase', '--abort']);
    log(`rebase conflicted (${reason}); local commits kept for you to resolve`);
    return false;
  }

  push = pushOnce();
  if (push.ok) {
    log(`pushed to origin/main after rebase (${reason})`);
    return true;
  }
  log(`push failed after rebase (${reason}), will retry: ${oneLine(push.err)}`);
  return false;
}

function syncOnce(reason) {
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    log('skip: no .git directory here');
    return { committed: false, pushed: false, skipped: 'no .git directory here' };
  }

  // Never commit in the middle of a merge, rebase, cherry-pick or revert.
  const gitDir = path.join(ROOT, '.git');
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    if (fs.existsSync(path.join(gitDir, marker))) {
      log(`skip (${reason}): git operation in progress (${marker})`);
      return { committed: false, pushed: false, skipped: `git operation in progress (${marker})` };
    }
  }

  const branch = tryGit(['rev-parse', '--abbrev-ref', 'HEAD']).out;
  if (!branch || branch === 'HEAD') {
    log(`skip (${reason}): detached HEAD`);
    return { committed: false, pushed: false, skipped: 'detached HEAD' };
  }

  const added = tryGit(['add', '-A']);
  if (!added.ok) log(`git add failed (${reason}): ${oneLine(added.err)}`);

  // If staging failed (index lock, permissions) commit nothing rather than
  // committing whatever happened to be staged earlier. Pushing still runs.
  let staged = added.ok
    ? tryGit(['diff', '--cached', '--name-only']).out.split('\n').filter(Boolean)
    : [];

  const blocked = staged.filter((file) => STAGED_GUARD.some((rule) => rule.test(file)));
  if (blocked.length) {
    for (const file of blocked) tryGit(['reset', '-q', '--', file]);
    staged = staged.filter((file) => !blocked.includes(file));
    log(`refused to commit ${blocked.length} path(s): ${blocked.slice(0, 5).join(', ')}`);
  }

  let committed = false;
  if (staged.length) {
    const stamp = new Date().toLocaleString('en-GB', { hour12: false });
    const preview = staged.slice(0, 3).join(', ');
    const more = staged.length > 3 ? `, +${staged.length - 3} more` : '';
    const message = `Auto-sync ${stamp}: ${staged.length} file${staged.length === 1 ? '' : 's'} (${preview}${more})`;
    const result = tryGit(['commit', '-m', message]);
    if (!result.ok) {
      log(`commit failed (${reason}): ${oneLine(result.err)}`);
      return { committed: false, pushed: false, failed: true };
    }
    committed = true;
    log(`committed ${staged.length} file(s): ${preview}${more}`);
  }

  const unpushed = Number(tryGit(['rev-list', '--count', 'HEAD', '--not', '--remotes']).out || 0);
  if (!unpushed) return { committed, pushed: false, failed: !added.ok };

  if (!tryGit(['remote', 'get-url', 'origin']).ok) {
    log(`skip push (${reason}): no origin remote`);
    return { committed, pushed: false };
  }
  if (branch !== 'main') {
    log(`kept ${unpushed} commit(s) local (${reason}): branch "${branch}" is not main`);
    return { committed, pushed: false, failed: !added.ok };
  }

  const pushed = pushWithRecovery(reason);
  return { committed, pushed, failed: !pushed || !added.ok };
}

function run(reason) {
  if (busy) {
    // A change landed while a sync was in flight and the debounce timer has
    // already fired, so queue a follow-up run instead of dropping it.
    pending = true;
    return;
  }
  busy = true;
  try {
    syncOnce(reason);
  } catch (error) {
    log(`unexpected error (${reason}): ${oneLine(error && error.message)}`);
  } finally {
    busy = false;
    if (pending) {
      pending = false;
      setTimeout(() => run('follow-up'), 250);
    }
  }
}

// ---------------------------------------------------------------- watcher

function startWatch() {
  let watcher;
  try {
    watcher = fs.watch(ROOT, { recursive: true }, (_event, filename) => {
      const relative = filename ? String(filename) : '';
      if (shouldIgnore(relative)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => run('change'), DEBOUNCE_MS);
    });
  } catch (error) {
    log(`cannot watch ${ROOT}: ${oneLine(error && error.message)}`);
    process.exitCode = 1;
    return;
  }

  watcher.on('error', (error) => log(`watcher error: ${oneLine(error && error.message)}`));

  // One log line per retry tick, so "is auto-sync alive?" can be answered from
  // the log even when nothing has changed for hours.
  retryTimer = setInterval(() => {
    log('alive: heartbeat');
    run('retry');
  }, RETRY_MS);
  if (retryTimer.unref) retryTimer.unref();

  const shutdown = () => {
    log('watcher stopping');
    if (timer) clearTimeout(timer);
    if (retryTimer) clearInterval(retryTimer);
    try {
      watcher.close();
    } catch (_) {
      /* already closed */
    }
    releaseLock();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGHUP', shutdown);
}

// ---------------------------------------------------------------- entry

function main() {
  // A background watcher should log a surprise and keep watching, not vanish.
  process.on('uncaughtException', (error) => {
    log(`uncaught exception: ${oneLine(error && error.message)}`);
  });
  process.on('unhandledRejection', (reason) => {
    log(`unhandled rejection: ${oneLine(reason)}`);
  });

  // A one-shot sync is a "do it now" command: it has to work while the watcher
  // is running, so it never takes the single-instance lock and never exits
  // quietly pretending it ran.
  if (ONCE) {
    const branch = tryGit(['rev-parse', '--abbrev-ref', 'HEAD']).out || '(unknown)';
    log(`autosync once pid=${process.pid} root=${ROOT} branch=${branch}`);
    const result = syncOnce('manual');
    if (VERBOSE) {
      if (result.failed) {
        process.stdout.write('sync done: FAILED - see the log; changes may still be unsynced\n');
      } else if (result.skipped) {
        process.stdout.write(`sync skipped: ${result.skipped}\n`);
      } else if (result.committed || result.pushed) {
        process.stdout.write(`sync done: committed=${result.committed} pushed=${result.pushed}\n`);
      } else {
        process.stdout.write('sync done: nothing to commit or push\n');
      }
    }
    // A one-shot that did not actually sync must not report success.
    if (result.failed || result.skipped) process.exitCode = 1;
    return;
  }

  if (!acquireLock()) {
    log('another auto-sync watcher is already running; this instance will exit');
    if (VERBOSE) process.stdout.write('Another auto-sync watcher is already running.\n');
    return;
  }
  process.on('exit', releaseLock);

  const branch = tryGit(['rev-parse', '--abbrev-ref', 'HEAD']).out || '(unknown)';
  const remote = tryGit(['remote', 'get-url', 'origin']).out || '(none)';
  log(`autosync start pid=${process.pid} root=${ROOT} branch=${branch} remote=${remote} debounce=${DEBOUNCE_MS}ms`);

  run('startup'); // pick up anything left over from the last run
  startWatch();
  if (VERBOSE) {
    process.stdout.write(
      `Watching ${ROOT}\nLog: ${LOG_FILE}\nDebounce: ${DEBOUNCE_MS}ms\n`,
    );
  }
}

main();
