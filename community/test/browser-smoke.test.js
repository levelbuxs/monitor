'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { createCommunityServer } = require('../server');
const { openDatabase } = require('../server/db');
const { loadConfig } = require('../server/config');

const publicDir = path.join(__dirname, '..', 'public');

async function waitFor(predicate, message, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (predicate()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(message + (lastError ? ': ' + lastError.message : ''));
}

function createBrowser(base, html, appSource) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(error.message));
  const dom = new JSDOM(html, {
    url: base + '/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  });
  const { window } = dom;
  let cookie = '';
  const eventSources = new Set();

  window.confirm = () => true;
  window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
  window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, base);
    const headers = new Headers(options.headers || {});
    if (cookie) headers.set('Cookie', cookie);
    const method = String(options.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method) && !headers.has('Origin')) headers.set('Origin', base);
    const response = await fetch(url, { ...options, headers });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';', 1)[0];
    return response;
  };

  class TestEventSource extends window.EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;

    constructor(url, options = {}) {
      super();
      this.url = String(url);
      this.withCredentials = options.withCredentials === true;
      this.readyState = TestEventSource.CONNECTING;
      this.onopen = null;
      this.onerror = null;
      this.controller = new AbortController();
      this.reader = null;
      this.closed = false;
      this.buffer = '';
      this.decoder = new TextDecoder();
      eventSources.add(this);
      this.connect().catch((error) => {
        if (this.closed) return;
        this.readyState = TestEventSource.CLOSED;
        const event = new window.Event('error');
        if (this.onerror) this.onerror(event);
        this.dispatchEvent(event);
        errors.push('EventSource: ' + error.message);
      });
    }

    async connect() {
      const headers = new Headers({ Accept: 'text/event-stream', Origin: base });
      if (cookie) headers.set('Cookie', cookie);
      const response = await fetch(new URL(this.url, base), {
        headers,
        signal: this.controller.signal,
      });
      if (!response.ok) throw new Error('event stream returned HTTP ' + response.status);
      this.reader = response.body.getReader();
      this.readyState = TestEventSource.OPEN;
      const openEvent = new window.Event('open');
      if (this.onopen) this.onopen(openEvent);
      this.dispatchEvent(openEvent);
      this.readFrames().catch((error) => {
        if (!this.closed) errors.push('EventSource reader: ' + error.message);
      });
    }

    async readFrames() {
      while (!this.closed && this.reader) {
        const chunk = await this.reader.read();
        if (chunk.done) {
          this.readyState = TestEventSource.CLOSED;
          const error = new window.Event('error');
          if (this.onerror) this.onerror(error);
          this.dispatchEvent(error);
          return;
        }
        this.buffer += this.decoder.decode(chunk.value, { stream: true });
        while (true) {
          const boundary = this.buffer.indexOf('\n\n');
          if (boundary < 0) break;
          const frame = this.buffer.slice(0, boundary);
          this.buffer = this.buffer.slice(boundary + 2);
          let eventName = 'message';
          let data = '';
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (eventName !== 'message' || data) {
            this.dispatchEvent(new window.MessageEvent(eventName, { data }));
          }
        }
      }
    }

    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = TestEventSource.CLOSED;
      this.controller.abort();
      if (this.reader) this.reader.cancel().catch(() => {});
    }
  }

  window.EventSource = TestEventSource;
  window.console.error = (...args) => errors.push(args.map(String).join(' '));
  window.eval(appSource);

  return {
    dom,
    window,
    eventSources,
    errors,
    close() {
      for (const source of eventSources) source.close();
      dom.window.close();
    },
  };
}

test('website smoke: account can publish, edit, unshare, and delete while public visitors update live', async (t) => {
  const config = loadConfig({ NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '4173' });
  const db = openDatabase(':memory:');
  const server = createCommunityServer({ config, db });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const browsers = [];
  t.after(async () => {
    for (const browser of browsers) browser.close();
    server.communityRealtime.close();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  const [html, appSource] = await Promise.all([
    readFile(path.join(publicDir, 'index.html'), 'utf8'),
    readFile(path.join(publicDir, 'app.js'), 'utf8'),
  ]);
  const visitor = createBrowser(base, html, appSource);
  const owner = createBrowser(base, html, appSource);
  browsers.push(visitor, owner);

  await waitFor(
    () => visitor.window.document.getElementById('public-product-count').textContent !== '—',
    'public catalog did not finish its initial load',
  );
  await waitFor(
    () => Array.from(visitor.eventSources).some((source) => source.readyState === 1),
    'anonymous live-update stream did not connect',
  );

  const document = owner.window.document;
  document.querySelector('[data-auth-mode="register"]').click();
  const registration = document.getElementById('register-form');
  registration.elements.username.value = 'BrowserOwner';
  registration.elements.email.value = 'browser-owner@example.test';
  registration.elements.password.value = 'a sufficiently long password';
  registration.elements.rememberMe.checked = true;
  registration.dispatchEvent(new owner.window.Event('submit', { bubbles: true, cancelable: true }));

  await waitFor(
    () => document.getElementById('signed-in-label').textContent.includes('BrowserOwner'),
    'registration did not sign the owner into the account view',
  );
  await waitFor(
    () => Array.from(owner.eventSources).some((source) => source.readyState === 1),
    'authenticated live-update stream did not connect',
  );
  document.querySelector('.main-nav [data-view="account"]').click();

  const productForm = document.getElementById('product-form');
  productForm.elements.title.value = 'Smoke test community product';
  productForm.elements.price.value = '$19.99';
  productForm.elements.currency.value = 'USD';
  productForm.elements.url.value = 'https://www.walmart.com/ip/browser-smoke';
  productForm.elements.imageUrl.value = '';
  productForm.elements.keywords.value = 'smoke test';
  productForm.elements.isPublic.checked = true;
  productForm.dispatchEvent(new owner.window.Event('submit', { bubbles: true, cancelable: true }));

  await waitFor(
    () => document.querySelector('.owned-product .owned-title')?.textContent === 'Smoke test community product',
    'owner dashboard did not show the created listing',
  );
  await waitFor(
    () => visitor.window.document.querySelector('.product-card .product-title')?.textContent === 'Smoke test community product',
    'public visitor did not receive the live product addition',
  );

  document.querySelector('.owned-product .button-small').click();
  productForm.elements.title.value = 'Smoke test product edited';
  productForm.dispatchEvent(new owner.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(
    () => visitor.window.document.querySelector('.product-card .product-title')?.textContent === 'Smoke test product edited',
    'public visitor did not receive the live product edit',
  );

  const visibilityButton = document.querySelector('.owned-product .owned-actions button:nth-child(2)');
  assert.equal(visibilityButton.textContent, 'Unshare');
  visibilityButton.click();
  await waitFor(
    () => document.querySelector('.owned-product .owned-actions button:nth-child(2)')?.textContent === 'Publish',
    'owner dashboard did not reflect unsharing',
  );
  await waitFor(
    () => !visitor.window.document.querySelector('.product-card .product-title'),
    'public catalog did not remove the unshared product',
  );

  document.querySelector('.owned-product .owned-actions button:nth-child(3)').click();
  await waitFor(
    () => !document.querySelector('.owned-product'),
    'owner dashboard did not remove the deleted listing',
  );
  assert.deepEqual(visitor.errors, [], 'visitor page should have no runtime errors');
  assert.deepEqual(owner.errors, [], 'owner page should have no runtime errors');
});
