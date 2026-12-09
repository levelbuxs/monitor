'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { hashPassword, verifyPassword, parseCookies, safeEqual, tokenHash, cookieValue, clearCookie } = require('../server/security');
const { RateLimiter } = require('../server/rate-limiter');
const { cleanUsername, cleanEmail, cleanPassword } = require('../server/auth');
const { setSecurityHeaders, readJson } = require('../server/index');

function requestStream(body, headers = {}) {
  const request = Readable.from([Buffer.from(body)]);
  request.headers = headers;
  return request;
}

test('JSON request parsing enforces content type, decimal lengths, and byte limits', async () => {
  const parsed = await readJson(requestStream('{"ok":true}', {
    'content-type': 'application/json; charset=utf-8', 'content-length': '11',
  }), 16);
  assert.deepEqual(parsed, { ok: true });
  await assert.rejects(readJson(requestStream('{}', {
    'content-type': 'application/json', 'content-length': '1e2',
  }), 16), (error) => error.code === 'invalid_content_length');
  await assert.rejects(readJson(requestStream('{}', { 'content-type': 'text/plain' }), 16),
    (error) => error.code === 'content_type_required');
  await assert.rejects(readJson(requestStream('123456789', { 'content-type': 'application/json' }), 8),
    (error) => error.code === 'body_too_large');
});

test('forwarded HTTPS is trusted only behind an explicitly configured proxy', () => {
  function headers(config, request) {
    const values = {};
    setSecurityHeaders({ setHeader: (name, value) => { values[name.toLowerCase()] = value; } }, request, config);
    return values;
  }

  const forwarded = { socket: {}, headers: { 'x-forwarded-proto': 'https' } };
  assert.equal(headers({ production: false, trustProxy: false }, forwarded)['strict-transport-security'], undefined);
  assert.equal(headers({ production: true, trustProxy: false }, forwarded)['strict-transport-security'], 'max-age=31536000');
  assert.match(headers({ production: false, trustProxy: true }, forwarded)['strict-transport-security'], /max-age/);
  assert.doesNotMatch(headers({ production: false, trustProxy: false }, forwarded)['content-security-policy'], /https:;/);
  const forwardedChain = { socket: {}, headers: { 'x-forwarded-proto': 'https, http' } };
  assert.equal(headers({ production: false, trustProxy: true }, forwardedChain)['strict-transport-security'], undefined,
    'the app must use the closest trusted proxy protocol, not a client-prepended value');
});

test('password hashing uses salted scrypt and verifies only the matching password', async () => {
  const first = await hashPassword('correct horse battery');
  const second = await hashPassword('correct horse battery');
  assert.notEqual(first, second, 'separate accounts must not get identical encoded hashes');
  assert.match(first, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword('correct horse battery', first), true);
  assert.equal(await verifyPassword('incorrect password', first), false);
  assert.equal(await verifyPassword('x', 'malformed'), false);
});

test('production host cookies are secure, HttpOnly, and not scoped to parent domains', () => {
  const cookie = cookieValue('session-token', { name: '__Host-dw_session', secure: true });
  assert.match(cookie, /^__Host-dw_session=session-token; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  assert.doesNotMatch(cookie, /Domain=/i);
  assert.match(clearCookie({ name: '__Host-dw_session', secure: true }), /Max-Age=0/);
});

test('tokens are hashed before persistence and comparisons are timing-safe', () => {
  assert.notEqual(tokenHash('a'.repeat(32)), 'a'.repeat(32));
  assert.equal(safeEqual('same', 'same'), true);
  assert.equal(safeEqual('same', 'other'), false);
  assert.equal(safeEqual('short', 'longer'), false);
});

test('cookie parsing tolerates encoded values and malformed segments', () => {
  const parsed = parseCookies('dw_session=abc%2Bdef; bad; theme=dark');
  assert.equal(parsed.dw_session, 'abc+def');
  assert.equal(parsed.theme, 'dark');
});

test('registration fields reject ambiguous or unsafe values', () => {
  assert.equal(cleanUsername('Rain_123').key, 'rain_123');
  assert.throws(() => cleanUsername('x'), /Username must/);
  assert.equal(cleanEmail('Person@example.com').key, 'person@example.com');
  assert.throws(() => cleanEmail('not-an-email'), /valid email/);
  assert.equal(cleanPassword('long enough password'), 'long enough password');
  assert.throws(() => cleanPassword('short'), /at least 10/);
});

test('rate limits expire at the configured window and cap key growth', () => {
  const limiter = new RateLimiter({ windowMs: 1000, max: 2, maxKeys: 2 });
  assert.equal(limiter.consume('a', 100).allowed, true);
  assert.equal(limiter.consume('a', 200).allowed, true);
  const blocked = limiter.consume('a', 300);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 1);
  assert.equal(limiter.consume('a', 1100).allowed, true);
  limiter.consume('b', 1101);
  limiter.consume('c', 1102);
  assert.ok(limiter.entries.size <= 2);
});
