// Webhook alerts: POSTs a JSON payload to configured endpoints when a monitor
// changes or a check fails.
//
// It uses node:http / node:https (not Electron's net) so the module works in
// plain Node tests and can be integrated into main.js through IPC. The module
// only keeps settings in memory: init() loads them at startup and
// setSettings() updates them; main.js is responsible for persisting.

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');

const TIMEOUT_MS = 10000;

const DEFAULTS = {
  webhooks: {
    enabled: false,
    endpoints: [],
  },
};

let settings = Object.assign({}, DEFAULTS);

// A usable endpoint address is an http:// or https:// URL. Anything else is
// ignored: it is never requested and never kept as a usable endpoint.
function normalizeEndpointUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch (_) {
    return null;
  }
}

function sanitizeEndpoints(list) {
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const url = normalizeEndpointUrl(entry.url);
    if (!url) continue;
    out.push({
      id: entry.id && String(entry.id).trim() ? String(entry.id) : crypto.randomUUID(),
      url,
      enabled: entry.enabled !== false,
      events: Array.isArray(entry.events) && entry.events.length ? entry.events.slice() : ['change'],
      secret: entry.secret ? String(entry.secret) : undefined,
    });
  }
  return out;
}

function init(incoming) {
  const webhooks = (incoming && incoming.webhooks && typeof incoming.webhooks === 'object') ? incoming.webhooks : {};
  settings = {
    webhooks: {
      enabled: !!webhooks.enabled,
      endpoints: sanitizeEndpoints(webhooks.endpoints),
    },
  };
}

function isEnabled() {
  return !!(settings && settings.webhooks && settings.webhooks.enabled);
}

function buildPayload(event, payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return {
    event,
    monitorId: source.monitorId,
    monitorName: source.monitorName,
    url: source.url,
    added: source.added,
    at: source.at,
    checkCount: source.checkCount,
  };
}

function request(parsedUrl, options) {
  return new Promise((resolve, reject) => {
    const lib = parsedUrl.protocol === 'https:' ? https : http;
    const req = lib.request(parsedUrl, {
      method: options.method,
      headers: options.headers,
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode || 0, body }));
      res.on('error', reject);
    });
    // Hard timeout per request: destroying the request emits an error that
    // rejects the promise, which deliver() reports as a failed delivery.
    req.setTimeout(TIMEOUT_MS, () => {
      req.destroy(new Error('request timed out after ' + TIMEOUT_MS / 1000 + ' seconds'));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

// Deliver one event to one endpoint. Returns null when the endpoint is skipped
// (disabled, wrong event, or invalid URL), true on a 2xx response, and false on
// any network or protocol failure. It always resolves and never throws.
async function deliver(endpoint, event, payload) {
  if (!endpoint || endpoint.enabled === false) return null;
  if (!Array.isArray(endpoint.events) || !endpoint.events.includes(event)) return null;
  const url = normalizeEndpointUrl(endpoint.url);
  if (!url) return null;
  try {
    const content = JSON.stringify(buildPayload(event, payload));
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(content),
    };
    if (endpoint.secret) {
      headers['X-Driftwatch-Signature'] = crypto.createHmac('sha256', endpoint.secret).update(content, 'utf8').digest('hex');
    }
    const parsed = new URL(url);
    const response = await request(parsed, { method: 'POST', headers, body: content });
    return response.statusCode >= 200 && response.statusCode < 300;
  } catch (err) {
    return false;
  }
}

// POST the event to every enabled endpoint that listens for it. Requests run in
// parallel and each is bounded by the 10 second timeout. Never throws
// synchronously: network failures count toward failed and the promise always
// resolves with { sent, failed }.
async function send(event, payload) {
  if (!isEnabled()) return { sent: 0, failed: 0 };
  const endpoints = (settings && settings.webhooks && Array.isArray(settings.webhooks.endpoints)) ? settings.webhooks.endpoints.slice() : [];
  let sent = 0;
  let failed = 0;
  await Promise.all(endpoints.map((endpoint) => {
    return deliver(endpoint, event, payload).then((result) => {
      if (result === true) sent += 1;
      else if (result === false) failed += 1;
      // null means the endpoint was skipped; it counts as neither sent nor failed.
    });
  }));
  return { sent, failed };
}

// Send a single ping payload to a URL and report whether it accepted it.
async function test(url) {
  const normalized = normalizeEndpointUrl(url);
  if (!normalized) return { ok: false, error: 'Use a valid http:// or https:// address.' };
  try {
    const content = JSON.stringify({ event: 'ping', at: Date.now() });
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(content),
    };
    const parsed = new URL(normalized);
    const response = await request(parsed, { method: 'POST', headers, body: content });
    if (response.statusCode >= 200 && response.statusCode < 300) return { ok: true };
    return { ok: false, error: 'Server responded with status ' + response.statusCode };
  } catch (err) {
    return { ok: false, error: err && err.message ? String(err.message) : String(err || 'Unknown error') };
  }
}

function getSettings() {
  return {
    webhooks: {
      enabled: isEnabled(),
      endpoints: (settings && settings.webhooks && Array.isArray(settings.webhooks.endpoints)) ? settings.webhooks.endpoints.slice() : [],
    },
  };
}

// Merge incoming webhooks into memory only. main.js persists the result.
function setSettings(incoming) {
  const webhooks = Object.assign({}, (settings && settings.webhooks) || {}, (incoming && incoming.webhooks) || {});
  settings = {
    webhooks: {
      enabled: !!webhooks.enabled,
      endpoints: Array.isArray(webhooks.endpoints) ? sanitizeEndpoints(webhooks.endpoints) : [],
    },
  };
}

module.exports = {
  init,
  isEnabled,
  send,
  test,
  getSettings,
  setSettings,
};
