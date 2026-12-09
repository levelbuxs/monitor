const assert = require('node:assert');

const {
  MAX_PROFILE_NAME_LENGTH,
  normalizeProfileName,
  validateProfileName,
  pauseProfileSchedule,
  resumeProfileSchedule,
  profileNameMatches,
} = require('../src/profiles.js');

// Profile names are trimmed, non-empty, bounded, and unique case-insensitively.
assert.strictEqual(normalizeProfileName('  Walmart  '), 'Walmart');
assert.strictEqual(normalizeProfileName(null), '');
assert.deepStrictEqual(validateProfileName('   ', []), { ok: false, name: '', error: 'Enter a profile name.' });
assert.deepStrictEqual(validateProfileName('Walmart', ['walmart']), { ok: false, name: 'Walmart', error: 'A profile with that name already exists.' });
assert.strictEqual(validateProfileName('Walmart', ['Deals']).ok, true);
assert.strictEqual(validateProfileName('x'.repeat(MAX_PROFILE_NAME_LENGTH + 5), []).ok, false);
assert.strictEqual(profileNameMatches({ name: 'Walmart' }, ' walmart '), true);

// Leaving a profile freezes schedule progress; it does not mark work cancelled
// or mutate individual monitor paused flags.
const profile = {
  id: 'p1',
  name: 'Walmart',
  inactiveAt: null,
  cancelledMonitorIds: [],
  monitors: [
    { id: 'due-soon', paused: false, nextCheckAt: 1500, intervalSec: 30 },
    { id: 'due-later', paused: false, nextCheckAt: 5000, intervalSec: 60 },
    { id: 'paused', paused: true, nextCheckAt: null, intervalSec: 30 },
    { id: 'cancelled', paused: false, nextCheckAt: 1200, intervalSec: 45 },
  ],
};

pauseProfileSchedule(profile, 1000, ['cancelled']);
assert.strictEqual(profile.inactiveAt, 1000);
assert.deepStrictEqual(profile.cancelledMonitorIds, ['cancelled']);
assert.strictEqual(profile.monitors[0].nextCheckAt, 1500, 'leaving does not rewrite nextCheckAt');
assert.strictEqual(profile.monitors[0].paused, false);

// Returning after 2000 inactive ms preserves the remaining time at leave.
resumeProfileSchedule(profile, 3000);
const byId = new Map(profile.monitors.map((m) => [m.id, m]));
assert.strictEqual(byId.get('due-soon').nextCheckAt, 3500, '500ms remaining at leave becomes 500ms from return');
assert.strictEqual(byId.get('due-later').nextCheckAt, 7000, '4000ms remaining at leave becomes 4000ms from return');
assert.strictEqual(byId.get('paused').nextCheckAt, null);
assert.strictEqual(byId.get('paused').paused, true);
assert.strictEqual(
  byId.get('cancelled').nextCheckAt,
  3000 + 45 * 1000,
  'a check cancelled at switch time restarts with a fresh full interval on return'
);
assert.strictEqual(profile.inactiveAt, null);
assert.deepStrictEqual(profile.cancelledMonitorIds, []);

// A profile that was already active keeps its existing future schedule.
const active = { inactiveAt: 1000, monitors: [{ id: 'a', paused: false, nextCheckAt: 2000, intervalSec: 10 }] };
resumeProfileSchedule(active, 1000);
assert.strictEqual(active.monitors[0].nextCheckAt, 2000);

// Overdue monitors at leave are due at return, not shifted farther into future.
const overdue = {
  inactiveAt: 1000,
  monitors: [{ id: 'late', paused: false, nextCheckAt: 900, intervalSec: 10 }],
};
resumeProfileSchedule(overdue, 3000);
assert.strictEqual(overdue.monitors[0].nextCheckAt, 3000);

console.log('profiles.test.js: all checks passed');
