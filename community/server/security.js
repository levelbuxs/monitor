'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const PASSWORD_N = 16384;
const PASSWORD_R = 8;
const PASSWORD_P = 1;
const PASSWORD_BYTES = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

// Passwords are never stored or logged in plaintext. A per-user random salt
// makes identical passwords produce unrelated stored hashes.
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, PASSWORD_BYTES, {
    N: PASSWORD_N,
    r: PASSWORD_R,
    p: PASSWORD_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return [
    'scrypt',
    PASSWORD_N,
    PASSWORD_R,
    PASSWORD_P,
    salt.toString('hex'),
    Buffer.from(derived).toString('hex'),
  ].join('$');
}

async function verifyPassword(password, encoded) {
  const fields = String(encoded || '').split('$');
  if (fields.length !== 6 || fields[0] !== 'scrypt') return false;
  const n = Number(fields[1]);
  const r = Number(fields[2]);
  const p = Number(fields[3]);
  const saltHex = fields[4];
  const expectedHex = fields[5];
  // Reject unreasonable stored parameters so corrupted database contents
  // cannot turn a login attempt into an unbounded CPU or memory operation.
  if (n !== PASSWORD_N || r !== PASSWORD_R || p !== PASSWORD_P) return false;
  if (!/^[a-f0-9]{32}$/i.test(saltHex) || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, {
    N: n,
    r,
    p,
    maxmem: SCRYPT_MAXMEM,
  }));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(header) {
  const cookies = Object.create(null);
  for (const part of String(header || '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    const raw = part.slice(separator + 1).trim();
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch (_) {
      cookies[name] = raw;
    }
  }
  return cookies;
}

function bearerToken(header) {
  const match = /^Bearer\s+([A-Za-z0-9_-]{32,160})$/i.exec(String(header || ''));
  return match ? match[1] : '';
}

function createSession(db, userId, options = {}) {
  const now = Number(options.now) || Date.now();
  const lifetime = Number(options.lifetimeSeconds) || 12 * 60 * 60;
  const token = randomToken();
  const csrfToken = randomToken(24);
  const session = {
    id: crypto.randomUUID(),
    userId,
    tokenHash: tokenHash(token),
    csrfToken,
    createdAt: now,
    expiresAt: now + lifetime * 1000,
  };
  db.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, csrf_token, created_at, expires_at, last_used_at)
    VALUES (@id, @userId, @tokenHash, @csrfToken, @createdAt, @expiresAt, @createdAt)
  `).run(session);
  return { token, csrfToken, expiresAt: session.expiresAt };
}

function findSession(db, token, now = Date.now()) {
  if (!token || token.length < 32 || token.length > 160) return null;
  const row = db.prepare(`
    SELECT s.id AS session_id, s.user_id, s.csrf_token, s.expires_at,
           u.username, u.email, u.created_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(tokenHash(token), now);
  if (!row) return null;
  db.prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(now, row.session_id);
  db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').run(now, row.user_id);
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    csrfToken: row.csrf_token,
    expiresAt: row.expires_at,
    user: { id: row.user_id, username: row.username, email: row.email, createdAt: row.created_at },
  };
}

function sessionTokenFromRequest(request, cookieName) {
  const apiToken = bearerToken(request.headers.authorization);
  if (apiToken) return { token: apiToken, source: 'bearer' };
  const cookies = parseCookies(request.headers.cookie);
  const cookieToken = cookies[cookieName] || '';
  return cookieToken ? { token: cookieToken, source: 'cookie' } : null;
}

function cookieValue(token, options = {}) {
  const parts = [
    (options.name || 'dw_session') + '=' + encodeURIComponent(token),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (options.secure) parts.push('Secure');
  if (options.maxAge != null) parts.push('Max-Age=' + Math.max(0, Math.floor(options.maxAge)));
  return parts.join('; ');
}

function clearCookie(options = {}) {
  return cookieValue('', { ...options, maxAge: 0 });
}

module.exports = {
  hashPassword,
  verifyPassword,
  randomToken,
  tokenHash,
  safeEqual,
  parseCookies,
  bearerToken,
  createSession,
  findSession,
  sessionTokenFromRequest,
  cookieValue,
  clearCookie,
};
