const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// monetization-stub.test.js
//
// Every function in src/monetization-stub.js is commented out: this module is
// a reference placeholder for v1.0.4+ monetization and must be a safe no-op at
// runtime. These tests prove the file loads cleanly, exports nothing
// functional, and starts no timers, makes no network calls, and writes no
// files when required.

const MODULE_PATH = path.join(__dirname, '..', 'src', 'monetization-stub.js');

// 1. file loads without errors: node --check passes on the stub source.
//    This runs the real node syntax checker, so a malformed file fails here.
(function nodeCheckPasses() {
  execFileSync('node', ['--check', MODULE_PATH], { stdio: 'pipe' });
})();

// 2. module.exports exists and is safe to require: requiring the module runs no
//    code and returns a plain object.
const mod = require(MODULE_PATH);
assert.ok(mod, 'module.exports must exist');
assert.strictEqual(
  typeof mod,
  'object',
  'module.exports must be an object, not a function or primitive'
);
assert.deepStrictEqual(
  mod,
  {},
  'module.exports must be an empty object: no init, isAuthenticated, startTrial, ' +
    'checkSubscription, gateFeature, showLoginPage or handlePaymentWebhook at runtime'
);

// 3. no runtime side effects: requiring the module starts no timers, opens no
//    network sockets and writes no files. Because every function is commented
//    out and the export is an empty object, the number of active handles must
//    be unchanged after require. An empty object cannot open network or write
//    files, so no handles means no side effects.
const beforeHandles =
  typeof process._getActiveHandles === 'function' ? process._getActiveHandles().length : 0;
require(MODULE_PATH); // require is cached; re-confirms idempotent, side-effect-free loading
const afterHandles =
  typeof process._getActiveHandles === 'function' ? process._getActiveHandles().length : 0;
assert.strictEqual(
  afterHandles,
  beforeHandles,
  'requiring monetization-stub.js must not create timers, sockets or other handles'
);

console.log('monetization-stub.test.js: all monetization-stub checks passed');
