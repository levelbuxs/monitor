'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const REQUEST_TIMEOUT_MS = 15000;

function normalizeApiBase(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    throw new Error('Enter the full community site address, such as https://community.example.com.');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost)) {
    throw new Error('Community connections must use HTTPS. HTTP is allowed only for localhost testing.');
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Enter the community site origin only, without a path, query, or credentials.');
  }
  return url.origin;
}

function absolutePageUrl(value, baseUrl) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, baseUrl);
    if (url.protocol !== 'https:') return '';
    return url.toString();
  } catch (_) {
    return '';
  }
}

function isWalmartProductUrl(value) {
  try {
    const url = new URL(String(value || ''));
    const hostname = url.hostname.toLowerCase();
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (hostname === 'walmart.com' || hostname.endsWith('.walmart.com'));
  } catch (_) {
    return false;
  }
}

function isWalmartImageUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(String(value));
    const hostname = url.hostname.toLowerCase();
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (hostname === 'walmart.com' || hostname.endsWith('.walmart.com') ||
        hostname === 'walmartimages.com' || hostname.endsWith('.walmartimages.com'));
  } catch (_) {
    return false;
  }
}

class CommunityClient {
  constructor(options = {}) {
    this.safeStorage = options.safeStorage || null;
    this.sessionFile = options.sessionFile ? path.resolve(options.sessionFile) : '';
    this.getConfiguredBase = options.getBaseUrl || (() => '');
    this.saveConfiguredBase = options.saveBaseUrl || (() => {});
    this.fetch = options.fetch || globalThis.fetch;
    this.logger = options.logger || console;
    this.cachedToken = undefined;
    this.pendingSyncs = new Map();
    this.syncQueues = new Map();
    this.sourceOperations = new Map();
    this.disabledSources = new Set();
  }

  getBaseUrl() {
    try {
      return normalizeApiBase(this.getConfiguredBase());
    } catch (_) {
      return '';
    }
  }

  setBaseUrl(value) {
    const normalized = normalizeApiBase(value);
    const previous = this.getBaseUrl();
    if (previous !== normalized) this.clearSession();
    this.saveConfiguredBase(normalized);
    return normalized;
  }

  secureStorageAvailable() {
    return !!(this.safeStorage && typeof this.safeStorage.isEncryptionAvailable === 'function' && this.safeStorage.isEncryptionAvailable());
  }

  readToken() {
    if (this.cachedToken !== undefined) return this.cachedToken;
    this.cachedToken = '';
    if (!this.sessionFile || !this.secureStorageAvailable()) return '';
    try {
      const metadata = fs.lstatSync(this.sessionFile);
      if (!metadata.isFile() || metadata.size > 4096) throw new Error('Stored community session file is invalid.');
      if (process.platform !== 'win32') fs.chmodSync(this.sessionFile, 0o600);
      const token = this.safeStorage.decryptString(fs.readFileSync(this.sessionFile));
      if (!/^[A-Za-z0-9_-]{32,160}$/.test(String(token || ''))) throw new Error('Stored community token is invalid.');
      this.cachedToken = String(token);
    } catch (_) {
      this.clearSession();
    }
    return this.cachedToken;
  }

  storeToken(token) {
    if (!this.sessionFile || !this.secureStorageAvailable()) {
      throw new Error('Secure operating-system storage is unavailable, so the sign-in token was not saved.');
    }
    const tokenText = String(token || '');
    if (!/^[A-Za-z0-9_-]{32,160}$/.test(tokenText)) throw new Error('The community server returned an invalid session token.');
    const encrypted = this.safeStorage.encryptString(tokenText);
    fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true, mode: 0o700 });
    const temporary = this.sessionFile + '.tmp';
    let descriptor = null;
    try {
      // Remove a stale temp from a prior crash, then create the replacement
      // exclusively so an existing symlink or permissive file cannot be reused.
      try { fs.unlinkSync(temporary); } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error;
      }
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, encrypted);
      if (process.platform !== 'win32') fs.fchmodSync(descriptor, 0o600);
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = null;
      fs.renameSync(temporary, this.sessionFile);
      if (process.platform !== 'win32') fs.chmodSync(this.sessionFile, 0o600);
    } catch (error) {
      if (descriptor !== null) {
        try { fs.closeSync(descriptor); } catch (_) { /* preserve the write error */ }
      }
      try { fs.unlinkSync(temporary); } catch (_) { /* best effort cleanup */ }
      throw error;
    }
    this.cachedToken = tokenText;
  }

  clearSession() {
    this.cachedToken = '';
    if (!this.sessionFile) return;
    try { fs.unlinkSync(this.sessionFile); } catch (_) { /* already signed out */ }
    try { fs.unlinkSync(this.sessionFile + '.tmp'); } catch (_) { /* no temporary token */ }
  }

  async request(route, options = {}) {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) throw new Error('Set the Community site address first.');
    if (typeof this.fetch !== 'function') throw new Error('This runtime does not provide HTTPS requests.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    if (timer.unref) timer.unref();
    const headers = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.token) headers.Authorization = 'Bearer ' + options.token;
    try {
      const response = await this.fetch(baseUrl + route, {
        method: options.method || 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
        redirect: 'error',
      });
      const result = await response.json().catch(() => ({ ok: false, error: 'The community server returned an unreadable response.' }));
      if (!response.ok || result.ok === false) {
        const message = result.error || 'The community server rejected the request.';
        const error = new Error(message);
        error.status = response.status;
        error.code = result.code || '';
        throw error;
      }
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async login(credentials) {
    if (!this.getBaseUrl()) throw new Error('Set the Community site address first.');
    const rememberMe = !!(credentials && credentials.rememberMe);
    if (rememberMe && !this.secureStorageAvailable()) {
      throw new Error('Windows secure storage is unavailable. The account token will not be saved in plain text.');
    }
    const result = await this.request('/api/auth/desktop/login', {
      method: 'POST',
      body: {
        identifier: String(credentials && credentials.identifier || '').trim(),
        password: String(credentials && credentials.password || ''),
        rememberMe,
      },
    });
    const accessToken = String(result.accessToken || '');
    if (!/^[A-Za-z0-9_-]{32,160}$/.test(accessToken)) {
      throw new Error('The community server did not return a valid session token.');
    }
    // Remember-me controls both the server-side lifetime and local persistence.
    // Without it, the token stays in this process only and disappears on exit.
    this.clearSession();
    if (rememberMe) this.storeToken(accessToken);
    else this.cachedToken = accessToken;
    return { ok: true, user: result.user, expiresAt: result.expiresAt };
  }

  async getAccount() {
    const token = this.readToken();
    if (!token || !this.getBaseUrl()) return { ok: true, connected: false, user: null };
    try {
      const result = await this.request('/api/auth/me', { token });
      if (!result.user) {
        this.clearSession();
        return { ok: true, connected: false, user: null };
      }
      return { ok: true, connected: true, user: result.user, stats: result.stats || null };
    } catch (error) {
      if (error.status === 401) this.clearSession();
      if (error.status === 401) return { ok: true, connected: false, user: null };
      return { ok: false, connected: false, user: null, error: error.message };
    }
  }

  async logout() {
    const token = this.readToken();
    try {
      if (token && this.getBaseUrl()) {
        await this.request('/api/auth/logout', { method: 'POST', body: {}, token });
      }
    } finally {
      this.clearSession();
    }
    return { ok: true };
  }

  enqueueSourceOperation(sourceId, operation) {
    const previous = this.sourceOperations.get(sourceId) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    this.sourceOperations.set(sourceId, current);
    current.then(
      () => { if (this.sourceOperations.get(sourceId) === current) this.sourceOperations.delete(sourceId); },
      () => { if (this.sourceOperations.get(sourceId) === current) this.sourceOperations.delete(sourceId); }
    );
    return current;
  }

  // Queue snapshots by source, coalescing checks that finish while a prior
  // upload is still in flight so a slow server does not build an endless queue.
  syncMonitor(monitor, profileId) {
    if (!monitor || monitor.watchMode !== 'items' || monitor.shareWalmart !== true) {
      return Promise.resolve({ ok: true, skipped: true });
    }
    const sourceId = String(profileId || 'default') + ':' + String(monitor.id || '');
    if (this.disabledSources.has(sourceId)) {
      return Promise.resolve({ ok: true, skipped: true, error: 'Community sharing is disabled for this monitor.' });
    }
    const token = this.readToken();
    const baseUrl = this.getBaseUrl();
    if (!token || !baseUrl) return Promise.resolve({ ok: false, skipped: true, error: 'Community account or site address is not configured.' });

    if (!monitor.current || !Array.isArray(monitor.current.items)) {
      return Promise.resolve({ ok: false, skipped: true, error: 'The monitor has no complete product snapshot yet.' });
    }
    const rawItems = monitor.current.items;
    if (!rawItems.length) {
      return Promise.resolve({ ok: false, skipped: true, error: 'No products were captured; an empty snapshot was not sent to avoid removing shared listings.' });
    }
    if (rawItems.length > 300) {
      return Promise.resolve({ ok: false, skipped: true, error: 'The captured snapshot exceeds the 300-product sharing limit.' });
    }
    const products = rawItems.map((item) => {
      const imageUrl = absolutePageUrl(item && (item.image || item.imageUrl), monitor.url);
      return {
        key: String(item && item.key || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 256),
        title: String(item && item.title || '').slice(0, 240),
        price: String(item && item.price || '').slice(0, 40),
        currency: 'USD',
        url: absolutePageUrl(item && (item.link || item.url), monitor.url),
        imageUrl: isWalmartImageUrl(imageUrl) ? imageUrl : '',
      };
    });
    if (products.some((item) => !item.key || !item.title || !isWalmartProductUrl(item.url))) {
      return Promise.resolve({ ok: false, skipped: true, error: 'Every captured item needs a valid product link on Walmart.com before sharing.' });
    }
    const payload = {
      sourceId,
      marketplace: 'walmart',
      share: true,
      completeSnapshot: true,
      products,
    };
    this.pendingSyncs.set(sourceId, payload);
    if (this.syncQueues.has(sourceId)) return this.syncQueues.get(sourceId);

    const runQueue = async () => {
      let lastResult = { ok: true, skipped: true };
      while (this.pendingSyncs.has(sourceId)) {
        const next = this.pendingSyncs.get(sourceId);
        this.pendingSyncs.delete(sourceId);
        try {
          lastResult = await this.enqueueSourceOperation(sourceId, () =>
            this.request('/api/products/sync', { method: 'POST', body: next, token })
          );
        } catch (error) {
          lastResult = { ok: false, error: error.message, status: error.status || 0 };
          if (error.status === 401) this.clearSession();
          if (this.logger && this.logger.warn) this.logger.warn('[community] product sync failed:', error.message);
        }
      }
      return lastResult;
    };

    const queue = runQueue().finally(() => {
      if (this.syncQueues.get(sourceId) === queue) this.syncQueues.delete(sourceId);
    });
    this.syncQueues.set(sourceId, queue);
    return queue;
  }

  enableSource(sourceId) {
    const source = String(sourceId || '').trim();
    if (!source) return false;
    this.disabledSources.delete(source);
    return true;
  }

  async unshareSource(sourceId) {
    const source = String(sourceId || '').trim();
    if (!source) return { ok: false, skipped: true, error: 'A monitor source is required.' };
    this.disabledSources.add(source);
    this.pendingSyncs.delete(source);
    const token = this.readToken();
    if (!token || !this.getBaseUrl()) return { ok: true, skipped: true };
    return this.enqueueSourceOperation(source, () => this.request('/api/products/sync', {
      method: 'POST',
      token,
      body: { sourceId: source, marketplace: 'walmart', share: false, completeSnapshot: true, products: [] },
    }));
  }
}

module.exports = { CommunityClient, normalizeApiBase, absolutePageUrl, isWalmartProductUrl, isWalmartImageUrl };
