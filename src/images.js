// Local image cache for the page copy. Snapshots reference product images whose
// CDN URLs expire, so each image is downloaded once, stored by URL hash, and the
// stored markup is rewritten to a custom scheme served from that cache.
//
// A small sidecar file next to each cached image remembers the original URL. If
// the image was never downloaded (offline, rate limited, a later snapshot), the
// protocol handler falls back to that URL and caches the bytes on the way
// through, so old snapshots keep working instead of showing a broken image.

const { app, net, protocol } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEME = 'driftwatch-img';
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_PER_SNAPSHOT = 80;
const MAX_INFLIGHT = 4;
const TTL_MS = 15000;

// Small cache sizes are useful in tests; production keeps a few thousand files.
const MAX_FILES = (() => {
  const override = Math.floor(Number(process.env.DRIFTWATCH_CACHE_MAX));
  return Number.isFinite(override) && override > 0 ? override : 3000;
})();

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  img: 'application/octet-stream',
};

let registered = false;
let fileCount = null;
let inflight = 0;
let pruning = null;
const downloading = new Map();

try {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: false, secure: true, supportFetchAPI: false } },
  ]);
} catch (_) {
  /* already registered (hot reload) */
}

function cacheDir() {
  return path.join(app.getPath('userData'), 'cache', 'images');
}

function fileNameFor(url) {
  const hash = crypto.createHash('sha1').update(String(url)).digest('hex');
  const match = /\.(png|jpe?g|webp|gif|svg|avif)(?:[?#]|$)/i.exec(String(url));
  const ext = match ? match[1].toLowerCase().replace('jpeg', 'jpg') : 'img';
  return hash + '.' + ext;
}

function mimeFor(name) {
  const ext = name.split('.').pop();
  return MIME[ext] || MIME.img;
}

function countFiles() {
  if (fileCount != null) return fileCount;
  try {
    // Sidecar .url files are bookkeeping, not images, and must not halve the
    // number of images the budget allows.
    fileCount = fs.readdirSync(cacheDir()).filter((name) => !name.endsWith('.url')).length;
  } catch (_) {
    fileCount = 0;
  }
  return fileCount;
}

// A crash or a full disk must not leave a half-written image that is later
// served as if it were complete. Write a unique temporary file in the cache
// directory and rename it into place, which is atomic on the same volume.
async function writeFileAtomic(file, data) {
  const dir = path.dirname(file);
  await fs.promises.mkdir(dir, { recursive: true });
  const temp = path.join(
    dir,
    '.dw-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.tmp'
  );
  try {
    await fs.promises.writeFile(temp, data);
    await fs.promises.rename(temp, file);
  } catch (err) {
    try {
      await fs.promises.unlink(temp);
    } catch (_) {
      /* the temp file was never created or the rename already consumed it */
    }
    throw err;
  }
}

function sniffMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.slice(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  const head = buffer.slice(0, 200).toString('utf8').trim().toLowerCase();
  if (head.includes('<svg')) return 'image/svg+xml';
  if (buffer.slice(4, 8).toString('ascii') === 'ftyp') return 'image/avif';
  return null;
}

async function requestImage(url, referer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TTL_MS);
  try {
    const headers = {
      accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      'user-agent': USER_AGENT,
    };
    if (referer) headers.referer = referer;
    return await net.fetch(url, { signal: controller.signal, headers });
  } finally {
    clearTimeout(timer);
  }
}

// The file cap has to remove something, otherwise a full cache silently stops
// working forever. Drop the oldest files down to 90% of the cap.
async function pruneCache() {
  const dir = cacheDir();
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch (_) {
    fileCount = 0;
    return;
  }

  const images = names.filter((name) => !name.endsWith('.url'));
  if (images.length <= MAX_FILES) {
    fileCount = images.length;
    return;
  }

  const entries = [];
  for (const name of names.filter((entry) => !entry.endsWith('.url'))) {
    try {
      const stat = await fs.promises.stat(path.join(dir, name));
      entries.push({ name, at: stat.mtimeMs });
    } catch (_) {
      /* vanished meanwhile */
    }
  }

  entries.sort((a, b) => a.at - b.at);
  const removeCount = entries.length - Math.floor(MAX_FILES * 0.9);
  for (let index = 0; index < removeCount; index++) {
    try {
      await fs.promises.unlink(path.join(dir, entries[index].name));
    } catch (_) {
      /* already gone */
    }
    try {
      await fs.promises.unlink(path.join(dir, entries[index].name + '.url'));
    } catch (_) {
      /* no sidecar */
    }
  }

  fileCount = entries.length - removeCount;
}

function ensureRoom() {
  if (countFiles() <= MAX_FILES) return Promise.resolve();
  if (!pruning) {
    pruning = pruneCache().finally(() => {
      pruning = null;
    });
  }
  return pruning;
}

function rememberUrl(name, url, referer) {
  const file = path.join(cacheDir(), name + '.url');
  const payload = JSON.stringify({ url: url, referer: referer || '' });
  return fs.promises
    .access(file)
    .catch(() => writeFileAtomic(file, payload))
    .catch(() => {});
}

async function downloadImage(url, referer) {
  const dir = cacheDir();
  const name = fileNameFor(url);
  const file = path.join(dir, name);

  try {
    const stat = await fs.promises.stat(file);
    if (stat.isFile() && stat.size > 0) {
      await fs.promises.access(file, fs.constants.R_OK);
      return name;
    }
    // A zero-byte file is an interrupted write, not a cache hit. Remove it so
    // this fetch can replace it instead of the empty file living forever.
    if (stat.isFile()) await fs.promises.unlink(file).catch(() => {});
  } catch (_) {
    /* missing or unreadable: fetch it again */
  }

  if (downloading.has(name)) return downloading.get(name);
  if (inflight >= MAX_INFLIGHT) return name;

  const job = (async () => {
    await ensureRoom();
    inflight++;
    try {
      const response = await requestImage(url, referer);
      if (!response || !response.ok) return name;

      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_BYTES) return name;

      await writeFileAtomic(file, buffer);
      fileCount = null; // recount lazily; pruning may have changed the total
    } catch (_) {
      /* offline, blocked or timed out: the sidecar keeps the remote fallback */
    } finally {
      inflight--;
    }
    return name;
  })();

  downloading.set(name, job);
  try {
    return await job;
  } finally {
    downloading.delete(name);
  }
}

function registerImageProtocol() {
  if (registered) return;
  registered = true;

  protocol.handle(SCHEME, async (request) => {
    const dir = cacheDir();
    let name = '';
    try {
      const url = new URL(request.url);
      name = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    } catch (_) {
      return new Response('Not found', { status: 404 });
    }

    if (!/^[0-9a-f]{40}\.[a-z0-9]{2,4}$/.test(name)) {
      return new Response('Not found', { status: 404 });
    }

    const file = path.join(dir, name);
    if (!file.startsWith(dir)) return new Response('Not found', { status: 404 });

    try {
      const data = await fs.promises.readFile(file);
      if (data.length > 0) {
        const type = sniffMime(data) || mimeFor(name);
        return new Response(data, { headers: { 'content-type': type, 'cache-control': 'max-age=31536000' } });
      }
      // An empty cache file is a failed earlier write, not an image. Remove it
      // and fall through to the remembered remote URL instead of serving a
      // broken empty response.
      await fs.promises.unlink(file).catch(() => {});
    } catch (_) {
      /* not downloaded yet: fall through to the remembered remote URL */
    }

    try {
      const raw = (await fs.promises.readFile(file + '.url', 'utf8')).trim();
      let remote = raw;
      let referer = '';
      if (raw.startsWith('{')) {
        try {
          const parsed = JSON.parse(raw);
          remote = String(parsed.url || '');
          referer = String(parsed.referer || '');
        } catch (_) {
          /* fall back to the raw text */
        }
      }
      if (!/^https?:\/\//i.test(remote)) return new Response('Not found', { status: 404 });

      const response = await requestImage(remote, referer);
      if (!response || !response.ok) return new Response('Not found', { status: 404 });

      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_BYTES) return new Response('Not found', { status: 404 });

      await writeFileAtomic(file, buffer).catch(() => {});
      fileCount = null;
      const type = sniffMime(buffer) || mimeFor(name);
      return new Response(buffer, { headers: { 'content-type': type, 'cache-control': 'max-age=31536000' } });
    } catch (_) {
      return new Response('Not found', { status: 404 });
    }
  });
}

const DATA_SRC_ATTRIBUTE = /(^|\s)data-src\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const SRC_ATTRIBUTE = /(^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

function findAttribute(pattern, tag) {
  const match = pattern.exec(tag);
  if (!match) return null;
  const doubleQuoted = match[2] !== undefined;
  return {
    value: doubleQuoted ? match[2] : match[3],
    quote: doubleQuoted ? '"' : "'",
    match,
  };
}

/**
 * Replace remote image URLs with cache URLs and start downloading them in the
 * background. Lazy grids keep the real URL in data-src, so that one wins over a
 * placeholder src. Safe to call on every check; cached files are reused.
 */
function rewriteAndCache(html, pageUrl) {
  if (!html) return html;

  let seen = 0;
  return String(html).replace(/<img\b[^>]*>/gi, (tag) => {
    if (seen >= MAX_PER_SNAPSHOT) return tag;

    // An attribute boundary before src= keeps data-src and data-srcset from
    // being mistaken for the real src. Both quote styles are accepted.
    const lazy = findAttribute(DATA_SRC_ATTRIBUTE, tag);
    const plain = findAttribute(SRC_ATTRIBUTE, tag);
    const remote = [lazy && lazy.value, plain && plain.value].find((value) => value && /^https?:/i.test(value));
    if (!remote) return tag;

    seen++;
    const name = fileNameFor(remote);
    rememberUrl(name, remote, pageUrl);
    downloadImage(remote, pageUrl).catch(() => {});

    const cachedUrl = SCHEME + '://img/' + name;
    if (plain) {
      // Replace just the src attribute, keeping the original quote style and
      // leaving data-src (the real lazy URL) untouched.
      const at = plain.match.index;
      const after = at + plain.match[0].length;
      return (
        tag.slice(0, at) +
        plain.match[1] +
        'src=' +
        plain.quote +
        cachedUrl +
        plain.quote +
        tag.slice(after)
      );
    }
    return tag.replace(/^<img\b/i, '<img src="' + cachedUrl + '"');
  });
}

async function clearImageCache() {
  try {
    await fs.promises.rm(cacheDir(), { recursive: true, force: true });
  } catch (_) {
    /* nothing cached, or a file is briefly locked */
  }
  fileCount = 0;
}

module.exports = { registerImageProtocol, rewriteAndCache, cacheDir, pruneCache, clearImageCache, fileNameFor, SCHEME };
