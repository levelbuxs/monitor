'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('./errors');

const MAX_PRODUCTS_PER_SOURCE = 300;
const MAX_PRODUCTS_PER_USER = 500;
const MAX_PRODUCT_URL = 2048;
const MAX_TITLE = 240;
const MAX_KEYWORDS = 300;

function text(value, max, label, required = false) {
  const clean = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !clean) throw new HttpError(400, label + ' is required.', 'invalid_product');
  if (clean.length > max) throw new HttpError(400, label + ' is too long.', 'invalid_product');
  return clean;
}

function validHttpsUrl(value, label, optional = false) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw && optional) return '';
  if (raw.length > MAX_PRODUCT_URL) throw new HttpError(400, label + ' is too long.', 'invalid_product');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_) {
    throw new HttpError(400, label + ' must be a valid HTTPS URL.', 'invalid_product');
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.port || parsed.username || parsed.password) {
    throw new HttpError(400, label + ' must be a valid HTTPS URL on the standard port without embedded credentials.', 'invalid_product');
  }
  const normalized = parsed.toString();
  if (normalized.length > MAX_PRODUCT_URL) throw new HttpError(400, label + ' is too long.', 'invalid_product');
  return normalized;
}

function normalizeKeywords(value, title) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/);
  const words = new Set();
  for (const entry of raw) {
    const word = String(entry || '').trim().toLowerCase().replace(/[^\p{L}\p{N}+#.-]/gu, '');
    if (word.length < 2 || word.length > 32) continue;
    words.add(word);
    if (words.size >= 20) break;
  }
  for (const word of String(title || '').toLowerCase().match(/[\p{L}\p{N}]{2,32}/gu) || []) {
    words.add(word);
    if (words.size >= 20) break;
  }
  return Array.from(words).join(' ').slice(0, MAX_KEYWORDS);
}

function normalizeMarketplace(value) {
  const marketplace = String(value || '').trim().toLowerCase();
  if (marketplace !== 'walmart') {
    throw new HttpError(400, 'Only Walmart product sharing is enabled in this release.', 'invalid_marketplace');
  }
  return marketplace;
}

function isWalmartImageUrl(value) {
  if (!value) return true;
  const hostname = new URL(value).hostname.toLowerCase();
  return hostname === 'walmart.com' || hostname.endsWith('.walmart.com') ||
    hostname === 'walmartimages.com' || hostname.endsWith('.walmartimages.com');
}

function normalizeProduct(input) {
  const source = input && typeof input === 'object' ? input : {};
  const title = text(source.title, MAX_TITLE, 'Product title', true);
  const url = validHttpsUrl(source.url || source.link, 'Product link');
  const hostname = new URL(url).hostname.toLowerCase();
  if (hostname !== 'walmart.com' && !hostname.endsWith('.walmart.com')) {
    throw new HttpError(400, 'Shared product links must point to Walmart.com.', 'invalid_marketplace_url');
  }
  const imageUrl = validHttpsUrl(source.imageUrl || source.image, 'Image link', true);
  if (!isWalmartImageUrl(imageUrl)) {
    throw new HttpError(400, 'Image links must use a Walmart-owned domain.', 'invalid_image_url');
  }
  const price = text(source.price, 40, 'Price');
  const currency = String(source.currency || 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'Currency must be a three-letter code.', 'invalid_product');
  return {
    title,
    price,
    currency,
    url,
    imageUrl,
    keywords: normalizeKeywords(source.keywords, title),
  };
}

function normalizeSourceId(value) {
  const sourceId = String(value || '').trim();
  if (!/^[A-Za-z0-9:_-]{1,128}$/.test(sourceId)) {
    throw new HttpError(400, 'A valid sourceId is required.', 'invalid_source');
  }
  return sourceId;
}

function normalizeSourceKey(value) {
  const key = String(value || '').trim();
  if (!key || key.length > 256 || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new HttpError(400, 'Each product needs a stable key of at most 256 characters.', 'invalid_source');
  }
  return key;
}

function ensureActiveProductCapacity(db, userId, currentCount, additional = 1) {
  if (currentCount + additional <= MAX_PRODUCTS_PER_USER) return;
  throw new HttpError(409, 'Your account can have up to ' + MAX_PRODUCTS_PER_USER + ' active products.', 'product_limit');
}

function addEvent(db, { userId, productId, sourceId, eventType, at }) {
  db.prepare(`
    INSERT INTO product_events (id, user_id, product_id, source_id, event_type, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), userId, productId || null, sourceId, eventType, at);
}

function publicProduct(row) {
  return {
    id: row.id,
    title: row.title,
    price: row.price,
    currency: row.currency,
    url: row.url,
    imageUrl: row.image_url,
    marketplace: row.marketplace,
    keywords: row.keywords ? row.keywords.split(' ').filter(Boolean) : [],
    updatedAt: row.updated_at,
    checkedAt: row.last_seen_at,
    username: row.username,
  };
}

function ownedProduct(row) {
  return {
    ...publicProduct(row),
    sourceId: row.source_id,
    sourceKey: row.source_key,
    isPublic: !!row.is_public,
    isSuppressed: !!row.is_suppressed,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
  };
}

function listPublicProducts(db, options = {}) {
  const rawQuery = String(options.query || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const page = Math.max(1, Math.min(10000, Math.floor(Number(options.page) || 1)));
  const limit = Math.max(1, Math.min(48, Math.floor(Number(options.limit) || 24)));
  const offset = (page - 1) * limit;
  const escaped = rawQuery.replace(/[\\%_]/g, '\\$&');
  const pattern = '%' + escaped + '%';
  const where = `p.is_public = 1 AND p.deleted_at IS NULL AND p.marketplace = 'walmart'
    AND (? = '' OR p.title LIKE ? ESCAPE '\\' OR p.keywords LIKE ? ESCAPE '\\')`;
  const total = db.prepare(`SELECT COUNT(*) AS total FROM products p WHERE ${where}`).get(rawQuery, pattern, pattern).total;
  const rows = db.prepare(`
    SELECT p.*, u.username
      FROM products p JOIN users u ON u.id = p.user_id
     WHERE ${where}
     ORDER BY p.updated_at DESC, p.id ASC
     LIMIT ? OFFSET ?
  `).all(rawQuery, pattern, pattern, limit, offset);
  return { items: rows.map(publicProduct), page, limit, total, pages: Math.ceil(total / limit) };
}

function listOwnedProducts(db, userId) {
  const rows = db.prepare(`
    SELECT p.*, u.username
      FROM products p JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ? AND p.deleted_at IS NULL
     ORDER BY p.updated_at DESC, p.id ASC
     LIMIT 500
  `).all(userId);
  return rows.map(ownedProduct);
}

function getUserStats(db, userId) {
  const products = db.prepare(`
    SELECT
      SUM(CASE WHEN is_public = 1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS active_products,
      SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS saved_products
    FROM products WHERE user_id = ?
  `).get(userId);
  const events = db.prepare(`
    SELECT
      SUM(CASE WHEN event_type = 'new' THEN 1 ELSE 0 END) AS new_products,
      SUM(CASE WHEN event_type = 'updated' THEN 1 ELSE 0 END) AS updates,
      SUM(CASE WHEN event_type = 'removed' THEN 1 ELSE 0 END) AS removed
    FROM product_events WHERE user_id = ?
  `).get(userId);
  const lastActivity = db.prepare('SELECT MAX(occurred_at) AS at FROM product_events WHERE user_id = ?').get(userId).at;
  return {
    activeProducts: Number(products.active_products || 0),
    savedProducts: Number(products.saved_products || 0),
    newProducts: Number(events.new_products || 0),
    updates: Number(events.updates || 0),
    removed: Number(events.removed || 0),
    lastActivity: lastActivity || null,
  };
}

function listLeaderboard(db, limit = 10) {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
  // Aggregate products and history separately; joining both raw tables would
  // multiply rows and inflate scores whenever a contributor has several events.
  const rows = db.prepare(`
    WITH product_stats AS (
      SELECT user_id,
        SUM(CASE WHEN is_public = 1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS active_products,
        MAX(CASE WHEN is_public = 1 AND deleted_at IS NULL THEN last_seen_at END) AS last_activity
      FROM products GROUP BY user_id
    ),
    event_stats AS (
      SELECT e.user_id,
        SUM(CASE WHEN e.event_type = 'new' THEN 1 ELSE 0 END) AS new_products,
        SUM(CASE WHEN e.event_type = 'updated' THEN 1 ELSE 0 END) AS updates
      FROM product_events e
      JOIN products visible ON visible.id = e.product_id
      WHERE visible.is_public = 1 AND visible.deleted_at IS NULL
      GROUP BY e.user_id
    )
    SELECT u.id, u.username, u.created_at,
      COALESCE(p.active_products, 0) AS active_products,
      COALESCE(e.new_products, 0) AS new_products,
      COALESCE(e.updates, 0) AS updates,
      p.last_activity
    FROM users u
    LEFT JOIN product_stats p ON p.user_id = u.id
    LEFT JOIN event_stats e ON e.user_id = u.id
    WHERE COALESCE(p.active_products, 0) > 0
    ORDER BY active_products DESC, new_products DESC, u.created_at ASC, u.username_key ASC
    LIMIT ?
  `).all(safeLimit);
  return rows.map((row, index) => ({
    rank: index + 1,
    username: row.username,
    activeProducts: Number(row.active_products || 0),
    newProducts: Number(row.new_products || 0),
    updates: Number(row.updates || 0),
    lastActivity: row.last_activity || null,
  }));
}

function getPublicProfile(db, username) {
  const user = db.prepare('SELECT id, username, created_at FROM users WHERE username_key = ?').get(String(username || '').toLowerCase());
  if (!user) return null;
  // Public profiles include only public product activity. Private drafts and
  // unpublished history remain visible to the owner through /api/me/stats.
  const productStats = db.prepare(`
    SELECT COUNT(*) AS active_products, MAX(last_seen_at) AS last_activity
      FROM products WHERE user_id = ? AND is_public = 1 AND deleted_at IS NULL
  `).get(user.id);
  const eventStats = db.prepare(`
    SELECT
      SUM(CASE WHEN e.event_type = 'new' THEN 1 ELSE 0 END) AS new_products,
      SUM(CASE WHEN e.event_type = 'updated' THEN 1 ELSE 0 END) AS updates
      FROM product_events e JOIN products p ON p.id = e.product_id
     WHERE e.user_id = ? AND p.is_public = 1 AND p.deleted_at IS NULL
  `).get(user.id);
  const stats = {
    activeProducts: Number(productStats.active_products || 0),
    newProducts: Number(eventStats.new_products || 0),
    updates: Number(eventStats.updates || 0),
    lastActivity: productStats.last_activity || null,
  };
  const products = db.prepare(`
    SELECT p.*, u.username FROM products p JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ? AND p.is_public = 1 AND p.deleted_at IS NULL
     ORDER BY p.updated_at DESC LIMIT 100
  `).all(user.id).map(publicProduct);
  return { username: user.username, joinedAt: user.created_at, stats, products };
}

function recordProduct(db, context, productInput, options = {}) {
  const { userId, sourceId, sourceKey, marketplace, now } = context;
  const product = normalizeProduct(productInput);
  const key = normalizeSourceKey(sourceKey);
  const existing = db.prepare(`
    SELECT * FROM products
     WHERE user_id = ? AND source_id = ? AND marketplace = ? AND source_key = ?
  `).get(userId, sourceId, marketplace, key);
  const publicFlag = options.isPublic === true ? 1 : 0;
  const id = existing ? existing.id : crypto.randomUUID();
  const isNew = !existing || existing.deleted_at != null;
  const changed = existing && !isNew && (
    existing.title !== product.title || existing.price !== product.price ||
    existing.currency !== product.currency || existing.url !== product.url ||
    existing.image_url !== product.imageUrl || existing.keywords !== product.keywords
  );
  const wasPublic = !!(existing && existing.is_public && existing.deleted_at == null);
  const checkedAtChanged = !!(wasPublic && Number(existing.last_seen_at) !== Number(now));

  // A user's explicit delete is a durable opt-out. Later scraper snapshots may
  // refresh metadata, but must not silently republish that item.
  if (existing && existing.is_suppressed) {
    db.prepare(`
      UPDATE products
         SET title = ?, price = ?, currency = ?, url = ?, image_url = ?, keywords = ?,
             last_seen_at = ?, is_public = 0
       WHERE id = ? AND user_id = ?
    `).run(product.title, product.price, product.currency, product.url, product.imageUrl,
      product.keywords, now, existing.id, userId);
    return {
      id,
      isNew: false,
      changed: false,
      suppressed: true,
      accountChanged: !!changed && existing.deleted_at == null,
      publicChanged: false,
    };
  }

  db.prepare(`
    INSERT INTO products (
      id, user_id, source_id, source_key, marketplace, title, price, currency,
      url, image_url, keywords, is_public, created_at, updated_at, last_seen_at, deleted_at
    ) VALUES (
      @id, @userId, @sourceId, @sourceKey, @marketplace, @title, @price, @currency,
      @url, @imageUrl, @keywords, @isPublic, @now, @now, @now, NULL
    )
    ON CONFLICT (user_id, source_id, marketplace, source_key) DO UPDATE SET
      title = excluded.title,
      price = excluded.price,
      currency = excluded.currency,
      url = excluded.url,
      image_url = excluded.image_url,
      keywords = excluded.keywords,
      is_public = excluded.is_public,
      updated_at = CASE
        WHEN products.title != excluded.title OR products.price != excluded.price OR
             products.currency != excluded.currency OR products.url != excluded.url OR
             products.image_url != excluded.image_url OR products.keywords != excluded.keywords OR
             products.is_public != excluded.is_public OR products.deleted_at IS NOT NULL
        THEN excluded.updated_at ELSE products.updated_at END,
      last_seen_at = excluded.last_seen_at,
      deleted_at = NULL
  `).run({
    id, userId, sourceId, sourceKey: key, marketplace,
    title: product.title, price: product.price, currency: product.currency,
    url: product.url, imageUrl: product.imageUrl, keywords: product.keywords,
    isPublic: publicFlag, now,
  });

  if (isNew) addEvent(db, { userId, productId: id, sourceId, eventType: 'new', at: now });
  else if (changed) addEvent(db, { userId, productId: id, sourceId, eventType: 'updated', at: now });
  if (publicFlag && !wasPublic) addEvent(db, { userId, productId: id, sourceId, eventType: 'published', at: now });
  if (!publicFlag && wasPublic) addEvent(db, { userId, productId: id, sourceId, eventType: 'unpublished', at: now });
  const publicChanged = (publicFlag && (!wasPublic || isNew || changed || checkedAtChanged)) || (wasPublic && !publicFlag);
  return {
    id,
    isNew: !!isNew,
    changed: !!changed,
    accountChanged: !!(isNew || changed || (!!publicFlag !== wasPublic)),
    publicChanged: !!publicChanged,
  };
}

function syncSnapshot(db, userId, rawBody, now = Date.now()) {
  const body = rawBody && typeof rawBody === 'object' ? rawBody : {};
  const sourceId = normalizeSourceId(body.sourceId);
  const marketplace = normalizeMarketplace(body.marketplace);
  const share = body.share === true;
  const products = Array.isArray(body.products) ? body.products : [];
  if (products.length > MAX_PRODUCTS_PER_SOURCE) {
    throw new HttpError(400, 'A snapshot may contain at most ' + MAX_PRODUCTS_PER_SOURCE + ' products.', 'snapshot_too_large');
  }
  if (body.completeSnapshot !== true) {
    throw new HttpError(400, 'A complete successful page snapshot is required before products can be synchronized.', 'incomplete_snapshot');
  }

  const run = db.transaction(() => {
    const counts = { added: 0, updated: 0, removed: 0, public: 0 };
    if (!share) {
      const active = db.prepare(`
        SELECT id FROM products
         WHERE user_id = ? AND source_id = ? AND marketplace = ? AND is_public = 1 AND deleted_at IS NULL
      `).all(userId, sourceId, marketplace);
      db.prepare(`
        UPDATE products SET is_public = 0, updated_at = ?
         WHERE user_id = ? AND source_id = ? AND marketplace = ? AND is_public = 1 AND deleted_at IS NULL
      `).run(now, userId, sourceId, marketplace);
      for (const row of active) {
        addEvent(db, { userId, productId: row.id, sourceId, eventType: 'unpublished', at: now });
      }
      const changed = active.length > 0;
      return { ...counts, unpublished: active.length, accountChanged: changed, publicChanged: changed };
    }

    let accountChanged = false;
    let publicChanged = false;
    const seen = new Set();
    const incoming = [];
    for (const item of products) {
      const key = normalizeSourceKey(item && item.key);
      if (seen.has(key)) continue;
      seen.add(key);
      incoming.push({ item, key });
    }
    let activeCount = Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE user_id = ? AND deleted_at IS NULL').get(userId).count || 0);
    const sourceActive = db.prepare(`
      SELECT source_key FROM products
       WHERE user_id = ? AND source_id = ? AND marketplace = ? AND is_public = 1 AND deleted_at IS NULL
    `).all(userId, sourceId, marketplace);
    for (const row of sourceActive) {
      if (!seen.has(row.source_key)) activeCount--;
    }

    for (const { item, key } of incoming) {
      const result = recordProduct(db, { userId, sourceId, sourceKey: key, marketplace, now }, item, { isPublic: true });
      if (result.isNew && !result.suppressed) {
        ensureActiveProductCapacity(db, userId, activeCount);
        activeCount++;
        counts.added++;
      } else if (result.changed) {
        counts.updated++;
      }
      if (result.accountChanged) accountChanged = true;
      if (result.publicChanged) publicChanged = true;
      if (!result.suppressed) counts.public++;
    }

    const existingRows = db.prepare(`
      SELECT id, source_key FROM products
       WHERE user_id = ? AND source_id = ? AND marketplace = ? AND is_public = 1 AND deleted_at IS NULL
    `).all(userId, sourceId, marketplace);
    const markRemoved = db.prepare(`
      UPDATE products SET is_public = 0, deleted_at = ?, updated_at = ?
       WHERE id = ? AND user_id = ?
    `);
    for (const row of existingRows) {
      if (seen.has(row.source_key)) continue;
      markRemoved.run(now, now, row.id, userId);
      addEvent(db, { userId, productId: row.id, sourceId, eventType: 'removed', at: now });
      counts.removed++;
      accountChanged = true;
      publicChanged = true;
    }
    return { ...counts, accountChanged, publicChanged };
  });

  return run();
}

function createManualProduct(db, userId, body, now = Date.now()) {
  const sourceId = normalizeSourceId(body && body.sourceId || 'web-manual');
  const sourceKey = normalizeSourceKey(body && body.sourceKey || crypto.randomUUID());
  const marketplace = normalizeMarketplace(body && body.marketplace || 'walmart');
  const productInput = normalizeProduct(body);
  const create = db.transaction(() => {
    const existing = db.prepare(`
      SELECT id, is_suppressed, deleted_at FROM products
       WHERE user_id = ? AND source_id = ? AND marketplace = ? AND source_key = ?
    `).get(userId, sourceId, marketplace, sourceKey);
    if (!existing || (existing.deleted_at != null && !existing.is_suppressed)) {
      const activeCount = Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE user_id = ? AND deleted_at IS NULL').get(userId).count || 0);
      ensureActiveProductCapacity(db, userId, activeCount);
    }
    const product = recordProduct(db, { userId, sourceId, sourceKey, marketplace, now }, productInput, {
      isPublic: !!(body && body.isPublic),
    });
    const row = db.prepare(`
      SELECT p.*, u.username FROM products p JOIN users u ON u.id = p.user_id WHERE p.id = ? AND p.user_id = ?
    `).get(product.id, userId);
    return {
      product: ownedProduct(row),
      accountChanged: product.accountChanged,
      publicChanged: product.publicChanged,
    };
  });
  return create();
}

function updateOwnedProduct(db, userId, id, body, now = Date.now()) {
  const existing = db.prepare('SELECT * FROM products WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(id, userId);
  if (!existing) throw new HttpError(404, 'Product not found.', 'not_found');
  const source = body && typeof body === 'object' ? body : {};
  const product = normalizeProduct({
    title: source.title !== undefined ? source.title : existing.title,
    price: source.price !== undefined ? source.price : existing.price,
    currency: source.currency !== undefined ? source.currency : existing.currency,
    url: source.url !== undefined ? source.url : existing.url,
    imageUrl: source.imageUrl !== undefined ? source.imageUrl : existing.image_url,
    keywords: source.keywords !== undefined ? source.keywords : existing.keywords,
  });
  const isPublic = source.isPublic === undefined ? !!existing.is_public : source.isPublic === true;
  const isSuppressed = isPublic
    ? 0
    : (existing.source_id !== 'web-manual' && existing.is_public ? 1 : Number(existing.is_suppressed || 0));
  const changed = existing.title !== product.title || existing.price !== product.price ||
    existing.currency !== product.currency || existing.url !== product.url ||
    existing.image_url !== product.imageUrl || existing.keywords !== product.keywords;
  const visibilityChanged = !!existing.is_public !== isPublic;
  db.prepare(`
    UPDATE products
       SET title = ?, price = ?, currency = ?, url = ?, image_url = ?, keywords = ?,
           is_public = ?, is_suppressed = ?, updated_at = ?
     WHERE id = ? AND user_id = ?
  `).run(product.title, product.price, product.currency, product.url, product.imageUrl,
    product.keywords, isPublic ? 1 : 0, isSuppressed, changed || visibilityChanged ? now : existing.updated_at, id, userId);
  if (changed) addEvent(db, { userId, productId: id, sourceId: existing.source_id, eventType: 'updated', at: now });
  if (visibilityChanged) addEvent(db, { userId, productId: id, sourceId: existing.source_id, eventType: isPublic ? 'published' : 'unpublished', at: now });
  const row = db.prepare(`
    SELECT p.*, u.username FROM products p JOIN users u ON u.id = p.user_id WHERE p.id = ? AND p.user_id = ?
  `).get(id, userId);
  return {
    product: ownedProduct(row),
    accountChanged: !!(changed || visibilityChanged),
    publicChanged: !!((existing.is_public || isPublic) && (changed || visibilityChanged)),
  };
}

function deleteOwnedProduct(db, userId, id, now = Date.now()) {
  const existing = db.prepare('SELECT * FROM products WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(id, userId);
  if (!existing) throw new HttpError(404, 'Product not found.', 'not_found');
  db.prepare('UPDATE products SET is_public = 0, is_suppressed = 1, deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(now, now, id, userId);
  addEvent(db, { userId, productId: id, sourceId: existing.source_id, eventType: 'removed', at: now });
  return { ok: true, accountChanged: true, publicChanged: !!existing.is_public };
}

module.exports = {
  normalizeProduct,
  normalizeMarketplace,
  normalizeSourceId,
  normalizeSourceKey,
  listPublicProducts,
  listOwnedProducts,
  getUserStats,
  listLeaderboard,
  getPublicProfile,
  syncSnapshot,
  createManualProduct,
  updateOwnedProduct,
  deleteOwnedProduct,
};
