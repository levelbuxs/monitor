'use strict';

const HEARTBEAT_MS = 15_000;
const MAX_BUFFERED_BYTES = 64 * 1024;

// SSE is a one-way invalidation channel: clients re-fetch through the existing
// authorized API instead of receiving product/account data in broadcast events.
class RealtimeHub {
  constructor(options = {}) {
    const maxConnections = Number(options.maxConnections);
    this.maxConnections = Number.isSafeInteger(maxConnections) && maxConnections > 0
      ? Math.min(maxConnections, 10_000)
      : 1_000;
    this.heartbeatMs = Math.max(5_000, Number(options.heartbeatMs) || HEARTBEAT_MS);
    this.clients = new Set();
    this.closed = false;
    this.heartbeat = setInterval(() => this.sendHeartbeats(), this.heartbeatMs);
    if (this.heartbeat.unref) this.heartbeat.unref();
  }

  canAccept() {
    return !this.closed && this.clients.size < this.maxConnections;
  }

  attach(response, userId = null, sessionId = null, expiresAt = null) {
    if (!this.canAccept()) return false;
    const expiration = expiresAt == null ? Number.NaN : Number(expiresAt);
    if (userId != null && Number.isFinite(expiration) && expiration <= Date.now()) return false;
    const client = {
      response,
      userId: userId == null ? null : String(userId),
      sessionId: sessionId == null ? null : String(sessionId),
      expirationTimer: null,
    };
    this.clients.add(client);
    response.on('close', () => this.remove(client));
    response.on('error', () => this.remove(client));
    if (client.userId && Number.isFinite(expiration) && expiration > 0) {
      this.scheduleExpiration(client, expiration);
    }
    this.write(client, ': connected\n\n');
    this.write(client, 'retry: 3000\nevent: ready\ndata: {}\n\n');
    // No replay log is retained; reconnecting clients resync from the API so
    // they cannot miss changes that occurred while their connection was down.
    this.write(client, 'event: resync\ndata: {}\n\n');
    return true;
  }

  publishCatalogChange() {
    for (const client of this.clients) {
      this.write(client, 'event: catalog-change\ndata: {}\n\n');
    }
  }

  publishAccountChange(userId) {
    const ownerId = String(userId || '');
    if (!ownerId) return;
    for (const client of this.clients) {
      if (client.userId === ownerId) this.write(client, 'event: account-change\ndata: {}\n\n');
    }
  }

  closeUser(userId) {
    const ownerId = String(userId || '');
    for (const client of this.clients) {
      if (client.userId === ownerId) this.disconnect(client);
    }
  }

  scheduleExpiration(client, expiresAt) {
    // Node clamps timer delays above 2^31-1 ms to 1 ms. Re-arm long-lived
    // remembered sessions in bounded chunks instead of dropping them early.
    const delay = Math.min(2_147_000_000, Math.max(0, expiresAt - Date.now()));
    client.expirationTimer = setTimeout(() => {
      client.expirationTimer = null;
      if (expiresAt > Date.now()) {
        this.scheduleExpiration(client, expiresAt);
        return;
      }
      this.write(client, 'event: session-expired\ndata: {}\n\n');
      this.disconnect(client);
    }, delay);
  }

  closeSession(sessionId) {
    const id = String(sessionId || '');
    if (!id) return;
    for (const client of this.clients) {
      if (client.sessionId === id) this.disconnect(client);
    }
  }

  remove(client) {
    this.clients.delete(client);
    if (client.expirationTimer) {
      clearTimeout(client.expirationTimer);
      client.expirationTimer = null;
    }
  }

  sendHeartbeats() {
    for (const client of this.clients) this.write(client, ': heartbeat\n\n');
  }

  write(client, frame) {
    const response = client.response;
    if (!this.clients.has(client) || response.destroyed || response.writableEnded) {
      this.remove(client);
      return false;
    }
    try {
      const writable = response.write(frame);
      if (!writable || response.writableLength > MAX_BUFFERED_BYTES) {
        this.disconnect(client);
        return false;
      }
      return true;
    } catch (_) {
      this.disconnect(client);
      return false;
    }
  }

  disconnect(client) {
    this.remove(client);
    const response = client.response;
    if (!response.destroyed && !response.writableEnded) {
      try { response.end(); } catch (_) { /* the peer may already be gone */ }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    for (const client of this.clients) this.disconnect(client);
  }
}

module.exports = { RealtimeHub };
