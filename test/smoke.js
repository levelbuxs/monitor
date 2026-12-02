// End-to-end check of the real page reader: Electron loads a local HTTP page in
// a hidden Chromium window and the extractor pulls selector text out of it.

const { app } = require('electron');
const http = require('node:http');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { checkUrl, normalizeText, hashText, parsePartLine } = require(path.join(__dirname, '..', 'src', 'monitor.js'));
const Store = require(path.join(__dirname, '..', 'src', 'store.js'));

const pages = {
  price: 42,
  stock: 'In stock',
};

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html><head><title>Ticket page</title></head><body>
    <h1>Concert</h1>
    <p id="price">Price: $${pages.price}</p>
    <p id="stock">${pages.stock}</p>
    <div class="dupes">
      <div class="card"><h3>Variant one</h3><span class="price">$5</span><a href="/same">view</a></div>
      <div class="card"><h3>Variant two</h3><span class="price">$6</span><a href="/same">view</a></div>
    </div>
    <div class="grid">
      <div class="card sponsored"><h3>Ad card</h3><span class="price">$1</span></div>
      <div class="card"><h3>Widget A</h3><span class="price">$42</span><a href="/a">view</a></div>
      <div class="card"><h3>Widget B</h3><span class="price">$19</span><a href="/b">view</a></div>
    </div>
    <p>Unrelated footer text</p>
  </body></html>`);
});

const hardStop = setTimeout(() => {
  console.error('smoke.js: TIMED OUT');
  app.exit(1);
}, 120000);

async function run() {
  await app.whenReady();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';

  // 1. selector extraction returns only the selected block
  const first = await checkUrl(url, '#price');
  assert.strictEqual(first.ok, true, 'page should load: ' + (first.error || ''));
  assert.ok(first.text.includes('Price: $42'), 'selector text should be captured');
  assert.ok(!first.text.includes('Unrelated footer'), 'only the selector should be captured');
  assert.strictEqual(first.title, 'Ticket page');
  assert.ok(first.html && first.html.includes('id="price"'), 'page copy markup should be captured');
  assert.ok(!/Unrelated footer/.test(first.html), 'only the selected markup should be captured');
  assert.ok(!/<script/i.test(first.html), 'scripts must be stripped from the page copy');
  console.log('smoke.js: selector extraction ok -> ' + JSON.stringify(first.text.trim()));

  // 2. full page extraction (no selector) sees everything
  const full = await checkUrl(url, '');
  assert.ok(full.ok && full.text.includes('Unrelated footer text'), 'full page text should include the footer');

  // 3. a later check sees changed content
  pages.price = 45;
  pages.stock = 'Sold out';
  const second = await checkUrl(url, '#price');
  assert.ok(second.ok && second.text.includes('Price: $45'), 'a changed page should report new text');
  assert.notStrictEqual(hashText(normalizeText(first.text)), hashText(normalizeText(second.text)), 'hashes should differ');
  console.log('smoke.js: change detection ok -> ' + JSON.stringify(second.text.trim()));

  // 4. a selector that matches nothing is a readable error, not a crash
  const missing = await checkUrl(url, '#does-not-exist');
  assert.strictEqual(missing.ok, false);
  assert.ok(/matched nothing/i.test(missing.error), 'unmatched selector should explain itself');

  // 5. an unreachable host fails cleanly
  const dead = await checkUrl('http://127.0.0.1:1/', '');
  assert.strictEqual(dead.ok, false);
  assert.ok(dead.error && dead.error.length > 0);

  // 5b. several parts are captured together
  const parts = await checkUrl(url, {
    parts: [{ selector: '#price', label: '' }, { selector: '#stock', label: '' }],
    exclude: [],
  });
  assert.ok(parts.ok, 'multi-part check should load: ' + (parts.error || ''));
  assert.ok(parts.text.includes('Price: $45') && parts.text.includes('Sold out'), 'both parts should be captured: ' + JSON.stringify(parts.text));
  console.log('smoke.js: multiple selections ok');

  // 5b2. a labelled part gets its own heading and its own text section
  const labeled = await checkUrl(url, {
    parts: [{ selector: '#price', label: 'Price' }, { selector: '#stock', label: 'Stock' }],
    exclude: [],
  });
  assert.ok(labeled.ok, 'labelled parts should load: ' + (labeled.error || ''));
  assert.ok(labeled.text.includes('Price\nPrice: $45'), 'the price label should head its part: ' + JSON.stringify(labeled.text));
  assert.ok(labeled.text.includes('Stock\nSold out'), 'the stock label should head its part');
  assert.ok(labeled.html.includes('data-part="Price"') && labeled.html.includes('data-part="Stock"'), 'page copy should keep the part labels');
  assert.deepStrictEqual(labeled.parts.map((part) => part.label), ['Price', 'Stock'], 'the extractor should report each part separately');
  assert.ok(labeled.parts[1].text.includes('Sold out'), 'each part should carry its own text');
  console.log('smoke.js: labelled selections ok');

  // 5b3. form lines split labels only when a colon is followed by a space
  assert.deepStrictEqual(parsePartLine('Price: .price'), { label: 'Price', selector: '.price' });
  assert.deepStrictEqual(parsePartLine('li:nth-child(2)'), { label: '', selector: 'li:nth-child(2)' });
  assert.deepStrictEqual(parsePartLine('  .card  '), { label: '', selector: '.card' });

  // 5c. excluded elements never reach the text or markup
  const filtered = await checkUrl(url, {
    parts: [{ selector: '.grid', label: '' }],
    exclude: ['.sponsored'],
  });
  assert.ok(filtered.ok, 'exclusion check should load: ' + (filtered.error || ''));
  assert.ok(filtered.text.includes('Widget A'), 'kept cards should be captured: ' + JSON.stringify(filtered.text));
  assert.ok(!filtered.text.includes('Ad card'), 'excluded cards must not be captured');
  assert.ok(!filtered.html.includes('Ad card'), 'excluded cards must not be in the page copy');
  const filteredLines = filtered.text.split('\n').map((line) => line.trim()).filter(Boolean);
  assert.ok(filteredLines.includes('Widget A'), 'excluded text should keep block boundaries: ' + JSON.stringify(filteredLines));
  assert.ok(filteredLines.includes('Widget B'), 'both kept cards should stay on their own lines');
  assert.ok(!filtered.text.includes('Widget A$42'), 'card text should not run together on one line');
  console.log('smoke.js: exclusions ok');

  // 5d. items mode parses each card into title, price and link
  const items = await checkUrl(url, {
    parts: [{ selector: '.grid .card', label: '' }],
    exclude: ['.sponsored'],
    mode: 'items',
  });
  assert.ok(items.ok, 'items check should load: ' + (items.error || ''));
  assert.strictEqual(items.items.length, 2, 'only real cards should be items: ' + JSON.stringify(items.items.map((i) => i.title)));
  assert.strictEqual(items.items[0].title, 'Widget A');
  assert.strictEqual(items.items[0].price, '$42', 'the card price should be parsed from the card markup');
  assert.strictEqual(items.items[0].link, '/a');
  assert.ok(items.text.includes('Widget B'), 'item text should include every item');
  console.log('smoke.js: item list ok -> ' + JSON.stringify(items.items.map((i) => i.title + ' ' + i.price)));

  // 5e. items that share a link still get unique keys (colour variants)
  const variants = await checkUrl(url, {
    parts: [{ selector: '.dupes .card', label: '' }],
    exclude: [],
    mode: 'items',
  });
  assert.ok(variants.ok, 'variant check should load: ' + (variants.error || ''));
  assert.strictEqual(variants.items.length, 2);
  assert.notStrictEqual(variants.items[0].key, variants.items[1].key, 'shared links must not collapse items');
  assert.strictEqual(variants.items[0].key, '/same');
  assert.strictEqual(variants.items[1].key, '/same#2');
  console.log('smoke.js: item keys unique ok');

  // 6. normalization ignores layout churn but not real text
  const a = normalizeText('  Price: $42 \n\n  In stock  ');
  const b = normalizeText('Price:   $42\nIn stock');
  assert.strictEqual(a, b, 'whitespace differences normalize away');
  assert.strictEqual(hashText(a), hashText(b));
  const digits = normalizeText('Price: $42', { ignoreNumbers: true });
  assert.strictEqual(digits, 'Price: $#', 'ignoreNumbers masks digits');
  const c = normalizeText('Price: $45');
  assert.notStrictEqual(hashText(a), hashText(c));

  // 7. the store and its history survive a reload
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-smoke-'));
  const file = path.join(dir, 'monitors.json');
  const store = new Store(file);
  const monitor = store.add({ name: 'Concert', url, selector: '#price', intervalSec: 10 });
  monitor.current = { hash: hashText(normalizeText(first.text)), text: normalizeText(first.text), at: Date.now() };
  monitor.versions.unshift({ at: Date.now() - 1000, text: 'Price: $40' });
  monitor.changes = 1;
  store.save();
  const reopened = new Store(file).get(monitor.id);
  assert.strictEqual(reopened.selector, '#price');
  assert.strictEqual(reopened.versions.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });

  console.log('smoke.js: ALL CHECKS PASSED');
  clearTimeout(hardStop);
  server.close();
  app.exit(0);
}

run().catch((err) => {
  console.error('smoke.js: FAILED -> ' + (err && err.stack ? err.stack : err));
  clearTimeout(hardStop);
  try {
    server.close();
  } catch (_) {
    /* ignore */
  }
  app.exit(1);
});
