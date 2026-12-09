'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommunityServer } = require('../server/index');
const { openDatabase } = require('../server/db');
const { loadConfig } = require('../server/config');
const { RateLimiter } = require('../server/rate-limiter');

async function setup(t, options = {}) {
  const config = loadConfig({ PORT: '4173', HOST: '127.0.0.1', NODE_ENV: 'test' });
  const db = openDatabase(':memory:');
  const server = createCommunityServer({ config, db, ...options });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const base = 'http://127.0.0.1:' + address.port;
  t.after(async () => {
    server.communityRealtime.close();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  return { base, server };
}

function cookieFrom(response) {
  const header = response.headers.get('set-cookie') || '';
  const first = header.split(';')[0];
  return first;
}

async function request(base, path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.origin !== false) headers.Origin = options.origin || base;
  const response = await fetch(base + path, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const body = await response.json();
  return { response, body };
}

async function openEventStream(base, cookie = '') {
  const headers = { Accept: 'text/event-stream', Origin: base };
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(base + '/api/events', { headers });
  const reader = response.body.getReader();
  return { response, reader, decoder: new TextDecoder(), buffer: '' };
}

async function nextEvent(stream) {
  while (true) {
    const separator = stream.buffer.indexOf('\n\n');
    if (separator >= 0) {
      const frame = stream.buffer.slice(0, separator);
      stream.buffer = stream.buffer.slice(separator + 2);
      let event = '';
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
      }
      if (event) return event;
      continue;
    }
    const next = await stream.reader.read();
    if (next.done) throw new Error('The live event stream closed unexpectedly.');
    stream.buffer += stream.decoder.decode(next.value, { stream: true });
  }
}

async function register(base, username, email) {
  const { response, body } = await request(base, '/api/auth/register', {
    method: 'POST',
    body: { username, email, password: 'use a long unique password', rememberMe: true },
  });
  assert.equal(response.status, 201, JSON.stringify(body));
  const cookie = cookieFrom(response);
  assert.match(response.headers.get('set-cookie') || '', /HttpOnly/);
  assert.match(response.headers.get('set-cookie') || '', /SameSite=Lax/);
  assert.match(response.headers.get('set-cookie') || '', /Max-Age=2592000/);
  return { cookie, csrfToken: body.csrfToken, user: body.user };
}

test('the API rate limit also protects public read endpoints', async (t) => {
  const { base } = await setup(t, { apiLimiter: new RateLimiter({ windowMs: 60_000, max: 1, maxKeys: 10 }) });
  const first = await request(base, '/api/health');
  const limited = await request(base, '/api/products');
  assert.equal(first.response.status, 200);
  assert.equal(limited.response.status, 429);
  assert.equal(limited.body.code, 'rate_limited');
  assert.equal(limited.response.headers.get('retry-after'), '60');
});

test('trusted-proxy rate limiting ignores client-prepended forwarding addresses', async (t) => {
  const config = loadConfig({ NODE_ENV: 'test', TRUST_PROXY: '1' });
  const { base } = await setup(t, { config, apiLimiter: new RateLimiter({ windowMs: 60_000, max: 1, maxKeys: 10 }) });
  const first = await request(base, '/api/health', {
    headers: { 'X-Forwarded-For': '198.51.100.99, 203.0.113.7' },
  });
  const spoofed = await request(base, '/api/products', {
    headers: { 'X-Forwarded-For': '192.0.2.44, 203.0.113.7' },
  });
  const nextClient = await request(base, '/api/health', {
    headers: { 'X-Forwarded-For': '198.51.100.99, 203.0.113.8' },
  });
  assert.equal(first.response.status, 200);
  assert.equal(spoofed.response.status, 429, 'changing an untrusted leftmost value must not evade the limit');
  assert.equal(nextClient.response.status, 200, 'the proxy-observed client address selects the rate-limit bucket');
});

test('server-sent events refresh owner stats and public listings after committed product changes', async (t) => {
  const { base, server } = await setup(t);
  const owner = await register(base, 'LiveUser', 'live@example.test');
  const accountStream = await openEventStream(base, owner.cookie);
  const publicStream = await openEventStream(base);
  assert.equal(accountStream.response.status, 200);
  assert.match(accountStream.response.headers.get('content-type') || '', /text\/event-stream/);
  assert.equal(accountStream.response.headers.get('x-accel-buffering'), 'no');
  assert.equal(server.communityRealtime.clients.size, 2);
  for (const stream of [accountStream, publicStream]) {
    assert.equal(await nextEvent(stream), 'ready');
    assert.equal(await nextEvent(stream), 'resync');
  }

  const privateProduct = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: { title: 'Private live draft', url: 'https://www.walmart.com/ip/private-live', marketplace: 'walmart' },
  });
  assert.equal(privateProduct.response.status, 201);
  assert.equal(await nextEvent(accountStream), 'account-change', 'private changes refresh only the signed-in owner');

  const publicProduct = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      title: 'Live community product', url: 'https://www.walmart.com/ip/live-product',
      marketplace: 'walmart', isPublic: true,
    },
  });
  assert.equal(publicProduct.response.status, 201);
  assert.equal(await nextEvent(accountStream), 'account-change');
  assert.equal(await nextEvent(accountStream), 'catalog-change');
  assert.equal(await nextEvent(publicStream), 'catalog-change', 'public product additions fan out to anonymous visitors');

  const synced = await request(base, '/api/products/sync', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      sourceId: 'profile-live:monitor-1', marketplace: 'walmart', share: true, completeSnapshot: true,
      products: [{ key: 'sku-live', title: 'Live desktop sync', url: 'https://www.walmart.com/ip/live-sync' }],
    },
  });
  assert.equal(synced.response.status, 200);
  assert.equal(await nextEvent(accountStream), 'account-change');
  assert.equal(await nextEvent(accountStream), 'catalog-change');
  assert.equal(await nextEvent(publicStream), 'catalog-change', 'desktop snapshot additions also notify the live feed');

  await new Promise((resolve) => setTimeout(resolve, 5));
  const checkedAgain = await request(base, '/api/products/sync', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      sourceId: 'profile-live:monitor-1', marketplace: 'walmart', share: true, completeSnapshot: true,
      products: [{ key: 'sku-live', title: 'Live desktop sync', url: 'https://www.walmart.com/ip/live-sync' }],
    },
  });
  assert.equal(checkedAgain.response.status, 200);
  assert.equal(await nextEvent(publicStream), 'catalog-change', 'a refreshed last-checked time updates public cards and leaderboard activity');
  assert.equal(await nextEvent(accountStream), 'catalog-change', 'public updates also reach authenticated visitors');

  const logout = await request(base, '/api/auth/logout', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {},
  });
  assert.equal(logout.response.status, 200);
  let streamRead = await accountStream.reader.read();
  let trailingFrames = '';
  while (!streamRead.done) {
    trailingFrames += accountStream.decoder.decode(streamRead.value, { stream: true });
    streamRead = await accountStream.reader.read();
  }
  assert.equal(trailingFrames, '', 'logout closes the revoked session stream without a stale private event');
  assert.equal(server.communityRealtime.clients.size, 1, 'the anonymous visitor stream remains connected');
});

test('account creation, remembered sessions, CSRF, products, stats and leaderboard work end to end', async (t) => {
  const { base } = await setup(t);
  const first = await register(base, 'Avery', 'avery@example.test');
  assert.equal(first.user.username, 'Avery');

  const denied = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: first.cookie },
    body: { title: 'Private item', url: 'https://www.walmart.com/ip/private', marketplace: 'walmart' },
  });
  assert.equal(denied.response.status, 403, 'cookie writes without a CSRF token must be rejected');

  const created = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: first.cookie, 'X-CSRF-Token': first.csrfToken },
    body: {
      title: 'Cordless drill kit', price: '$79.00', currency: 'USD',
      url: 'https://www.walmart.com/ip/drill-kit', imageUrl: 'https://i5.walmartimages.com/drill.jpg',
      keywords: 'tool, home improvement', marketplace: 'walmart', isPublic: true,
    },
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const productId = created.body.product.id;
  assert.equal(created.body.product.isPublic, true);

  const publicList = await request(base, '/api/products?q=drill');
  assert.equal(publicList.response.status, 200);
  assert.equal(publicList.body.total, 1);
  assert.equal(publicList.body.items[0].username, 'Avery');
  assert.equal(publicList.body.items[0].title, 'Cordless drill kit');

  const updated = await request(base, '/api/products/' + productId, {
    method: 'PATCH',
    headers: { Cookie: first.cookie, 'X-CSRF-Token': first.csrfToken },
    body: { price: '$69.00', keywords: 'tool, sale' },
  });
  assert.equal(updated.response.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.product.price, '$69.00');

  const stats = await request(base, '/api/me/stats', { headers: { Cookie: first.cookie } });
  assert.equal(stats.body.stats.activeProducts, 1);
  assert.equal(stats.body.stats.newProducts, 1);
  assert.equal(stats.body.stats.updates, 1);

  const leaderboard = await request(base, '/api/leaderboard');
  assert.equal(leaderboard.body.users.length, 1);
  assert.equal(leaderboard.body.users[0].rank, 1);
  assert.equal(leaderboard.body.users[0].activeProducts, 1, 'multiple events must not inflate product scores');
  assert.equal(leaderboard.body.users[0].updates, 1);

  const removed = await request(base, '/api/products/' + productId, {
    method: 'DELETE',
    headers: { Cookie: first.cookie, 'X-CSRF-Token': first.csrfToken },
  });
  assert.equal(removed.response.status, 200);
  const afterDelete = await request(base, '/api/products?q=drill');
  assert.equal(afterDelete.body.total, 0);
  const finalStats = await request(base, '/api/me/stats', { headers: { Cookie: first.cookie } });
  assert.equal(finalStats.body.stats.removed, 1);
});

test('a complete Walmart snapshot adds, updates and removes only the owning account items', async (t) => {
  const { base } = await setup(t);
  const owner = await register(base, 'Taylor', 'taylor@example.test');
  const other = await register(base, 'Morgan', 'morgan@example.test');

  const initial = await request(base, '/api/products/sync', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      sourceId: 'profile-a:monitor-1', marketplace: 'walmart', share: true, completeSnapshot: true,
      products: [
        { key: 'sku-a', title: 'Coffee maker', price: '$40', url: 'https://www.walmart.com/ip/coffee-maker' },
        { key: 'sku-b', title: 'Coffee filters', price: '$6', url: 'https://www.walmart.com/ip/coffee-filters' },
      ],
    },
  });
  assert.equal(initial.response.status, 200, JSON.stringify(initial.body));
  assert.equal(initial.body.added, 2);

  const next = await request(base, '/api/products/sync', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      sourceId: 'profile-a:monitor-1', marketplace: 'walmart', share: true, completeSnapshot: true,
      products: [
        { key: 'sku-a', title: 'Coffee maker', price: '$35', url: 'https://www.walmart.com/ip/coffee-maker' },
      ],
    },
  });
  assert.equal(next.response.status, 200, JSON.stringify(next.body));
  assert.equal(next.body.updated, 1);
  assert.equal(next.body.removed, 1);

  const stats = await request(base, '/api/me/stats', { headers: { Cookie: owner.cookie } });
  assert.equal(stats.body.stats.activeProducts, 1);
  assert.equal(stats.body.stats.newProducts, 2);
  assert.equal(stats.body.stats.updates, 1);
  assert.equal(stats.body.stats.removed, 1);

  const publicList = await request(base, '/api/products');
  assert.equal(publicList.body.total, 1);
  assert.equal(publicList.body.items[0].price, '$35');

  const owned = await request(base, '/api/me/products', { headers: { Cookie: owner.cookie } });
  const product = owned.body.products.find((entry) => entry.sourceKey === 'sku-a');
  const forbiddenDelete = await request(base, '/api/products/' + product.id, {
    method: 'DELETE',
    headers: { Cookie: other.cookie, 'X-CSRF-Token': other.csrfToken },
  });
  assert.equal(forbiddenDelete.response.status, 404, 'another user cannot modify the owner product');

  const ownerDelete = await request(base, '/api/products/' + product.id, {
    method: 'DELETE',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
  });
  assert.equal(ownerDelete.response.status, 200);
  const republished = await request(base, '/api/products/sync', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      sourceId: 'profile-a:monitor-1', marketplace: 'walmart', share: true, completeSnapshot: true,
      products: [{ key: 'sku-a', title: 'Coffee maker', price: '$35', url: 'https://www.walmart.com/ip/coffee-maker' }],
    },
  });
  assert.equal(republished.body.public, 0, 'a user-deleted item must not silently reappear on the next scrape');
  assert.equal((await request(base, '/api/products')).body.total, 0);

  const nonWalmart = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: { title: 'Wrong store', url: 'https://example.com/item', marketplace: 'walmart', isPublic: true },
  });
  assert.equal(nonWalmart.response.status, 400, 'the Walmart label cannot be used for arbitrary store links');

  const trackingImage = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      title: 'Tracking pixel', url: 'https://www.walmart.com/ip/tracking',
      imageUrl: 'https://tracker.example.test/pixel.png', marketplace: 'walmart', isPublic: true,
    },
  });
  assert.equal(trackingImage.response.status, 400, 'arbitrary third-party images must not be embedded in community pages');
  assert.equal(trackingImage.body.code, 'invalid_image_url');

  const customPort = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: { title: 'Nonstandard port', url: 'https://www.walmart.com:8443/ip/item', marketplace: 'walmart' },
  });
  assert.equal(customPort.response.status, 400, 'shared links may not target a custom service port');

  const incomplete = await request(base, '/api/products/sync', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: { sourceId: 'profile-a:monitor-1', marketplace: 'walmart', share: true, products: [] },
  });
  assert.equal(incomplete.response.status, 400, 'incomplete scrapes must never delete shared listings');
});

test('account product limits reject oversized snapshots atomically', async (t) => {
  const { base } = await setup(t);
  const owner = await register(base, 'LimitUser', 'limit@example.test');
  const firstBatch = Array.from({ length: 300 }, (_, index) => ({
    key: 'first-' + index,
    title: 'Product ' + index,
    url: 'https://www.walmart.com/ip/first-' + index,
  }));
  const first = await request(base, '/api/products/sync', {
    method: 'POST', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: { sourceId: 'profile-limit:monitor-a', marketplace: 'walmart', share: true, completeSnapshot: true, products: firstBatch },
  });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.added, 300);

  const overflow = await request(base, '/api/products/sync', {
    method: 'POST', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      sourceId: 'profile-limit:monitor-b', marketplace: 'walmart', share: true, completeSnapshot: true,
      products: Array.from({ length: 201 }, (_, index) => ({
        key: 'second-' + index,
        title: 'Extra product ' + index,
        url: 'https://www.walmart.com/ip/second-' + index,
      })),
    },
  });
  assert.equal(overflow.response.status, 409);
  assert.equal(overflow.body.code, 'product_limit');
  const owned = await request(base, '/api/me/products', { headers: { Cookie: owner.cookie } });
  assert.equal(owned.body.products.length, 300, 'a failed full snapshot must leave prior listings unchanged');
  assert.equal((await request(base, '/api/products')).body.total, 300);
});

test('a privately unshared desktop product stays in the account but is not republished by sync', async (t) => {
  const { base } = await setup(t);
  const owner = await register(base, 'ShareUser', 'share@example.test');
  const snapshot = {
    sourceId: 'profile-b:monitor-1', marketplace: 'walmart', share: true, completeSnapshot: true,
    products: [{ key: 'sku-private', title: 'Wireless mouse', price: '$22', url: 'https://www.walmart.com/ip/wireless-mouse' }],
  };
  const created = await request(base, '/api/products/sync', {
    method: 'POST', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken }, body: snapshot,
  });
  assert.equal(created.response.status, 200, JSON.stringify(created.body));
  let products = await request(base, '/api/me/products', { headers: { Cookie: owner.cookie } });
  const item = products.body.products[0];
  assert.ok(item && item.isPublic);

  const privateUpdate = await request(base, '/api/products/' + item.id, {
    method: 'PATCH', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken }, body: { isPublic: false },
  });
  assert.equal(privateUpdate.response.status, 200);
  assert.equal(privateUpdate.body.product.isSuppressed, true);
  const repeated = await request(base, '/api/products/sync', {
    method: 'POST', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken }, body: snapshot,
  });
  assert.equal(repeated.response.status, 200);
  products = await request(base, '/api/me/products', { headers: { Cookie: owner.cookie } });
  assert.equal(products.body.products.length, 1, 'a private listing remains in the account dashboard');
  assert.equal(products.body.products[0].deletedAt, null);
  assert.equal(products.body.products[0].isSuppressed, true);
  assert.equal(products.body.products[0].isPublic, false);
  assert.equal((await request(base, '/api/products')).body.total, 0);

  const republish = await request(base, '/api/products/' + item.id, {
    method: 'PATCH', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken }, body: { isPublic: true },
  });
  assert.equal(republish.response.status, 200);
  assert.equal(republish.body.product.isSuppressed, false);
  assert.equal((await request(base, '/api/products')).body.total, 1);
});

test('public contributor profiles expose only active public products and load as direct routes', async (t) => {
  const { base } = await setup(t);
  const owner = await register(base, 'PublicUser', 'public@example.test');
  const published = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      title: 'Public toy', price: '$14', url: 'https://www.walmart.com/ip/public-toy',
      marketplace: 'walmart', isPublic: true,
    },
  });
  assert.equal(published.response.status, 201, JSON.stringify(published.body));
  const privateProduct = await request(base, '/api/products', {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: {
      title: 'Private draft', price: '$99', url: 'https://www.walmart.com/ip/private-draft',
      marketplace: 'walmart', isPublic: false,
    },
  });
  assert.equal(privateProduct.response.status, 201, JSON.stringify(privateProduct.body));

  const profile = await request(base, '/api/users/PublicUser');
  assert.equal(profile.response.status, 200);
  assert.equal(profile.body.profile.username, 'PublicUser');
  assert.equal(profile.body.profile.products.length, 1);
  assert.equal(profile.body.profile.products[0].title, 'Public toy');
  assert.equal(profile.body.profile.stats.activeProducts, 1);
  assert.equal(profile.body.profile.stats.newProducts, 1);
  assert.equal(profile.body.profile.stats.updates, 0);

  const page = await fetch(base + '/u/PublicUser');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') || '', /text\/html/);
  assert.match(await page.text(), /id="profile-view"/);

  const hidden = await request(base, '/api/products/' + published.body.product.id, {
    method: 'PATCH',
    headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: { isPublic: false },
  });
  assert.equal(hidden.response.status, 200);
  const afterUnshare = await request(base, '/api/users/PublicUser');
  assert.equal(afterUnshare.body.profile.products.length, 0);
  assert.equal(afterUnshare.body.profile.stats.activeProducts, 0);
  assert.equal(afterUnshare.body.profile.stats.newProducts, 0);
});

test('registration rejects cross-origin requests and duplicate identities', async (t) => {
  const { base } = await setup(t);
  const crossOrigin = await request(base, '/api/auth/register', {
    method: 'POST', origin: 'https://evil.example',
    body: { username: 'Riley', email: 'riley@example.test', password: 'use a long unique password' },
  });
  assert.equal(crossOrigin.response.status, 403);

  await register(base, 'Riley', 'riley@example.test');
  const desktopLogin = await request(base, '/api/auth/desktop/login', {
    method: 'POST',
    origin: false,
    body: { identifier: 'riley@example.test', password: 'use a long unique password', rememberMe: true },
  });
  assert.equal(desktopLogin.response.status, 200, JSON.stringify(desktopLogin.body));
  assert.match(desktopLogin.body.accessToken, /^[A-Za-z0-9_-]{32,160}$/);
  const desktopMe = await request(base, '/api/auth/me', {
    headers: { Authorization: 'Bearer ' + desktopLogin.body.accessToken },
  });
  assert.equal(desktopMe.body.user.username, 'Riley');
  const desktopLogout = await request(base, '/api/auth/logout', {
    method: 'POST', origin: false,
    headers: { Authorization: 'Bearer ' + desktopLogin.body.accessToken },
    body: {},
  });
  assert.equal(desktopLogout.response.status, 200);
  const afterDesktopLogout = await request(base, '/api/auth/me', {
    headers: { Authorization: 'Bearer ' + desktopLogin.body.accessToken },
  });
  assert.equal(afterDesktopLogout.body.user, null);

  const duplicate = await request(base, '/api/auth/register', {
    method: 'POST',
    body: { username: 'riley', email: 'another@example.test', password: 'use a long unique password' },
  });
  assert.equal(duplicate.response.status, 409);

  const login = await request(base, '/api/auth/login', {
    method: 'POST',
    body: { identifier: 'Riley', password: 'wrong but long enough' },
  });
  assert.equal(login.response.status, 401);
  assert.equal(login.body.error, 'Email/username or password is incorrect.');
});
