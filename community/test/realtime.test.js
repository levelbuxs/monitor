'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { RealtimeHub } = require('../server/realtime');

class FakeResponse extends EventEmitter {
  constructor() {
    super();
    this.frames = [];
    this.writableLength = 0;
    this.writableEnded = false;
    this.destroyed = false;
  }

  write(frame) {
    this.frames.push(String(frame));
    return true;
  }

  end() {
    this.writableEnded = true;
    this.emit('close');
  }
}

test('logout closes only its session stream and an expired session cannot stay subscribed', async (t) => {
  const hub = new RealtimeHub({ maxConnections: 3, heartbeatMs: 60_000 });
  t.after(() => hub.close());
  const revoked = new FakeResponse();
  const otherSession = new FakeResponse();
  const expiring = new FakeResponse();
  assert.equal(hub.attach(revoked, 'user-a', 'session-a', Date.now() + 60_000), true);
  assert.equal(hub.attach(otherSession, 'user-a', 'session-b', Date.now() + 60_000), true);
  assert.equal(hub.attach(expiring, 'user-b', 'session-c', Date.now() + 20), true);

  hub.closeSession('session-a');
  assert.equal(revoked.writableEnded, true);
  assert.equal(otherSession.writableEnded, false, 'logging out one session preserves another valid session');
  await new Promise((resolve) => expiring.once('close', resolve));
  assert.match(expiring.frames.join(''), /event: session-expired/);
  assert.equal(hub.clients.size, 1, 'expired sessions are removed from the private event audience');
  hub.close();
  assert.equal(otherSession.writableEnded, true);
});

test('realtime hub scopes private invalidations, broadcasts public changes, and caps connections', (t) => {
  const hub = new RealtimeHub({ maxConnections: 2, heartbeatMs: 60_000 });
  t.after(() => hub.close());
  const owner = new FakeResponse();
  const other = new FakeResponse();
  const full = new FakeResponse();

  assert.equal(hub.attach(owner, 'user-a'), true);
  assert.equal(hub.attach(other, 'user-b'), true);
  assert.equal(hub.attach(full, 'user-c'), false, 'stream capacity is bounded');
  assert.match(owner.frames.join(''), /event: ready/);
  assert.match(owner.frames.join(''), /event: resync/);

  const ownerBefore = owner.frames.length;
  const otherBefore = other.frames.length;
  hub.publishAccountChange('user-a');
  assert.match(owner.frames.slice(ownerBefore).join(''), /event: account-change/);
  assert.equal(other.frames.length, otherBefore, 'private updates must not signal other accounts');

  const beforePublic = owner.frames.length;
  hub.publishCatalogChange();
  assert.match(owner.frames.slice(beforePublic).join(''), /event: catalog-change/);
  assert.match(other.frames.join(''), /event: catalog-change/);

  hub.closeUser('user-a');
  assert.equal(owner.writableEnded, true);
  assert.equal(hub.clients.size, 1);
  assert.equal(hub.attach(full, 'user-c'), true, 'closing a revoked user frees a connection slot');
  hub.close();
  assert.equal(hub.clients.size, 0);
  assert.equal(other.writableEnded, true);
  assert.equal(full.writableEnded, true);
});
