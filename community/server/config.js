'use strict';

const path = require('node:path');

// Centralize deployment settings so the app has one documented way to move
// from localhost to a real Node host without checking secrets into source.
function loadConfig(env = process.env) {
  const rawPort = env.PORT == null || env.PORT === '' ? '4173' : String(env.PORT);
  if (!/^\d+$/.test(rawPort)) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const production = env.NODE_ENV === 'production';
  const appRoot = path.resolve(__dirname, '..');
  const dataDir = path.resolve(env.DATA_DIR || path.join(appRoot, 'data'));
  const databasePath = path.resolve(env.DATABASE_PATH || path.join(dataDir, 'community.sqlite'));
  let publicOrigin = null;

  if (env.PUBLIC_ORIGIN) {
    let parsed;
    try {
      parsed = new URL(env.PUBLIC_ORIGIN);
    } catch (_) {
      throw new Error('PUBLIC_ORIGIN must be a full http:// or https:// origin.');
    }
    if (
      !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.pathname !== '/' || parsed.search || parsed.hash
    ) {
      throw new Error('PUBLIC_ORIGIN must contain only the scheme, host, and optional port.');
    }
    publicOrigin = parsed.origin;
  }

  if (production && (!publicOrigin || !publicOrigin.startsWith('https://'))) {
    throw new Error('Production requires PUBLIC_ORIGIN set to the site HTTPS origin.');
  }

  const cookieName = String(env.COOKIE_NAME || (production ? '__Host-dw_session' : 'dw_session'));
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cookieName)) {
    throw new Error('COOKIE_NAME must contain only letters, numbers, underscores, or hyphens.');
  }
  if (production && !cookieName.startsWith('__Host-')) {
    throw new Error('Production COOKIE_NAME must use the __Host- prefix to prevent subdomain cookie injection.');
  }

  return {
    appRoot,
    publicDir: path.join(appRoot, 'public'),
    dataDir,
    databasePath,
    host: String(env.HOST || '0.0.0.0'),
    port,
    production,
    publicOrigin,
    trustProxy: env.TRUST_PROXY === '1',
    cookieName,
    bodyLimitBytes: 64 * 1024,
    standardSessionSeconds: 12 * 60 * 60,
    rememberedSessionSeconds: 30 * 24 * 60 * 60,
  };
}

module.exports = { loadConfig };
