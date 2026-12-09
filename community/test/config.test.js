'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../server/config');

test('production config requires a public HTTPS origin and host-only session cookies', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /PUBLIC_ORIGIN/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://community.example.com' }), /HTTPS/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://user:pass@community.example.com' }), /PUBLIC_ORIGIN/);
  assert.throws(() => loadConfig({
    NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://community.example.com', COOKIE_NAME: 'dw_session',
  }), /__Host-/);

  const production = loadConfig({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://community.example.com' });
  assert.equal(production.cookieName, '__Host-dw_session');
  assert.equal(production.production, true);
});

test('development config accepts localhost but rejects unsafe cookie names and malformed ports', () => {
  const local = loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: 'http://localhost:4173/' });
  assert.equal(local.publicOrigin, 'http://localhost:4173');
  assert.equal(local.cookieName, 'dw_session');
  assert.throws(() => loadConfig({ COOKIE_NAME: 'session; Secure' }), /COOKIE_NAME/);
  for (const malformedPort of ['70000', '4.173e3', '4173.0', ' 4173', '-1']) {
    assert.throws(() => loadConfig({ PORT: malformedPort }), /PORT/);
  }
});
