const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const Webhook = require(path.join(__dirname, '..', 'src', 'webhook.js'));

let server = null;
let port = null;
const requests = [];

function startServer() {
  return new Promise((resolve) => {
    requests.length = 0;
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        requests.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve();
    });
  });
}

function stopServer() {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

function base() {
  return 'http://127.0.0.1:' + port;
}

const payload = {
  monitorId: 'm1',
  monitorName: 'Tickets',
  url: 'https://example.com/tickets',
  added: 'Price: $42',
  at: 1700000000000,
  checkCount: 3,
};

(async () => {
  await startServer();
  try {
    // 1. disabled: returns zeros and makes no requests
    Webhook.init({ webhooks: { enabled: false, endpoints: [] } });
    assert.strictEqual(Webhook.isEnabled(), false);
    const disabled = await Webhook.send('change', payload);
    assert.deepStrictEqual(disabled, { sent: 0, failed: 0 });
    assert.strictEqual(requests.length, 0, 'a disabled module must not make any request');

    // 2. enabled: POSTs to the endpoint that listens for the event, body captured
    Webhook.init({
      webhooks: {
        enabled: true,
        endpoints: [{ id: 'e1', url: base() + '/hook', events: ['change'] }],
      },
    });
    assert.strictEqual(Webhook.isEnabled(), true);
    const sent = await Webhook.send('change', payload);
    assert.deepStrictEqual(sent, { sent: 1, failed: 0 });
    assert.strictEqual(requests.length, 1, 'exactly one request should be sent');
    assert.strictEqual(requests[0].method, 'POST');
    assert.strictEqual(requests[0].headers['content-type'], 'application/json');
    const body = JSON.parse(requests[0].body);
    assert.strictEqual(body.event, 'change');
    assert.strictEqual(body.monitorId, 'm1');
    assert.strictEqual(body.monitorName, 'Tickets');
    assert.strictEqual(body.url, 'https://example.com/tickets');
    assert.strictEqual(body.added, 'Price: $42');
    assert.strictEqual(body.at, 1700000000000);
    assert.strictEqual(body.checkCount, 3);

    // 3. endpoint with the wrong event is skipped
    requests.length = 0;
    const skipped = await Webhook.send('error', payload);
    assert.deepStrictEqual(skipped, { sent: 0, failed: 0 });
    assert.strictEqual(requests.length, 0, 'an endpoint that does not listen for the event must be skipped');

    // 4. invalid URLs in settings are ignored
    Webhook.init({
      webhooks: {
        enabled: true,
        endpoints: [
          { id: 'bad', url: 'ftp://example.com/hook', events: ['change'] },
          { id: 'garbage', url: 'not-a-url', events: ['change'] },
          { id: 'good', url: base() + '/hook', events: ['change'] },
        ],
      },
    });
    requests.length = 0;
    const mixed = await Webhook.send('change', payload);
    assert.deepStrictEqual(mixed, { sent: 1, failed: 0 });
    assert.strictEqual(requests.length, 1, 'invalid endpoints must be ignored');

    // 5. test(url) returns ok when the local server responds 200
    const ok = await Webhook.test(base() + '/hook');
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.error, undefined);

    // 6. test(url) reports a connection failure instead of throwing
    const dead = await Webhook.test('http://127.0.0.1:' + (port + 1) + '/hook');
    assert.strictEqual(dead.ok, false);
    assert.ok(dead.error, 'a failed test must include an error message');

    // 7. a secret signs the body with HMAC-SHA256 as X-Driftwatch-Signature
    requests.length = 0;
    Webhook.setSettings({ webhooks: { enabled: true, endpoints: [{ id: 'e2', url: base() + '/secret', events: ['change'], secret: 's3cr3t' }] } });
    await Webhook.send('change', payload);
    assert.strictEqual(requests.length, 1);
    const signedBody = JSON.parse(requests[0].body);
    const expected = crypto.createHmac('sha256', 's3cr3t').update(JSON.stringify(signedBody), 'utf8').digest('hex');
    assert.strictEqual(requests[0].headers['x-driftwatch-signature'], expected);

    // 8. settings round trip through getSettings / setSettings
    const current = Webhook.getSettings();
    assert.strictEqual(current.webhooks.enabled, true);
    assert.strictEqual(current.webhooks.endpoints.length, 1);

    // back to a clean disabled state
    Webhook.init({ webhooks: { enabled: false, endpoints: [] } });
    assert.strictEqual(Webhook.isEnabled(), false);
  } finally {
    await stopServer();
  }
  console.log('webhook.test.js: all webhook checks passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
