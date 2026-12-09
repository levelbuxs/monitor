'use strict';

const crypto = require('node:crypto');
const { hashPassword, verifyPassword, createSession, findSession, sessionTokenFromRequest } = require('./security');
const { HttpError } = require('./errors');

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,24}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let dummyHashPromise = null;

function cleanUsername(value) {
  const username = String(value || '').normalize('NFKC').trim();
  if (!USERNAME_PATTERN.test(username)) {
    throw new HttpError(400, 'Username must be 3–24 characters using letters, numbers, underscores, or hyphens.', 'invalid_username');
  }
  return { username, key: username.toLowerCase() };
}

function cleanEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new HttpError(400, 'Enter a valid email address.', 'invalid_email');
  }
  return { email, key: email };
}

function cleanPassword(value) {
  const password = String(value || '');
  if (password.length < 10) throw new HttpError(400, 'Use a password with at least 10 characters.', 'weak_password');
  if (Buffer.byteLength(password, 'utf8') > 128 || /[\u0000-\u001f\u007f]/.test(password)) {
    throw new HttpError(400, 'Password must be at most 128 bytes and contain no control characters.', 'invalid_password');
  }
  return password;
}

function publicUser(row) {
  return { id: row.id, username: row.username, email: row.email, createdAt: row.created_at };
}

async function registerUser(db, input, options = {}) {
  const username = cleanUsername(input && input.username);
  const email = cleanEmail(input && input.email);
  const password = cleanPassword(input && input.password);
  const passwordHash = await hashPassword(password);
  const now = Number(options.now) || Date.now();
  const id = crypto.randomUUID();

  const createAccount = db.transaction(() => {
    db.prepare(`
      INSERT INTO users (id, username, username_key, email, email_key, password_hash, created_at, last_active_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, username.username, username.key, email.email, email.key, passwordHash, now, now);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const session = createSession(db, id, {
      now,
      lifetimeSeconds: options.lifetimeSeconds,
    });
    return { user: publicUser(user), session };
  });

  try {
    return createAccount();
  } catch (error) {
    if (String(error && error.code).startsWith('SQLITE_CONSTRAINT')) {
      throw new HttpError(409, 'That username or email is already registered.', 'account_exists');
    }
    throw error;
  }
}

async function loginUser(db, input, options = {}) {
  const identifier = String(input && (input.identifier || input.email || input.username) || '').trim().slice(0, 254);
  const password = cleanPasswordForLogin(input && input.password);
  const key = identifier.toLowerCase();
  const user = db.prepare('SELECT * FROM users WHERE email_key = ? OR username_key = ?').get(key, key);
  if (!user) {
    if (!dummyHashPromise) dummyHashPromise = hashPassword('not-a-real-user-password');
    await verifyPassword(password, await dummyHashPromise);
    throw new HttpError(401, 'Email/username or password is incorrect.', 'invalid_credentials');
  }
  const matches = await verifyPassword(password, user.password_hash);
  if (!matches) throw new HttpError(401, 'Email/username or password is incorrect.', 'invalid_credentials');

  const now = Number(options.now) || Date.now();
  const createLoginSession = db.transaction(() => {
    db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').run(now, user.id);
    return createSession(db, user.id, {
      now,
      lifetimeSeconds: options.lifetimeSeconds,
    });
  });
  const session = createLoginSession();
  return { user: publicUser(user), session };
}

function cleanPasswordForLogin(value) {
  const password = String(value || '');
  if (!password || Buffer.byteLength(password, 'utf8') > 128 || /[\u0000-\u001f\u007f]/.test(password)) {
    throw new HttpError(401, 'Email/username or password is incorrect.', 'invalid_credentials');
  }
  return password;
}

function currentSession(db, request, config, now = Date.now()) {
  const tokenInfo = sessionTokenFromRequest(request, config.cookieName);
  if (!tokenInfo) return null;
  const session = findSession(db, tokenInfo.token, now);
  if (!session) return null;
  return { ...session, authSource: tokenInfo.source };
}

module.exports = {
  cleanUsername,
  cleanEmail,
  cleanPassword,
  publicUser,
  registerUser,
  loginUser,
  currentSession,
};
