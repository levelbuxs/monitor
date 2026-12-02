// Exercises the page reader against a deliberately hostile local page:
// delayed content, a scroll-only section, an iframe, an event handler, a CSP
// meta tag, and a script that breaks Document.querySelector in the main world.
// The isolated-world extractor must still read it; the visual snapshot must
// keep the CSS/layout while stripping every script.

const { app } = require('electron');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert');

const { checkUrl, normalizeSpec } = require(path.join(__dirname, '..', 'src', 'monitor.js'));

// Destroying a frozen reader must not quit the test before its recovery check.
app.on('window-all-closed', () => {});

const hardStop = setTimeout(() => {
  console.error('capture-check.js: TIMED OUT');
  app.exit(1);
}, 150000);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pageHtml() {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'">
    <meta http-equiv="refresh" content="600">
    <title>Hostile capture page</title>
    <style>
      body { margin: 0; background: rgb(18, 52, 86); color: rgb(240, 248, 255); font-family: sans-serif; }
      .price { padding: 12px; border: 2px solid rgb(255, 200, 0); }
      .lazy { color: rgb(171, 205, 239); }
    </style>
    <link rel="stylesheet" href="/extra.css">
  </head>
  <body>
    <h1 id="headline">Hostile page</h1>
    <p id="price" class="price">Starting price</p>
    <a id="go" href="/landing">Landing page</a>
    <a id="self" href="/self-landing" target="_self">Self link</a>
    <video id="video" autoplay muted src="/inner"></video>
    <button id="trap" onclick="document.title='trap fired'">Do not run me</button>
    <iframe src="/inner" title="early nested"></iframe>
    <div id="shadow-host"></div>
    <div id="canvas-slot"></div>
    <iframe src="/inner" title="nested"></iframe>
    <div style="height: 2600px">Tall spacer for lazy loading</div>
    <div id="lazy-slot"></div>
    <script>
      // Anti-debug style sabotage of the main world. The isolated reader world
      // has its own prototypes and must be unaffected.
      try {
        Document.prototype.querySelector = function () { throw new Error('anti-debug'); };
        Document.prototype.querySelectorAll = function () { throw new Error('anti-debug'); };
      } catch (err) {}
      try { window.scrollBy = function () { throw new Error('blocked scroll'); }; } catch (err) {}
      try {
        if (document.adoptedStyleSheets && window.CSSStyleSheet) {
          var adopted = new CSSStyleSheet();
          adopted.replaceSync('#adopted { color: rgb(3, 4, 5); }');
          document.adoptedStyleSheets = [adopted];
        }
      } catch (err) {}
      setTimeout(function () {
        var p = document.getElementById('price');
        if (p) p.textContent = 'Price: $77 after delay';
      }, 900);
      try {
        var shadowHost = document.getElementById('shadow-host');
        if (shadowHost && shadowHost.attachShadow) {
          var root = shadowHost.attachShadow({ mode: 'open' });
          root.innerHTML = '<style>p { color: rgb(9, 9, 9); }</style><p id="shadow-secret">Shadow secret</p><a href="/shadow-landing" target="_self">shadow link</a>';
        }
        var slot = document.getElementById('canvas-slot');
        if (slot) {
          var canvas = document.createElement('canvas');
          canvas.width = 220;
          canvas.height = 60;
          var ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#123456';
            ctx.fillRect(0, 0, 220, 60);
            ctx.fillStyle = '#fff';
            ctx.font = '18px sans-serif';
            ctx.fillText('Canvas secret', 10, 36);
          }
          slot.appendChild(canvas);
        }
      } catch (err) {
        /* the snapshot must still cope when this fails */
      }
      window.addEventListener('scroll', function () {
        var slot = document.getElementById('lazy-slot');
        if (slot && window.scrollY > 100) {
          slot.innerHTML = '<p id="lazy" class="lazy">Lazy loaded section</p>';
        }
      });
      // A runaway timer a bad page might use; it must not stop the capture.
      setInterval(function () { document.title = 'Hostile capture page ' + Date.now(); }, 50);
    </script>
  </body>
</html>`;
}

async function run() {
  await app.whenReady();

  const spec = normalizeSpec({
    parts: [{ selector: '#price', label: '' }],
    exclude: [],
    mode: 'page',
    settleMs: 1500,
    scroll: true,
    snapshot: true,
  });
  assert.strictEqual(spec.settleMs, 1500, 'settle time should survive normalization');
  assert.strictEqual(spec.scroll, true, 'scroll should survive normalization');
  assert.strictEqual(spec.snapshot, true, 'snapshot should survive normalization');
  assert.strictEqual(normalizeSpec({}).settleMs, 5000, 'the default wait should be used when unset');
  assert.strictEqual(normalizeSpec({ settleMs: 999999 }).settleMs, 60000, 'settle time should be clamped');

  const server = http.createServer((req, res) => {
    if (req.url === '/extra.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end('.marker-from-link { color: rgb(1, 2, 3); }');
      return;
    }
    if (req.url === '/inner') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><body><script>parent.document.title="iframe ran"</script>inner</body>');
      return;
    }
    if (req.url === '/hang') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><body><p id="price">Hanging page</p>' +
          '<script>setTimeout(function () { while (true) {} }, 150);</script></body>'
      );
      return;
    }
    if (req.url === '/block') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><body><p id="price">Blocked page</p><script>while (true) {}</script></body>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(pageHtml());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';

  const started = Date.now();
  const result = await checkUrl(url, spec);
  const elapsed = Date.now() - started;

  assert.strictEqual(result.ok, true, 'hostile page should still be readable: ' + (result.error || ''));
  assert.ok(/Price: \$77 after delay/.test(result.text), 'delayed content should be captured: ' + JSON.stringify(result.text));
  assert.ok(result.timing && result.timing.waitedMs >= 1500, 'the configured wait should happen before capturing: ' + JSON.stringify(result.timing));
  assert.ok(result.snapshotHtml && result.snapshotHtml.length > 300, 'a visual snapshot should be produced');
  assert.strictEqual(result.snapshotError, '', 'snapshot should not report an error: ' + result.snapshotError);

  const snap = result.snapshotHtml;
  assert.ok(/Price: \$77 after delay/.test(snap), 'the snapshot should contain the rendered content');
  assert.ok(snap.includes('background: rgb(18, 52, 86)'), 'inline page CSS should be preserved: ' + snap.slice(0, 400));
  assert.ok(snap.includes('data-dw-snapshot="css"'), 'page stylesheets should be inlined for the archive');
  assert.ok(snap.includes('marker-from-link'), 'same-origin stylesheet rules should be inlined');
  assert.ok(snap.includes('<base') && snap.includes('target="_blank"'), 'snapshot needs a base URL and new-window links');
  assert.ok(/id="lazy"[^>]*>Lazy loaded section/.test(snap) || snap.includes('Lazy loaded section'), 'scrolling should load lazy sections');
  assert.ok(!/<script/i.test(snap), 'the visual snapshot must not contain scripts');
  assert.ok(!/onclick=/i.test(snap), 'inline event handlers must be stripped');
  assert.ok(!/<iframe/i.test(snap), 'nested frames must be stripped');
  assert.ok(snap.includes('data-dw-embed="iframe"'), 'removed embeds should leave a visible placeholder');
  assert.ok(!/http-equiv="refresh"/i.test(snap), 'meta refresh must be removed');
  assert.ok(!/http-equiv="Content-Security-Policy"/i.test(snap), 'page CSP must not constrain the archive');
  assert.ok(!/anti-debug/.test(snap), 'the anti-debug script source must not be archived');
  assert.ok(snap.includes('Shadow secret'), 'shadow DOM content should be archived');
  assert.ok(snap.includes('shadowrootmode'), 'shadow roots should be serialized as declarative templates');
  assert.ok(snap.includes('data:image/png;base64'), 'canvas content should be archived as an image');
  assert.ok(!/target="_self"/.test(snap), 'every link should open in the browser, not in the archive');
  assert.ok(!/autoplay/.test(snap), 'archived media must not autoplay');
  assert.ok(/rgb\(9, 9, 9\)/.test(snap), 'shadow CSS should be preserved');
  assert.ok(/rgb\(3, 4, 5\)/.test(snap), 'constructable/adopted stylesheets should be archived');

  // A page can finish loading and then freeze its renderer with an endless
  // loop. The capture must time out, throw that reader away, and remain usable.
  const blockedAt = Date.now();
  const blocked = await checkUrl(url + 'hang', {
    parts: [{ selector: '#price', label: '' }],
    exclude: [],
    mode: 'page',
    // The page freezes 150 ms after load; waiting 500 ms guarantees the freeze
    // happens before the reader asks it for anything.
    settleMs: 500,
    scroll: false,
    snapshot: false,
  });
  const blockedMs = Date.now() - blockedAt;
  assert.strictEqual(blocked.ok, false, 'a frozen page must not hang the check forever');
  assert.ok(
    /stopped|runaway|too long|responding/i.test(blocked.error || ''),
    'a frozen page should report why it was abandoned: ' + blocked.error
  );
  assert.ok(blockedMs < 30000, 'a frozen page should time out promptly, took ' + blockedMs + 'ms');

  const recovered = await checkUrl(url, {
    ...spec,
    settleMs: 1200,
    scroll: false,
    snapshot: false,
  });
  assert.strictEqual(recovered.ok, true, 'the reader should recover after a frozen page: ' + (recovered.error || ''));
  assert.ok(/Price: \$77/.test(recovered.text), 'the fresh reader should capture normally: ' + JSON.stringify(recovered.text));

  // A parser-blocking page never reaches did-finish-load. The load watchdog
  // must fail in bounded time and replace the dead reader, not wait 180s.
  const blockedLoadAt = Date.now();
  const blockedLoad = await checkUrl(url + 'block', {
    parts: [{ selector: '#price', label: '' }],
    exclude: [],
    mode: 'page',
    settleMs: 0,
    scroll: false,
    snapshot: false,
  });
  const blockedLoadMs = Date.now() - blockedLoadAt;
  assert.strictEqual(blockedLoad.ok, false, 'a parser-blocking page must not hang the check');
  assert.ok(
    /never finished|stopped|runaway|responding|too long/i.test(blockedLoad.error || ''),
    'a parser-blocking page should report why it was abandoned: ' + blockedLoad.error
  );
  assert.ok(blockedLoadMs < 60000, 'the load watchdog should fire in under a minute, took ' + blockedLoadMs + 'ms');

  const recoveredAgain = await checkUrl(url, {
    ...spec,
    settleMs: 1200,
    scroll: false,
    snapshot: false,
  });
  assert.strictEqual(
    recoveredAgain.ok,
    true,
    'the reader should recover after a parser-blocking page: ' + (recoveredAgain.error || '')
  );
  assert.ok(/Price: \$77/.test(recoveredAgain.text), 'the reader should capture after the watchdog reset');

  server.close();
  console.log(
    'capture-check.js: ALL CAPTURE CHECKS PASSED (waited ' +
      elapsed +
      'ms, recovered after ' +
      blockedMs +
      'ms and ' +
      blockedLoadMs +
      'ms blocked-page timeouts)'
  );
  clearTimeout(hardStop);
  app.exit(0);
}

run().catch((err) => {
  console.error('capture-check.js: FAILED -> ' + (err && err.stack ? err.stack : err));
  clearTimeout(hardStop);
  app.exit(1);
});
