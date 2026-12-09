// Page reading: loads a URL in a hidden Chromium window, extracts the selected
// parts (or a list of items), and normalizes the text for comparison.
//
// One hidden window is kept alive and reused for every check, with checks run
// one at a time, because tearing a window down mid-load makes Chromium report
// ERR_FAILED. Reads retry until the selection has content, so pages that fill
// in after load are not captured empty.

const { BrowserWindow } = require('electron');
const crypto = require('node:crypto');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const LOAD_TIMEOUT_MS = 30000;
const SETTLE_MS = 5000;
const READY_POLL_MS = 250;
const READY_TIMEOUT_MS = 12000;
const EXTRACT_TIMEOUT_MS = 15000;
const SNAPSHOT_TIMEOUT_MS = 25000;
const SCROLL_TIMEOUT_MS = 25000;
// A separate JS world sees the same DOM with clean prototypes, so a page that
// monkeypatches querySelector (anti-debug code often does) cannot break us.
const ISOLATED_WORLD_ID = 1001;
const MAX_SNAPSHOT_CSS = 2500000;

let reader = null;
let queue = Promise.resolve();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Profile switches cancel checks belonging to the profile being left. A
// cancelled check is not a page error and must not overwrite saved monitor
// state; callers use `cancelled` to distinguish it from ordinary failures.
function cancelledResult() {
  return { ok: false, cancelled: true, error: 'Check cancelled.' };
}

function isCancelled(cancelToken) {
  return !!(cancelToken && cancelToken.cancelled);
}

/**
 * Accepts either a plain selector string (older monitors) or a spec:
 * { parts: [{ selector, label }], exclude: [selectors], mode: 'page'|'items',
 *   itemTitleSelector, itemPriceSelector }
 */
function clampSettle(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return SETTLE_MS;
  return Math.max(0, Math.min(60000, n));
}

function normalizeSpec(spec) {
  if (spec == null || typeof spec === 'string') {
    return {
      parts: [{ selector: String(spec || ''), label: '' }],
      exclude: [],
      mode: 'page',
      itemTitleSelector: '',
      itemPriceSelector: '',
      settleMs: SETTLE_MS,
      scroll: false,
      snapshot: false,
      knownHash: '',
      knownHashOptions: { ignoreNumbers: false, ignoreWords: [] },
    };
  }

  const rawParts = Array.isArray(spec.parts) && spec.parts.length ? spec.parts : [{ selector: '' }];
  const hashOptions = spec.knownHashOptions && typeof spec.knownHashOptions === 'object' ? spec.knownHashOptions : {};
  return {
    parts: rawParts.map((part) => ({
      selector: String((part && part.selector) || ''),
      label: String((part && part.label) || ''),
    })),
    exclude: (Array.isArray(spec.exclude) ? spec.exclude : [])
      .map((entry) => String(entry || '').trim())
      .filter(Boolean),
    mode: spec.mode === 'items' ? 'items' : 'page',
    itemTitleSelector: String(spec.itemTitleSelector || ''),
    itemPriceSelector: String(spec.itemPriceSelector || ''),
    settleMs: clampSettle(spec.settleMs),
    scroll: !!spec.scroll,
    snapshot: !!spec.snapshot,
    knownHash: String(spec.knownHash || ''),
    knownHashOptions: {
      ignoreNumbers: !!hashOptions.ignoreNumbers,
      ignoreWords: (Array.isArray(hashOptions.ignoreWords) ? hashOptions.ignoreWords : [])
        .map((entry) => String(entry == null ? '' : entry).trim())
        .filter(Boolean),
    },
  };
}

function extractorSource(spec) {
  const normalized = normalizeSpec(spec);
  // The previous check's text hash is bookkeeping for this side of the app and
  // must never be serialized into the page's extraction script.
  const pageSpec = {
    parts: normalized.parts,
    exclude: normalized.exclude,
    mode: normalized.mode,
    itemTitleSelector: normalized.itemTitleSelector,
    itemPriceSelector: normalized.itemPriceSelector,
    settleMs: normalized.settleMs,
    scroll: normalized.scroll,
    snapshot: normalized.snapshot,
  };
  return `(() => {
    const spec = ${JSON.stringify(pageSpec)};
    const parts = spec.parts && spec.parts.length ? spec.parts : [{ selector: '', label: '' }];
    const exclude = spec.exclude || [];

    function pick(selector) {
      let nodes;
      try {
        nodes = selector
          ? Array.from(document.querySelectorAll(selector))
          : [document.body || document.documentElement];
      } catch (err) {
        return { error: 'That CSS selector is not valid: ' + err.message };
      }
      if (!nodes.length) {
        return { error: 'The selector "' + selector + '" matched nothing on this page.' };
      }
      return { nodes: nodes };
    }

    function clean(holder) {
      holder.querySelectorAll('script,style,iframe,object,embed,link,noscript,template').forEach(function (el) {
        el.remove();
      });
      holder.querySelectorAll('[hidden],[aria-hidden="true"]').forEach(function (el) {
        el.remove();
      });
      holder.querySelectorAll('*').forEach(function (el) {
        Array.prototype.forEach.call(Array.from(el.attributes), function (attr) {
          if (/^on/i.test(attr.name) || attr.name === 'srcset') el.removeAttribute(attr.name);
        });
      });
    }

    const BLOCK_TAGS = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;

    // textContent of a clone loses every line break, which turns a product grid
    // into one long run-on line. Rebuild the text with block boundaries and
    // without hidden nodes, so exclusions stay readable.
    function cloneText(root) {
      const NL = String.fromCharCode(10);
      const chunks = [];

      function walk(node) {
        if (node.nodeType === 3) {
          chunks.push(node.nodeValue);
          return;
        }
        if (node.nodeType !== 1) return;
        if (node.style && (node.style.display === 'none' || node.style.visibility === 'hidden')) return;

        const block = BLOCK_TAGS.test(node.tagName);
        if (block) chunks.push(NL);
        Array.prototype.forEach.call(node.childNodes, walk);
        if (block) chunks.push(NL);
      }

      Array.prototype.forEach.call(root.childNodes, walk);
      return chunks
        .join('')
        .replace(/[ 	]+/g, ' ')
        .split(NL)
        .map(function (line) {
          return line.replace(/^ +| +$/g, '');
        })
        .filter(Boolean)
        .join(NL);
    }
    function cloneClean(nodes) {
      const holder = document.createElement('div');
      nodes.forEach(function (node) {
        holder.appendChild(node.cloneNode(true));
      });
      for (let i = 0; i < exclude.length; i++) {
        try {
          holder.querySelectorAll(exclude[i]).forEach(function (el) {
            el.remove();
          });
        } catch (err) {
          /* an invalid exclusion is ignored */
        }
      }
      // A matched node that is itself excluded is a direct child of the holder,
      // so querySelectorAll above would miss it.
      Array.prototype.forEach.call(Array.from(holder.children), function (child) {
        for (let i = 0; i < exclude.length; i++) {
          try {
            if (child.matches(exclude[i])) {
              child.remove();
              break;
            }
          } catch (err) {
            /* invalid selector */
          }
        }
      });
      clean(holder);
      return holder;
    }

    if (spec.mode === 'items') {
      const part = parts[0] || { selector: '' };
      const found = pick(part.selector);
      if (found.error) return { ok: false, error: found.error };

      const items = [];
      const holders = [];
      const keyCounts = new Map();

      found.nodes.forEach(function (node, index) {
        for (let i = 0; i < exclude.length; i++) {
          try {
            if (node.matches(exclude[i])) return; // excluded items are skipped entirely
          } catch (err) {
            /* invalid selector */
          }
        }

        const holder = cloneClean([node]);
        holders.push(holder);
        const text = (holder.textContent || '').replace(/\\s+/g, ' ').trim();

        function field(selector) {
          if (!selector) return '';
          try {
            const el = holder.querySelector(selector);
            return el ? (el.textContent || '').trim() : '';
          } catch (err) {
            return '';
          }
        }

        let title = field(spec.itemTitleSelector);
        if (!title) {
          const heading = holder.querySelector('h1,h2,h3,h4,h5,a');
          title = heading ? (heading.textContent || '').replace(/\\s+/g, ' ').trim() : '';
        }
        if (!title) title = text.slice(0, 90);

        let price = field(spec.itemPriceSelector);
        if (!price) {
          const candidate = Array.prototype.find.call(holder.querySelectorAll('*'), function (el) {
            if (el.children.length > 0) return false;
            const value = (el.textContent || '').trim();
            return value.length > 0 && value.length <= 24 && /(?:[$\\u00a3\\u20ac]\\s?\\d|\\d[.,]\\d{2}\\b)/.test(value);
          });
          price = candidate ? (candidate.textContent || '').trim() : '';
        }

        const linkEl = holder.querySelector('a[href]');
        const imgEl = holder.querySelector('img[src]');
        const link = linkEl ? linkEl.getAttribute('href') || '' : '';
        const image = imgEl ? imgEl.getAttribute('src') || '' : '';

        // Identity must not include the price: a price change is the same item.
        // Items sharing a link (colour variants) still need distinct keys.
        let key = link && link.length > 1 ? link : title || String(index);
        const seen = keyCounts.get(key) || 0;
        keyCounts.set(key, seen + 1);
        if (seen > 0) key = key + '#' + (seen + 1);

        items.push({
          key: key,
          title: title,
          price: price,
          link: link,
          image: image,
          text: text.slice(0, 400),
        });
      });

      return {
        ok: true,
        text: items
          .map(function (item) {
            return (item.title + ' ' + item.price).trim();
          })
          .join('\\n'),
        html: holders
          .map(function (holder) {
            return holder.innerHTML;
          })
          .join('\\n'),
        items: items,
        title: document.title || '',
      };
    }

    const results = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const found = pick(part.selector);
      if (found.error) return { ok: false, error: found.error };

      const holder = cloneClean(found.nodes);
      const liveText = found.nodes
        .map(function (node) {
          return node.innerText || node.textContent || '';
        })
        .join('\\n')
        .trim();
      const text = exclude.length ? cloneText(holder) : liveText;

      results.push({ label: part.label || '', text: text, html: holder.innerHTML });
    }

    const text = results
      .map(function (result) {
        return results.length > 1 && result.label ? result.label + '\\n' + result.text : result.text;
      })
      .join('\\n');

    const html = results
      .map(function (result) {
        return (
          '<div class="dw-part"' +
          (result.label ? ' data-part="' + String(result.label).replace(/"/g, '&quot;') + '"' : '') +
          '>' +
          result.html +
          '</div>'
        );
      })
      .join('');

    return {
      ok: true,
      text: text,
      html: html,
      parts: results.map(function (result) {
        return { label: result.label, text: result.text };
      }),
      title: document.title || '',
    };
  })()`;
}

// Serializes the rendered page with its own CSS and no scripts. This is a
// visual archive, not a live page: obfuscated/anti-debug JavaScript never gets
// a chance to run inside Driftwatch.
function snapshotSource() {
  return `(() => {
    try {
      if (!document.documentElement) return { ok: false, error: 'The page has no document to copy.' };
      const clone = document.documentElement.cloneNode(true);

      // Capture canvas pixels and shadow roots before removing scripts/iframes.
      // Removing one element first would shift every later child index and pair
      // a live canvas with the wrong clone node.
      serializeTree(document.documentElement, clone);

      function removeAll(selector) {
        Array.prototype.forEach.call(clone.querySelectorAll(selector), function (node) {
          node.remove();
        });
      }

      // Keep the declarative templates built from live shadow roots; remove the
      // page's own templates (including any declarative shadow DOM from source,
      // whose live open roots are serialized above).
      // Keep a visible note where an embed was, rather than a silent hole.
      Array.prototype.forEach.call(clone.querySelectorAll('iframe,frame,object,embed,applet,portal'), function (node) {
        try {
          const label = String(node.tagName || '').toLowerCase();
          const box = document.createElement('div');
          box.setAttribute('data-dw-embed', label);
          box.setAttribute(
            'style',
            'display:block;min-height:120px;border:1px dashed #94a3b8;background:#f8fafc;color:#475569;font:12px sans-serif;padding:8px;box-sizing:border-box;'
          );
          box.textContent = 'Embedded ' + label + ' content was not copied';
          node.replaceWith(box);
        } catch (err) {
          /* fall through to removal below */
        }
      });
      removeAll('script,noscript,template:not([data-dw-shadow]),iframe,frame,object,embed,applet,portal');
      removeAll('link[rel="preload"],link[rel="modulepreload"],link[rel="prefetch"],link[rel="dns-prefetch"],link[rel="preconnect"]');
      removeAll('meta[http-equiv="refresh"],meta[http-equiv="Content-Security-Policy"]');

      const inlined = [];
      const css = [];
      let cssLength = 0;
      let cssSkipped = false;
      const sheets = Array.prototype.slice.call(document.styleSheets || []);
      try {
        // Constructable stylesheets used by component frameworks do not appear
        // in document.styleSheets, so collect them explicitly.
        Array.prototype.push.apply(sheets, Array.prototype.slice.call(document.adoptedStyleSheets || []));
      } catch (err) {
        /* adoptable stylesheets unsupported */
      }
      sheets.forEach(function (sheet) {
        try {
          const rules = sheet.cssRules;
          if (!rules || !rules.length) return;
          let text = '';
          for (let i = 0; i < rules.length; i++) text += rules[i].cssText + '\\n';
          if (!text.trim()) return;
          if (cssLength + text.length > ${MAX_SNAPSHOT_CSS}) {
            cssSkipped = true;
            return;
          }
          const base = sheet.href || document.baseURI || location.href;
          text = text.replace(/url\\(\\s*(['"]?)([^'")]+)\\1\\s*\\)/g, function (match, quote, ref) {
            if (/^(data:|blob:|https?:|#)/i.test(ref)) return match;
            try {
              return 'url(' + quote + new URL(ref, base).href + quote + ')';
            } catch (err) {
              return match;
            }
          });
          css.push(text);
          cssLength += text.length;
          if (sheet.href) inlined.push(sheet.href);
        } catch (err) {
          /* cross-origin stylesheet: keep its <link> and let the frame load it */
        }
      });

      if (css.length) {
        const style = document.createElement('style');
        style.setAttribute('data-dw-snapshot', 'css');
        style.textContent = css.join('\\n');
        const head = clone.querySelector('head');
        if (head) head.insertBefore(style, head.firstChild);
        else clone.insertBefore(style, clone.firstChild);
      }

      Array.prototype.forEach.call(clone.querySelectorAll('link[rel~="stylesheet"]'), function (link) {
        try {
          if (inlined.indexOf(link.href) >= 0) link.remove();
        } catch (err) {
          /* keep the external stylesheet */
        }
      });

      // A snapshot is a document, not a live app: an anchor with
      // target="_self" would replace the archive with the live page. Every
      // link/area opens in the browser, and media must not start by itself.
      Array.prototype.forEach.call(clone.querySelectorAll('a,area'), function (link) {
        if (link.getAttribute('href') != null) link.setAttribute('target', '_blank');
      });
      Array.prototype.forEach.call(clone.querySelectorAll('video,audio'), function (media) {
        media.removeAttribute('autoplay');
      });

      function serializeCanvas(original, copy) {
        try {
          const width = Number(original.width || original.clientWidth || 0);
          const height = Number(original.height || original.clientHeight || 0);
          if (!width || !height) return;
          const data = original.toDataURL('image/png');
          if (!data || data.length < 32 || data.length > 2000000) return;
          const image = document.createElement('img');
          image.setAttribute('src', data);
          image.setAttribute('alt', original.getAttribute('alt') || 'canvas');
          image.setAttribute('width', String(width));
          image.setAttribute('height', String(height));
          if (original.getAttribute('style')) image.setAttribute('style', original.getAttribute('style'));
          if (copy.parentNode) copy.parentNode.replaceChild(image, copy);
        } catch (err) {
          /* a tainted canvas cannot be read; leave it as a canvas */
        }
      }

      function serializeShadow(original, copy) {
        try {
          const root = original.shadowRoot;
          if (!root) return;
          const holder = document.createElement('div');
          holder.innerHTML = root.innerHTML;

          Array.prototype.forEach.call(holder.querySelectorAll('script,noscript,template,iframe,frame,object,embed'), function (node) {
            node.remove();
          });
          Array.prototype.forEach.call(holder.querySelectorAll('a,area'), function (link) {
            if (link.getAttribute('href') != null) link.setAttribute('target', '_blank');
          });
          Array.prototype.forEach.call(holder.querySelectorAll('video,audio'), function (media) {
            media.removeAttribute('autoplay');
          });

          const originalCanvases = root.querySelectorAll('canvas');
          const clonedCanvases = holder.querySelectorAll('canvas');
          const count = Math.min(originalCanvases.length, clonedCanvases.length);
          for (let i = 0; i < count; i++) serializeCanvas(originalCanvases[i], clonedCanvases[i]);

          let shadowCss = '';
          try {
            const sheets = Array.prototype.slice.call(root.styleSheets || []);
            try {
              Array.prototype.push.apply(sheets, Array.prototype.slice.call(root.adoptedStyleSheets || []));
            } catch (err) {
              /* adoptable stylesheets unsupported */
            }
            sheets.forEach(function (sheet) {
              try {
                const rules = sheet.cssRules;
                if (!rules || !rules.length) return;
                for (let i = 0; i < rules.length; i++) shadowCss += rules[i].cssText + String.fromCharCode(10);
              } catch (err) {
                /* cross-origin shadow stylesheet */
              }
            });
          } catch (err) {
            /* no styleSheets on this shadow root */
          }

          if (shadowCss) {
            const style = document.createElement('style');
            style.textContent = shadowCss;
            holder.insertBefore(style, holder.firstChild);
          }

          const template = document.createElement('template');
          template.setAttribute('shadowrootmode', 'open');
          template.setAttribute('data-dw-shadow', '1');
          while (holder.firstChild) template.content.appendChild(holder.firstChild);
          copy.insertBefore(template, copy.firstChild);
        } catch (err) {
          /* a shadow root that cannot be read is left out */
        }
      }

      // Walk the live and cloned trees together so shadow roots and canvases
      // (charts, product carousels) are archived as their rendered content.
      function serializeTree(original, copy) {
        if (!original || !copy) return;
        const count = Math.min(original.children.length, copy.children.length);
        for (let i = 0; i < count; i++) serializeTree(original.children[i], copy.children[i]);
        if (original.tagName === 'CANVAS' && copy.tagName === 'CANVAS') serializeCanvas(original, copy);
        if (original.shadowRoot) serializeShadow(original, copy);
      }

      const head = clone.querySelector('head');
      if (head) {
        Array.prototype.forEach.call(head.querySelectorAll('base'), function (node) {
          node.remove();
        });
        const base = document.createElement('base');
        base.setAttribute('href', document.baseURI || location.href);
        base.setAttribute('target', '_blank');
        head.insertBefore(base, head.firstChild);
      }

      // Strip every script and event handler. The DOM below is what the page
      // became after its own JS ran; replaying that JS inside the app is both
      // unnecessary and exactly what anti-debug pages try to make dangerous.
      Array.prototype.forEach.call(clone.querySelectorAll('*'), function (el) {
        Array.prototype.slice.call(el.attributes || []).forEach(function (attr) {
          if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
          if (attr.name === 'integrity' || attr.name === 'nonce' || attr.name === 'sandbox') el.removeAttribute(attr.name);
          if ((attr.name === 'href' || attr.name === 'src' || attr.name === 'action') && /^\\s*javascript:/i.test(attr.value)) {
            el.removeAttribute(attr.name);
          }
        });
      });

      return { ok: true, html: '<!doctype html>' + clone.outerHTML, title: document.title || '', cssSkipped: cssSkipped };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  })()`;
}

// Walk the whole page in steps so lazy images/sections load, then return to the
// top for a predictable capture. Runs in the isolated world, so page overrides
// of scroll APIs cannot block it.
function scrollSource() {
  return `(async () => {
    const wait = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
    const height = function () {
      return Math.max(
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0
      );
    };
    let steps = 0;
    let stable = 0;
    while (steps < 80) {
      const before = height();
      window.scrollBy(0, Math.max(500, Math.floor((window.innerHeight || 800) * 0.9)));
      await wait(220);
      steps++;
      if (height() === before) stable++;
      else stable = 0;
      if (stable >= 3) break;
    }
    window.scrollTo(0, 0);
    await wait(250);
    return { ok: true, steps: steps, height: height() };
  })()`;
}

function runInPage(wc, code) {
  if (typeof wc.executeJavaScriptInIsolatedWorld === 'function') {
    return wc.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [{ code: code }], true);
  }
  return wc.executeJavaScript(code, true);
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label || 'the page took too long to answer')), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

let hardenedSession = null;

// One hidden reader is reused for every check. Denying permissions, downloads,
// dialogs and popups keeps a hostile page from interrupting a capture.
function hardenSession(session) {
  if (!session || session === hardenedSession) return;
  hardenedSession = session;
  try {
    session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  } catch (_) {
    /* older Electron */
  }
  try {
    session.setPermissionCheckHandler(() => false);
  } catch (_) {
    /* older Electron */
  }
  try {
    session.on('will-download', (event) => event.preventDefault());
  } catch (_) {
    /* nothing downloading */
  }
}

function ensureReader() {
  if (reader && !reader.isDestroyed()) return reader;
  reader = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      images: true,
      backgroundThrottling: false,
      disableDialogs: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const wc = reader.webContents;
  try {
    hardenSession(wc.session);
  } catch (_) {
    /* session not ready */
  }
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  // A page may redirect itself to a local file or a privileged scheme; the
  // hidden reader only ever needs ordinary web URLs.
  wc.on('will-navigate', (event, url) => {
    if (!/^(https?|data|blob):/i.test(url)) event.preventDefault();
  });
  wc.on('will-prevent-unload', (event) => event.preventDefault());
  wc.on('will-attach-webview', (event) => event.preventDefault());
  wc.on('login', (event) => event.preventDefault());
  wc.on('render-process-gone', () => {
    const dead = reader;
    reader = null;
    try {
      if (dead && !dead.isDestroyed()) dead.destroy();
    } catch (_) {
      /* already gone */
    }
  });
  reader.on('closed', () => {
    reader = null;
  });
  return reader;
}

function resetReader() {
  if (reader && !reader.isDestroyed()) {
    try {
      reader.destroy();
    } catch (_) {
      /* already gone */
    }
  }
  reader = null;
}

function loadAndExtract(url, spec, existingWin = null, cancelToken = null) {
  // `existingWin` lets a caller supply its own hidden reader (for concurrent
  // checks that cannot share the single global reader). When it is provided,
  // this function never resets the shared reader; the caller owns the window
  // lifetime. When it is null, the reusable global reader is used (unchanged
  // default behavior). `cancelToken`, when supplied, lets profile switching
  // settle this read early and tear down its reader without recording an error.
  const options = normalizeSpec(spec);

  return new Promise((resolve) => {
    if (isCancelled(cancelToken)) {
      resolve(cancelledResult());
      return;
    }

    let win;
    try {
      win = existingWin || ensureReader();
    } catch (err) {
      resolve({ ok: false, error: 'Could not open a browser window: ' + err.message });
      return;
    }

    const wc = win.webContents;
    let settled = false;
    let timer = null;
    let loadWatchdog = null;
    let loadFinished = false;

    // Cancellation resolves the outer promise first; any load/navigation error
    // caused by stopping Chromium can no longer turn it into a check failure.
    function onCancel() {
      settle(cancelledResult());
      if (!existingWin) resetReader();
    }

    const onFailLoad = (_event, code, description, _validatedUrl, isMainFrame) => {
      if (!isMainFrame) return;
      settle({ ok: false, error: 'Could not load the page: ' + (description || 'network error') + ' (' + code + ').' });
    };

    const onGone = (_event, details) => {
      settle({
        ok: false,
        error: 'The page browser crashed while reading it (' + ((details && details.reason) || 'unknown') + '). Driftwatch will start a fresh one on the next check.',
      });
    };

    const onUnresponsive = () => {
      settle({
        ok: false,
        error: 'The page stopped responding, probably because of a runaway or anti-debug script. Driftwatch closed its reader and will retry with a fresh one.',
      });
      if (!existingWin) resetReader();
    };

    // Pages like search grids fill in after load, so keep re-reading until the
    // selection has text. settleMs is the user's "let the page load" control.
    const onFinished = async () => {
      loadFinished = true;
      if (settled) return;

      await delay(options.settleMs);
      if (settled) return;

      if (options.scroll) {
        try {
          await withTimeout(runInPage(wc, scrollSource()), SCROLL_TIMEOUT_MS, 'scrolling the page took too long');
          await delay(500);
        } catch (_) {
          /* scrolling is best effort; capture whatever is there */
        }
        if (settled) return;
      }

      const deadline = Date.now() + READY_TIMEOUT_MS;
      let lastError = 'Could not read the page.';
      let ready = null;

      while (!settled && Date.now() <= deadline) {
        try {
          const res = await withTimeout(runInPage(wc, extractorSource(options)), EXTRACT_TIMEOUT_MS, 'reading the page took too long');
          if (res && res.ok) {
            if (String(res.text || '').trim().length > 0) {
              ready = res;
              break;
            }
            lastError = 'The page loaded but the selected part stayed empty. Check the selector, or the page may load slower than 12 seconds.';
          } else if (res && res.error) {
            lastError = String(res.error);
          }
        } catch (err) {
          lastError = 'Could not read the page: ' + (err && err.message ? err.message : err);
          if (/took too long/i.test(String(err && err.message ? err.message : err))) {
            if (!existingWin) resetReader();
            settle({
              ok: false,
              error: 'The page stopped answering while it was being read, probably because of a runaway or anti-debug script. Driftwatch closed its reader and will use a fresh one on the next check.',
            });
            return;
          }
        }

        if (settled) return;
        if (Date.now() > deadline) break;
        await delay(READY_POLL_MS);
      }

      if (settled) return;
      if (!ready) {
        settle({ ok: false, error: lastError });
        return;
      }

      let snapshotHtml = '';
      let snapshotError = '';
      let snapshotCssSkipped = false;
      // Serializing a full page is the expensive part of a check. When the
      // watched text is unchanged, the previous copy is still accurate, so the
      // caller's known hash lets this check skip that work entirely.
      const textHash = hashText(normalizeText(String(ready.text || ''), options.knownHashOptions));
      const snapshotSkipped = !!(options.snapshot && options.knownHash && textHash === options.knownHash);
      if (options.snapshot && !snapshotSkipped) {
        try {
          const snap = await withTimeout(runInPage(wc, snapshotSource()), SNAPSHOT_TIMEOUT_MS, 'copying the page took too long');
          if (snap && snap.ok) {
            snapshotHtml = String(snap.html || '');
            snapshotCssSkipped = !!snap.cssSkipped;
          } else {
            snapshotError = String((snap && snap.error) || 'Could not copy the page styles.');
          }
        } catch (err) {
          snapshotError = 'Could not copy the page: ' + (err && err.message ? err.message : err);
          if (!existingWin && /took too long/i.test(String(err && err.message ? err.message : err))) resetReader();
        }
      }

      settle({
        ok: true,
        text: String(ready.text || ''),
        html: String(ready.html || ''),
        items: Array.isArray(ready.items) ? ready.items : null,
        parts: Array.isArray(ready.parts) ? ready.parts : null,
        title: String(ready.title || ''),
        snapshotHtml,
        snapshotError,
        snapshotCssSkipped,
        snapshotSkipped,
        timing: {
          waitedMs: options.settleMs,
          scrolled: options.scroll,
          snapshotBytes: snapshotHtml.length,
          snapshotSkipped,
        },
      });
    };

    function settle(result) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (loadWatchdog) clearTimeout(loadWatchdog);
      wc.removeListener('did-fail-load', onFailLoad);
      wc.removeListener('did-finish-load', onFinished);
      wc.removeListener('render-process-gone', onGone);
      wc.removeListener('unresponsive', onUnresponsive);
      if (cancelToken && cancelToken.onCancel === onCancel) cancelToken.onCancel = null;
      resolve(isCancelled(cancelToken) ? cancelledResult() : result);
    }

    const totalTimeout = Math.min(
      180000,
      LOAD_TIMEOUT_MS + options.settleMs + (options.scroll ? SCROLL_TIMEOUT_MS : 0) + 25000
    );
    // If the page never reaches did-finish-load (a parser-blocking or
    // anti-debug script), fail with a fresh reader instead of waiting for the
    // much longer total ceiling.
    loadWatchdog = setTimeout(() => {
      if (settled || loadFinished) return;
      if (!existingWin) resetReader();
      settle({
        ok: false,
        error:
          'The page never finished loading. A script may be blocking it, so Driftwatch closed its reader and will use a fresh one on the next check.',
      });
    }, LOAD_TIMEOUT_MS + 10000);

    timer = setTimeout(() => {
      if (!existingWin) resetReader();
      settle({
        ok: false,
        error:
          'The page took too long to load (' +
          Math.round(totalTimeout / 1000) +
          's), so Driftwatch closed its reader and will use a fresh one on the next check.',
      });
    }, totalTimeout);

    wc.on('did-fail-load', onFailLoad);
    wc.on('did-finish-load', onFinished);
    wc.on('render-process-gone', onGone);
    wc.on('unresponsive', onUnresponsive);
    if (cancelToken) {
      cancelToken.onCancel = onCancel;
      // Cancellation may have happened between the initial check and listener
      // registration; never start a new navigation for an already-cancelled run.
      if (isCancelled(cancelToken)) {
        onCancel();
        return;
      }
    }

    try {
      if (wc.isLoading()) wc.stop();
    } catch (_) {
      /* nothing to stop */
    }

    win.loadURL(url, { userAgent: USER_AGENT }).catch((err) => {
      settle({ ok: false, error: 'Could not load the page: ' + (err && err.message ? err.message : 'unknown error') });
    });
  });
}

async function attempt(url, spec, cancelToken = null) {
  const result = await loadAndExtract(url, spec, null, cancelToken);
  if (result.cancelled || isCancelled(cancelToken)) return cancelledResult();
  if (!result.ok && /ERR_(FAILED|ABORTED)/.test(result.error || '')) {
    // Chromium can abort a load in a reused window; a fresh window usually succeeds.
    resetReader();
    await delay(500);
    if (isCancelled(cancelToken)) return cancelledResult();
    return loadAndExtract(url, spec, null, cancelToken);
  }
  return result;
}

// A name is optional in the new-monitor form. Reading just the document title in
// a lightweight hidden window is much cheaper than a full capture, and it lets
// the form show the real page name before the first check has finished.
let titleWindow = null;
let titleQueue = Promise.resolve();
const titleCache = new Map();
const titleInFlight = new Map();
let titleRequestToken = 0;
const TITLE_CACHE_MS = 10 * 60 * 1000;
const TITLE_CACHE_MAX = 50;

function readTitleOnce(url) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = (title) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const win = titleWindow;
      titleWindow = null;
      if (win && !win.isDestroyed()) {
        try {
          win.destroy();
        } catch (_) {
          /* already gone */
        }
      }
      resolve(String(title || '').replace(/\s+/g, ' ').trim().slice(0, 160));
    };

    try {
      titleWindow = new BrowserWindow({
        show: false,
        width: 900,
        height: 600,
        webPreferences: {
          sandbox: false,
          images: false,
          backgroundThrottling: false,
          contextIsolation: true,
        },
      });
    } catch (_) {
      resolve('');
      return;
    }

    const wc = titleWindow.webContents;
    titleWindow.on('closed', () => finish(''));
    wc.on('page-title-updated', (_event, title) => {
      if (String(title || '').trim()) finish(title);
    });
    wc.on('did-finish-load', () => {
      const title = wc.getTitle();
      if (String(title || '').trim()) finish(title);
    });
    timer = setTimeout(() => finish(wc.isDestroyed() ? '' : wc.getTitle()), 6000);
    titleWindow.loadURL(url, { userAgent: USER_AGENT }).catch(() => finish(''));
  });
}

function abortTitleRead() {
  const win = titleWindow;
  if (!win || win.isDestroyed()) return;
  // Clearing the reference first lets the close handler resolve the abandoned
  // lookup without tearing down a newer title window.
  titleWindow = null;
  try {
    win.destroy();
  } catch (_) {
    /* already gone */
  }
}

function titleForUrl(url) {
  const key = String(url || '');
  const cached = titleCache.get(key);
  if (cached && Date.now() - cached.at < TITLE_CACHE_MS) return Promise.resolve(cached.title);
  if (cached) titleCache.delete(key);

  const pending = titleInFlight.get(key);
  if (pending) return pending;

  const token = ++titleRequestToken;
  // Typing a new address supersedes the previous lookup instead of waiting
  // behind a page that may take the full timeout to answer.
  abortTitleRead();

  const job = titleQueue
    .then(() => {
      if (token !== titleRequestToken) return '';
      return readTitleOnce(key);
    })
    .then((title) => {
      if (title) {
        titleCache.set(key, { title, at: Date.now() });
        while (titleCache.size > TITLE_CACHE_MAX) {
          titleCache.delete(titleCache.keys().next().value);
        }
      }
      titleInFlight.delete(key);
      return title;
    });

  titleInFlight.set(key, job);
  titleQueue = job.then(
    () => undefined,
    () => undefined
  );
  return job;
}

// Create a brand-new hidden reader window for a single concurrent check. This
// is what lets up to N checks run at the same time: each check owns its own
// window instead of sharing the single global reader or waiting in a queue.
function createTempReader() {
  const temp = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      images: true,
      backgroundThrottling: false,
      disableDialogs: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const wc = temp.webContents;
  try {
    hardenSession(wc.session);
  } catch (_) {
    /* session not ready */
  }
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, url) => {
    if (!/^(https?|data|blob):/i.test(url)) event.preventDefault();
  });
  wc.on('will-prevent-unload', (event) => event.preventDefault());
  wc.on('will-attach-webview', (event) => event.preventDefault());
  wc.on('login', (event) => event.preventDefault());
  return temp;
}

/**
 * Concurrent version of checkUrl: runs on a brand-new temporary hidden reader
 * window instead of the shared serialized queue + reader. Creates the window,
 * runs one check, then destroys it. Callers must bound concurrency (see
 * src/concurrent-checker.js); nothing inside this function throttles.
 */
async function checkUrlConcurrent(url, spec, cancelToken = null) {
  let temp = null;
  if (isCancelled(cancelToken)) return cancelledResult();
  try {
    temp = createTempReader();
  } catch (err) {
    return { ok: false, error: 'Could not open a browser window: ' + err.message };
  }

  try {
    return await loadAndExtract(url, spec, temp, cancelToken);
  } catch (err) {
    if (isCancelled(cancelToken) || (err && err.cancelled)) return cancelledResult();
    return { ok: false, error: String(err && err.message ? err.message : err) };
  } finally {
    try {
      if (temp && !temp.isDestroyed()) temp.destroy();
    } catch (_) {
      /* already gone */
    }
  }
}

/**
 * Load a page and return its readable text, cleaned markup and (in items mode)
 * the parsed item list.
 */
function checkUrl(url, spec, cancelToken = null) {
  const job = queue.then(() => {
    if (isCancelled(cancelToken)) return cancelledResult();
    return attempt(url, spec, cancelToken);
  });
  queue = job.then(
    () => undefined,
    () => undefined
  );
  return job;
}

// A form line is either a plain CSS selector or "Label: selector". The label
// needs a space after the colon, so real selectors like li:nth-child(2) are not
// mistaken for labels.
function parsePartLine(line) {
  const text = String(line == null ? '' : line).trim();
  const match = /^([^:]{1,30}):\s+(.+)$/.exec(text);
  if (match) return { label: match[1].trim(), selector: match[2].trim() };
  return { label: '', selector: text };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// An ignore entry is either a literal phrase (matched case-insensitively, with
// flexible whitespace) or a /pattern/ for ranges that change every check, such
// as timestamps.
function ignorePattern(entry) {
  const phrase = String(entry == null ? '' : entry).trim();
  if (!phrase) return null;
  if (phrase.length > 2 && phrase.startsWith('/') && phrase.endsWith('/')) {
    try {
      return new RegExp(phrase.slice(1, -1), 'gi');
    } catch (_) {
      return null;
    }
  }
  return new RegExp(escapeRegExp(phrase).replace(/\s+/g, '\\s+'), 'gi');
}

/**
 * Collapse incidental differences so only real text changes are noticed.
 * Ignored words/phrases are removed before the text is compared, so a page
 * that keeps rewriting "2 minutes ago" does not raise alerts.
 */
function normalizeText(text, options = {}) {
  let out = String(text == null ? '' : text)
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n');

  if (options.ignoreNumbers) {
    out = out.replace(/\d+(?:[.,]\d+)*/g, '#');
  }

  const ignoreWords = Array.isArray(options.ignoreWords) ? options.ignoreWords : [];
  for (const entry of ignoreWords) {
    const pattern = ignorePattern(entry);
    if (pattern) out = out.replace(pattern, ' ');
  }

  out = out
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  return out.trim();
}

function hashText(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

module.exports = {
  checkUrl,
  checkUrlConcurrent,
  normalizeText,
  hashText,
  extractorSource,
  normalizeSpec,
  parsePartLine,
  titleForUrl,
  cancelTitleRead: abortTitleRead,
  USER_AGENT,
};
