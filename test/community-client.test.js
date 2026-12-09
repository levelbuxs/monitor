'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CommunityClient, normalizeApiBase, absolutePageUrl, isWalmartProductUrl, isWalmartImageUrl } = require('../src/community-client');

async function main() {
  assert.equal(normalizeApiBase('https://community.example.com/'), 'https://community.example.com');
  assert.equal(normalizeApiBase('http://127.0.0.1:4173'), 'http://127.0.0.1:4173');
  assert.equal(normalizeApiBase('http://[::1]:4173'), 'http://[::1]:4173');
  assert.throws(() => normalizeApiBase('http://community.example.com'), /HTTPS/);
  assert.throws(() => normalizeApiBase('https://community.example.com/path'), /origin only/);
  assert.equal(absolutePageUrl('/ip/123', 'https://www.walmart.com/search'), 'https://www.walmart.com/ip/123');
  assert.equal(absolutePageUrl('javascript:alert(1)', 'https://www.walmart.com/'), '');
  assert.equal(isWalmartProductUrl('https://www.walmart.com/ip/123'), true);
  assert.equal(isWalmartProductUrl('https://www.walmart.com:8443/ip/123'), false);
  assert.equal(isWalmartImageUrl('https://i5.walmartimages.com/img.jpg'), true);
  assert.equal(isWalmartImageUrl('https://tracker.example/img.jpg'), false);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-community-client-'));
  const sessionFile = path.join(directory, 'session.bin');
  let configuredBase = '';
  const calls = [];
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from('test-only:' + value),
    decryptString: (value) => Buffer.from(value).toString('utf8').replace(/^test-only:/, ''),
  };
  const fetch = async (url, options) => {
    calls.push({ url, options });
    const body = url.endsWith('/api/auth/desktop/login')
      ? { ok: true, user: { username: 'Casey' }, accessToken: 'x'.repeat(44), expiresAt: Date.now() + 1000 }
      : url.endsWith('/api/auth/me')
        ? { ok: true, user: { username: 'Casey' }, stats: { activeProducts: 2 } }
        : { ok: true };
    return { ok: true, status: 200, json: async () => body };
  };
  const client = new CommunityClient({
    safeStorage,
    sessionFile,
    getBaseUrl: () => configuredBase,
    saveBaseUrl: (value) => { configuredBase = value; },
    fetch,
    logger: { warn() {} },
  });

  try {
    client.setBaseUrl('https://community.example.com');
    await client.login({ identifier: 'casey', password: 'password not exposed', rememberMe: true });
    assert.ok(fs.existsSync(sessionFile));
    assert.match(fs.readFileSync(sessionFile, 'utf8'), /^test-only:/);
    if (process.platform !== 'win32') {
      fs.chmodSync(sessionFile, 0o644);
      fs.writeFileSync(sessionFile + '.tmp', 'stale temporary token', { mode: 0o644 });
      client.storeToken('x'.repeat(44));
      assert.equal(fs.statSync(sessionFile).mode & 0o777, 0o600, 'persisted bearer tokens must be owner-readable only');
      assert.equal(fs.existsSync(sessionFile + '.tmp'), false, 'stale temporary token files must not be retained');

      fs.chmodSync(sessionFile, 0o644);
      const restoredClient = new CommunityClient({
        safeStorage,
        sessionFile,
        getBaseUrl: () => configuredBase,
        saveBaseUrl: (value) => { configuredBase = value; },
        fetch,
      });
      assert.equal((await restoredClient.getAccount()).connected, true, 'a stored token should survive an app restart');
      assert.equal(fs.statSync(sessionFile).mode & 0o777, 0o600, 'legacy session files are tightened when loaded');

      const target = path.join(directory, 'not-a-session.txt');
      const symlink = path.join(directory, 'linked-session.bin');
      fs.writeFileSync(target, 'leave this file alone');
      fs.symlinkSync(target, symlink);
      const symlinkClient = new CommunityClient({
        safeStorage,
        sessionFile: symlink,
        getBaseUrl: () => configuredBase,
        fetch,
      });
      assert.equal((await symlinkClient.getAccount()).connected, false, 'symlinked session paths must be discarded');
      assert.equal(fs.readFileSync(target, 'utf8'), 'leave this file alone', 'a symlink target must not be read, changed, or deleted');
      assert.equal(fs.existsSync(symlink), false);
    }
    const account = await client.getAccount();
    assert.equal(account.connected, true);
    assert.equal(account.user.username, 'Casey');
    assert.match(calls.find((entry) => entry.url.endsWith('/api/auth/me')).options.headers.Authorization, /^Bearer /);

    const sync = await client.syncMonitor({
      id: 'monitor-1',
      url: 'https://www.walmart.com/search?q=drill',
      watchMode: 'items',
      shareWalmart: true,
      current: { items: [{ key: 'item-1', title: 'Drill', price: '$20', link: '/ip/drill', image: '/images/drill.jpg' }] },
    }, 'profile-1');
    assert.equal(sync.ok, true);
    const syncCall = calls.find((entry) => entry.url.endsWith('/api/products/sync'));
    const payload = JSON.parse(syncCall.options.body);
    assert.equal(payload.sourceId, 'profile-1:monitor-1');
    assert.equal(payload.completeSnapshot, true);
    assert.equal(payload.products[0].url, 'https://www.walmart.com/ip/drill');
    assert.equal(payload.products[0].imageUrl, 'https://www.walmart.com/images/drill.jpg');

    const syncCallsBeforeInvalid = calls.filter((entry) => entry.url.endsWith('/api/products/sync')).length;
    const missingLink = await client.syncMonitor({
      id: 'monitor-1', url: 'https://www.walmart.com/search?q=drill', watchMode: 'items', shareWalmart: true,
      current: { items: [{ key: 'missing-link', title: 'Unlinked drill' }] },
    }, 'profile-1');
    assert.equal(missingLink.skipped, true, 'items without their own Walmart product link are not shared');
    const emptySnapshot = await client.syncMonitor({
      id: 'monitor-1', url: 'https://www.walmart.com/search?q=drill', watchMode: 'items', shareWalmart: true,
      current: { items: [] },
    }, 'profile-1');
    assert.equal(emptySnapshot.skipped, true, 'empty captures cannot erase a previously shared feed');
    assert.equal(calls.filter((entry) => entry.url.endsWith('/api/products/sync')).length, syncCallsBeforeInvalid, 'rejected snapshots never reach the server');

    await client.login({ identifier: 'casey', password: 'password not exposed', rememberMe: false });
    assert.equal(fs.existsSync(sessionFile), false, 'unchecked remember-me must not persist a desktop token');
    assert.equal((await client.getAccount()).connected, true, 'the in-memory session remains available until app exit');

    await client.logout();
    assert.equal(fs.existsSync(sessionFile), false);

    const order = [];
    let releaseFirstSync;
    let signalFirstSync;
    const firstSyncStarted = new Promise((resolve) => { signalFirstSync = resolve; });
    const firstSyncGate = new Promise((resolve) => { releaseFirstSync = resolve; });
    let shareRequests = 0;
    const queuedClient = new CommunityClient({
      safeStorage,
      sessionFile: path.join(directory, 'queued-session.bin'),
      getBaseUrl: () => configuredBase,
      saveBaseUrl: (value) => { configuredBase = value; },
      fetch: async (url, options) => {
        if (url.endsWith('/api/auth/desktop/login')) {
          return { ok: true, status: 200, json: async () => ({ ok: true, user: { username: 'Casey' }, accessToken: 'y'.repeat(44) }) };
        }
        if (url.endsWith('/api/products/sync')) {
          const body = JSON.parse(options.body);
          if (!body.share) {
            order.push('unshare');
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
          }
          shareRequests++;
          order.push('sync-start');
          if (shareRequests === 1) {
            signalFirstSync();
            await firstSyncGate;
          }
          order.push('sync-end');
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
      logger: { warn() {} },
    });
    await queuedClient.login({ identifier: 'casey', password: 'password not exposed', rememberMe: false });
    const monitor = {
      id: 'monitor-queue', url: 'https://www.walmart.com/search?q=drill', watchMode: 'items', shareWalmart: true,
      current: { items: [{ key: 'drill', title: 'Drill', price: '$20', link: '/ip/drill' }] },
    };
    const firstQueuedSync = queuedClient.syncMonitor(monitor, 'profile-queue');
    await firstSyncStarted;
    const queuedUnshare = queuedClient.unshareSource('profile-queue:monitor-queue');
    const staleSync = await queuedClient.syncMonitor(monitor, 'profile-queue');
    assert.equal(staleSync.skipped, true, 'a stale check cannot republish after opt-out');
    queuedClient.enableSource('profile-queue:monitor-queue');
    const reenabledSync = queuedClient.syncMonitor(monitor, 'profile-queue');
    releaseFirstSync();
    await Promise.all([firstQueuedSync, queuedUnshare, reenabledSync]);
    assert.deepEqual(order, ['sync-start', 'sync-end', 'unshare', 'sync-start', 'sync-end'], 'unsharing must be serialized between an old sync and an explicit re-enable');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }

  console.log('community-client.test.js: all checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
