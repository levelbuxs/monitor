'use strict';

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./config');
const { openDatabase } = require('./db');
const { RateLimiter } = require('./rate-limiter');
const { RealtimeHub } = require('./realtime');
const { HttpError } = require('./errors');
const { registerUser, loginUser, currentSession } = require('./auth');
const { safeEqual, cookieValue, clearCookie } = require('./security');
const products = require('./products');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function remoteAddress(request, config) {
  if (config.trustProxy) {
    // A trusted edge normally appends the address it observed. Use the final
    // entry, not the first: the first may be supplied by an untrusted client.
    const chain = String(request.headers['x-forwarded-for'] || '').split(',');
    const forwarded = chain[chain.length - 1].trim();
    if (forwarded.length < 100 && net.isIP(forwarded)) return forwarded.toLowerCase();
  }
  return String(request.socket && request.socket.remoteAddress || 'unknown').slice(0, 100);
}

function requestOrigin(request, config) {
  if (config.publicOrigin) return config.publicOrigin;
  const origin = String(request.headers.origin || '');
  let parsed;
  try {
    parsed = new URL(origin);
  } catch (_) {
    return '';
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return '';
  const requestHost = String(request.headers.host || '').toLowerCase();
  return parsed.host.toLowerCase() === requestHost ? parsed.origin : '';
}

function assertSameOrigin(request, config, options = {}) {
  const originHeader = String(request.headers.origin || '');
  if (!originHeader) {
    if (options.allowMissing) return;
    throw new HttpError(403, 'This request must come from the site itself.', 'origin_required');
  }
  let origin;
  try {
    origin = new URL(originHeader);
  } catch (_) {
    throw new HttpError(403, 'This request must come from the site itself.', 'origin_invalid');
  }
  if (!['http:', 'https:'].includes(origin.protocol)) {
    throw new HttpError(403, 'This request must come from the site itself.', 'origin_invalid');
  }
  const expected = requestOrigin(request, config);
  if (!expected || origin.origin !== expected) {
    throw new HttpError(403, 'This request must come from the site itself.', 'origin_mismatch');
  }
}

function secureRequest(request, config) {
  if (request.socket && request.socket.encrypted) return true;
  if (!config || !config.trustProxy) return false;
  const forwarded = String(request.headers['x-forwarded-proto'] || '').split(',');
  return forwarded[forwarded.length - 1].trim().toLowerCase() === 'https';
}

function setSecurityHeaders(response, request, config) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  response.setHeader('X-DNS-Prefetch-Control', 'off');
  response.setHeader('Origin-Agent-Cluster', '?1');
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' https://walmart.com https://*.walmart.com https://walmartimages.com https://*.walmartimages.com; style-src 'self'; script-src 'self'; connect-src 'self'");
  if ((config && config.production) || secureRequest(request, config)) {
    // Do not force HTTPS on sibling subdomains that this service does not own.
    response.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
}

function sendJson(response, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(body);
}

function sendError(response, error) {
  const status = error instanceof HttpError ? error.status : 500;
  if (status >= 500) console.error('[community] request failed:', error && error.message ? error.message : 'unknown error');
  sendJson(response, status, {
    ok: false,
    error: status >= 500 ? 'The server could not complete that request.' : error.message,
    code: error instanceof HttpError ? error.code : 'server_error',
  }, error && error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {});
}

async function readJson(request, maxBytes) {
  const contentType = String(request.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new HttpError(415, 'Send this request as application/json.', 'content_type_required');
  }
  const rawLength = request.headers['content-length'];
  if (rawLength !== undefined) {
    if (!/^\d+$/.test(String(rawLength))) {
      throw new HttpError(400, 'Request body length is invalid.', 'invalid_content_length');
    }
    const declaredLength = Number(rawLength);
    if (!Number.isSafeInteger(declaredLength)) {
      throw new HttpError(400, 'Request body length is invalid.', 'invalid_content_length');
    }
    if (declaredLength > maxBytes) throw new HttpError(413, 'Request body is too large.', 'body_too_large');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new HttpError(413, 'Request body is too large.', 'body_too_large');
    chunks.push(chunk);
  }
  if (!length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch (_) {
    throw new HttpError(400, 'Request body must be a JSON object.', 'invalid_json');
  }
}

function requireSession(db, request, config, options = {}) {
  const session = currentSession(db, request, config);
  if (!session) throw new HttpError(401, 'Sign in to continue.', 'sign_in_required');
  if (options.mutating) {
    if (session.authSource === 'cookie') {
      assertSameOrigin(request, config);
      const supplied = String(request.headers['x-csrf-token'] || '');
      if (!safeEqual(supplied, session.csrfToken)) {
        throw new HttpError(403, 'Reload the page and try again.', 'csrf_failed');
      }
    } else if (request.headers.origin) {
      // Native clients do not send Origin, but if a bearer request does include
      // one, it must not be a cross-site browser request.
      assertSameOrigin(request, config);
    }
  }
  return session;
}

function maybeSession(db, request, config) {
  return currentSession(db, request, config);
}

function checkRate(limiter, key) {
  const verdict = limiter.consume(key);
  if (verdict.allowed) return;
  const error = new HttpError(429, 'Too many attempts. Wait a little and try again.', 'rate_limited');
  error.retryAfter = verdict.retryAfterSeconds;
  throw error;
}

function sessionCookie(config, request, token, lifetimeSeconds, rememberMe) {
  return cookieValue(token, {
    name: config.cookieName,
    secure: config.production || secureRequest(request, config),
    maxAge: rememberMe ? lifetimeSeconds : undefined,
  });
}

function staticPath(pathname, config) {
  const allow = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/app.js', 'app.js'],
    ['/styles.css', 'styles.css'],
  ]);
  const file = allow.get(pathname);
  return file ? path.join(config.publicDir, file) : null;
}

function sendStatic(response, filename) {
  let body;
  try {
    body = fs.readFileSync(filename);
  } catch (_) {
    return sendJson(response, 404, { ok: false, error: 'Page not found.', code: 'not_found' });
  }
  const ext = path.extname(filename).toLowerCase();
  response.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'Content-Length': body.length,
  });
  response.end(body);
}

function makeRateKey(request, action, config) {
  return action + ':' + remoteAddress(request, config);
}

function publishChanges(realtime, userId, changes) {
  if (!changes) return;
  if (changes.accountChanged) realtime.publishAccountChange(userId);
  if (changes.publicChanged) realtime.publishCatalogChange();
}

function createCommunityServer(options = {}) {
  const config = options.config || loadConfig(options.env || process.env);
  const db = options.db || openDatabase(options.databasePath || config.databasePath);
  const apiLimiter = options.apiLimiter || new RateLimiter({ windowMs: 60_000, max: 600, maxKeys: 50_000 });
  const authLimiter = options.authLimiter || new RateLimiter({ windowMs: 15 * 60_000, max: 8 });
  const realtime = options.realtime || new RealtimeHub({ maxConnections: options.maxEventConnections });
  const writeLimiter = options.writeLimiter || new RateLimiter({ windowMs: 60_000, max: 90 });

  async function handle(request, response) {
    setSecurityHeaders(response, request, config);
    let url;
    try {
      url = new URL(request.url, 'http://community.local');
    } catch (_) {
      throw new HttpError(400, 'The request URL is invalid.', 'invalid_request');
    }
    const method = request.method || 'GET';
    if (url.pathname.startsWith('/api/')) checkRate(apiLimiter, makeRateKey(request, 'api', config));

    if (method === 'GET' && url.pathname === '/api/events') {
      if (request.headers.origin) assertSameOrigin(request, config);
      const session = maybeSession(db, request, config);
      if (!realtime.canAccept()) {
        return sendJson(response, 503, { ok: false, error: 'Live updates are busy. Retry in a moment.', code: 'event_stream_capacity' }, { 'Retry-After': '5' });
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      if (typeof response.flushHeaders === 'function') response.flushHeaders();
      if (!realtime.attach(
        response,
        session ? session.userId : null,
        session ? session.sessionId : null,
        session ? session.expiresAt : null,
      )) response.end();
      return;
    }

    if (method === 'GET' && url.pathname === '/api/health') {
      return sendJson(response, 200, { ok: true });
    }

    if (url.pathname === '/api/auth/register' && method === 'POST') {
      assertSameOrigin(request, config);
      checkRate(authLimiter, makeRateKey(request, 'register', config));
      const body = await readJson(request, config.bodyLimitBytes);
      const rememberMe = body.rememberMe === true;
      const lifetimeSeconds = rememberMe ? config.rememberedSessionSeconds : config.standardSessionSeconds;
      const result = await registerUser(db, body, { lifetimeSeconds });
      const cookie = sessionCookie(config, request, result.session.token, lifetimeSeconds, rememberMe);
      return sendJson(response, 201, { ok: true, user: result.user, csrfToken: result.session.csrfToken }, { 'Set-Cookie': cookie });
    }

    if (url.pathname === '/api/auth/login' && method === 'POST') {
      assertSameOrigin(request, config);
      checkRate(authLimiter, makeRateKey(request, 'login', config));
      const body = await readJson(request, config.bodyLimitBytes);
      const rememberMe = body.rememberMe === true;
      const lifetimeSeconds = rememberMe ? config.rememberedSessionSeconds : config.standardSessionSeconds;
      const result = await loginUser(db, body, { lifetimeSeconds });
      const cookie = sessionCookie(config, request, result.session.token, lifetimeSeconds, rememberMe);
      return sendJson(response, 200, { ok: true, user: result.user, csrfToken: result.session.csrfToken }, { 'Set-Cookie': cookie });
    }

    if (url.pathname === '/api/auth/desktop/login' && method === 'POST') {
      // The Electron main process uses this route and stores the returned token
      // through safeStorage. A browser session never receives its raw token.
      assertSameOrigin(request, config, { allowMissing: true });
      checkRate(authLimiter, makeRateKey(request, 'desktop-login', config));
      const body = await readJson(request, config.bodyLimitBytes);
      const rememberMe = body.rememberMe === true;
      const lifetimeSeconds = rememberMe ? config.rememberedSessionSeconds : config.standardSessionSeconds;
      const result = await loginUser(db, body, { lifetimeSeconds });
      return sendJson(response, 200, {
        ok: true,
        user: result.user,
        accessToken: result.session.token,
        expiresAt: result.session.expiresAt,
      });
    }

    if (url.pathname === '/api/auth/me' && method === 'GET') {
      const session = maybeSession(db, request, config);
      if (!session) return sendJson(response, 200, { ok: true, user: null });
      return sendJson(response, 200, {
        ok: true,
        user: session.user,
        csrfToken: session.csrfToken,
        stats: products.getUserStats(db, session.userId),
      });
    }

    if (url.pathname === '/api/auth/logout' && method === 'POST') {
      const session = maybeSession(db, request, config);
      if (session) {
        if (session.authSource === 'cookie') {
          assertSameOrigin(request, config);
          if (!safeEqual(String(request.headers['x-csrf-token'] || ''), session.csrfToken)) {
            throw new HttpError(403, 'Reload the page and try again.', 'csrf_failed');
          }
        }
        db.prepare('DELETE FROM sessions WHERE id = ?').run(session.sessionId);
        realtime.closeSession(session.sessionId);
      } else if (request.headers.origin) {
        assertSameOrigin(request, config);
      }
      return sendJson(response, 200, { ok: true }, { 'Set-Cookie': clearCookie({
        name: config.cookieName,
        secure: config.production || secureRequest(request, config),
      }) });
    }

    if (url.pathname === '/api/leaderboard' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || 10);
      return sendJson(response, 200, { ok: true, users: products.listLeaderboard(db, limit) });
    }

    if (url.pathname === '/api/products' && method === 'GET') {
      const result = products.listPublicProducts(db, {
        query: url.searchParams.get('q'),
        page: url.searchParams.get('page'),
        limit: url.searchParams.get('limit'),
      });
      return sendJson(response, 200, { ok: true, ...result });
    }

    const profileMatch = /^\/api\/users\/([A-Za-z0-9_-]{3,24})$/.exec(url.pathname);
    if (profileMatch && method === 'GET') {
      const profile = products.getPublicProfile(db, profileMatch[1]);
      if (!profile) throw new HttpError(404, 'Profile not found.', 'not_found');
      return sendJson(response, 200, { ok: true, profile });
    }

    if (url.pathname === '/api/me/stats' && method === 'GET') {
      const session = requireSession(db, request, config);
      return sendJson(response, 200, { ok: true, stats: products.getUserStats(db, session.userId) });
    }

    if (url.pathname === '/api/me/products' && method === 'GET') {
      const session = requireSession(db, request, config);
      return sendJson(response, 200, { ok: true, products: products.listOwnedProducts(db, session.userId) });
    }

    if (url.pathname === '/api/products' && method === 'POST') {
      const session = requireSession(db, request, config, { mutating: true });
      checkRate(writeLimiter, 'product-create:' + session.userId);
      const body = await readJson(request, config.bodyLimitBytes);
      const result = products.createManualProduct(db, session.userId, body);
      publishChanges(realtime, session.userId, result);
      return sendJson(response, 201, { ok: true, product: result.product });
    }

    if (url.pathname === '/api/products/sync' && method === 'POST') {
      const session = requireSession(db, request, config, { mutating: true });
      checkRate(writeLimiter, 'product-sync:' + session.userId);
      const body = await readJson(request, config.bodyLimitBytes);
      const result = products.syncSnapshot(db, session.userId, body);
      publishChanges(realtime, session.userId, result);
      const { accountChanged, publicChanged, ...responseResult } = result;
      return sendJson(response, 200, { ok: true, ...responseResult });
    }

    const productMatch = /^\/api\/products\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (productMatch && method === 'PATCH') {
      const session = requireSession(db, request, config, { mutating: true });
      checkRate(writeLimiter, 'product-write:' + session.userId);
      const body = await readJson(request, config.bodyLimitBytes);
      const result = products.updateOwnedProduct(db, session.userId, productMatch[1], body);
      publishChanges(realtime, session.userId, result);
      return sendJson(response, 200, { ok: true, product: result.product });
    }

    if (productMatch && method === 'DELETE') {
      const session = requireSession(db, request, config, { mutating: true });
      checkRate(writeLimiter, 'product-write:' + session.userId);
      const result = products.deleteOwnedProduct(db, session.userId, productMatch[1]);
      publishChanges(realtime, session.userId, result);
      return sendJson(response, 200, { ok: true });
    }

    const staticFile = method === 'GET' ? staticPath(url.pathname, config) : null;
    if (staticFile) return sendStatic(response, staticFile);

    if (method === 'GET' && /^\/u\/[A-Za-z0-9_-]{3,24}\/?$/.test(url.pathname)) {
      return sendStatic(response, path.join(config.publicDir, 'index.html'));
    }

    throw new HttpError(404, 'Page or API route not found.', 'not_found');
  }

  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, (request, response) => {
    Promise.resolve(handle(request, response)).catch((error) => {
      if (!response.headersSent) sendError(response, error);
      else response.destroy();
    });
  });
  // Bound slow headers/bodies and keep-alive resource usage. The proxy should
  // impose equal or shorter limits when one is used in front of this process.
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.timeout = 45_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 50;
  server.maxRequestsPerSocket = 100;

  server.communityDb = db;
  server.communityConfig = config;
  server.communityRealtime = realtime;
  return server;
}

function start() {
  const config = loadConfig();
  // This is a dedicated service process. Keep newly created SQLite WAL/SHM
  // files owner-only for its entire lifetime, not just during first open.
  if (process.platform !== 'win32') process.umask(0o077);
  const db = openDatabase(config.databasePath);
  // Expired sessions no longer authenticate and are periodically pruned to
  // prevent the session table from growing without bound.
  const cleanupTimer = setInterval(() => {
    try {
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    } catch (error) {
      console.error('[community] session cleanup failed:', error.message);
    }
  }, 60 * 60_000);
  cleanupTimer.unref();

  const server = createCommunityServer({ config, db });
  server.listen(config.port, config.host, () => {
    console.log('[community] listening on ' + config.host + ':' + config.port);
    console.log('[community] database: ' + config.databasePath);
    if (!config.production) console.log('[community] development origin checks use the request host; set PUBLIC_ORIGIN on the host.');
  });
  const stop = () => {
    clearInterval(cleanupTimer);
    server.communityRealtime.close();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) start();

module.exports = { createCommunityServer, start, assertSameOrigin, readJson, setSecurityHeaders };
