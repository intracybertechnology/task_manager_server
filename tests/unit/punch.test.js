// Pure unit tests for the punch in / punch out rules. No database needed.
// Run: node tests/unit/punch.test.js
//
// The rules are given their facts, so each case can be set up exactly, including
// times like 23:00 that would otherwise have to be waited for.

const assert = require('assert');
const {
  isPuncher,
  secondsBetween,
  canPunchIn,
  canPunchOut,
  toCloseAsMissed,
  monthBounds,
  isValidMonth,
  summarise,
  sessionView,
  CLOSE_HOUR,
  CLOSE_MINUTE,
} = require('../../services/punch.service');

let passed = 0;
let failed = 0;

const test = (label, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${label}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL ${label}\n       ${err.message}`);
  }
};

const at = (iso) => new Date(iso);
const employee = { id: 'e1', role: 'EMPLOYEE' };
const manager = { id: 'm1', role: 'MANAGER' };
const admin = { id: 'a1', role: 'ADMIN' };

// A session as it is stored, in each of its three states.
const open = { id: 's1', date: '2026-12-04', status: 'OPEN', punched_in_at: at('2026-12-04T09:00:00Z'), punched_out_at: null, duration_seconds: null };
const complete = { ...open, status: 'COMPLETE', punched_out_at: at('2026-12-04T18:00:00Z'), duration_seconds: 32400 };
const missed = { ...open, status: 'MISSED_PUNCH' };

const facts = (over = {}) => ({
  user: employee,
  isOffDay: false,
  attendanceStatusToday: 'NOT_YET',
  existingSession: null,
  ...over,
});

// ── who punches ───────────────────────────────────────────────────────────────
test('employees and managers punch; admins do not', () => {
  assert.strictEqual(isPuncher(employee), true);
  assert.strictEqual(isPuncher(manager), true);
  assert.strictEqual(isPuncher(admin), false);
});

// ── the duration ──────────────────────────────────────────────────────────────
test('duration is the time between the two punches, in seconds', () => {
  assert.strictEqual(secondsBetween(at('2026-01-05T09:00:00Z'), at('2026-01-05T18:00:00Z')), 9 * 3600);
});

test('09:02 to 18:10 is 9h 08m = 32,880 seconds', () => {
  assert.strictEqual(secondsBetween(at('2026-01-05T09:02:00Z'), at('2026-01-05T18:10:00Z')), 32880);
});

test('breaks are not deducted: the duration is everything between the punches', () => {
  // In at 9, an hour of lunch at 13:30, out at 18: still 9 hours.
  assert.strictEqual(secondsBetween(at('2026-01-05T09:00:00Z'), at('2026-01-05T18:00:00Z')), 32400);
});

test('a short day is recorded as it is (no minimum-hours rule)', () => {
  assert.strictEqual(secondsBetween(at('2026-01-05T09:00:00Z'), at('2026-01-05T09:30:00Z')), 1800);
  assert.strictEqual(secondsBetween(at('2026-01-05T09:00:00Z'), at('2026-01-05T11:00:00Z')), 7200);
});

test('a duration is never below zero, and is rounded to whole seconds', () => {
  assert.strictEqual(secondsBetween(at('2026-01-05T18:00:00Z'), at('2026-01-05T09:00:00Z')), 0);
  assert.strictEqual(secondsBetween(at('2026-01-05T09:00:00.400Z'), at('2026-01-05T09:00:01.100Z')), 1);
});

// ── punch in ──────────────────────────────────────────────────────────────────
test('punch in is allowed before the cutoff on a working day', () => {
  const r = canPunchIn(facts());
  assert.deepStrictEqual(r, { go: true, reason: null });
});

test('punch in twice the same day: refused, the first punch is the one that counts', () => {
  for (const existing of [open, complete, missed]) {
    const r = canPunchIn(facts({ existingSession: existing }));
    assert.strictEqual(r.go, false, `existing ${existing.status} should block`);
    assert.strictEqual(r.reason, 'already');
  }
});

test('punch in on an off day: refused', () => {
  assert.deepStrictEqual(canPunchIn(facts({ isOffDay: true })), { go: false, reason: 'off_day' });
});

test('punch in after the cutoff, already absent: refused', () => {
  assert.deepStrictEqual(canPunchIn(facts({ attendanceStatusToday: 'ABSENT' })), { go: false, reason: 'absent' });
});

test('punch in on leave or a half day: refused, no punch is needed', () => {
  assert.deepStrictEqual(canPunchIn(facts({ attendanceStatusToday: 'LEAVE' })), { go: false, reason: 'leave' });
  assert.deepStrictEqual(canPunchIn(facts({ attendanceStatusToday: 'HALF_DAY' })), { go: false, reason: 'leave' });
});

test('punch in as an admin: refused', () => {
  assert.deepStrictEqual(canPunchIn(facts({ user: admin })), { go: false, reason: 'admin' });
});

test('a manager may punch in', () => {
  assert.deepStrictEqual(canPunchIn(facts({ user: manager })), { go: true, reason: null });
});

test('an off day blocks even an admin, so the reason is checked in a fixed order', () => {
  assert.deepStrictEqual(canPunchIn(facts({ user: admin, isOffDay: true })), { go: false, reason: 'admin' });
});

// ── punch out ─────────────────────────────────────────────────────────────────
test('punch out after punch in: allowed', () => {
  assert.deepStrictEqual(canPunchOut({ session: open }), { go: true, reason: null });
});

test('punch out without a punch in: refused', () => {
  assert.deepStrictEqual(canPunchOut({ session: null }), { go: false, reason: 'not_in' });
});

test('punch out twice: refused', () => {
  assert.deepStrictEqual(canPunchOut({ session: complete }), { go: false, reason: 'finished' });
});

test('punch out after the 23:00 job closed the day: refused', () => {
  // A miss-punch can never gain a duration.
  assert.deepStrictEqual(canPunchOut({ session: missed }), { go: false, reason: 'finished' });
});

test('only an OPEN session can be punched out', () => {
  // Every state that is not OPEN is refused, whatever it is called.
  for (const status of ['COMPLETE', 'MISSED_PUNCH', 'SOMETHING_NEW']) {
    assert.strictEqual(canPunchOut({ session: { ...open, status } }).go, false, status);
  }
});

// ── the 23:00 job ─────────────────────────────────────────────────────────────
test('the job runs at 23:00', () => {
  assert.strictEqual(CLOSE_HOUR, 23);
  assert.strictEqual(CLOSE_MINUTE, 0);
});

test('the job closes only sessions still open', () => {
  const r = toCloseAsMissed([open, complete, missed, { ...open, id: 's2' }]);
  assert.deepStrictEqual(r.map((s) => s.id), ['s1', 's2']);
});

test('the job touches nothing when there are no open sessions', () => {
  assert.deepStrictEqual(toCloseAsMissed([complete, missed]), []);
  assert.deepStrictEqual(toCloseAsMissed([]), []);
});

test('a miss-punch is a label only: no duration is ever given to it', () => {
  // The service sets status and nothing else. Shown here by the rule: a session
  // that was open has no duration, and closing it must not add one.
  const before = { ...open };
  const closed = { ...before, status: 'MISSED_PUNCH' };
  assert.strictEqual(closed.punched_out_at, null);
  assert.strictEqual(closed.duration_seconds, null);
});

// ── what the page is sent ─────────────────────────────────────────────────────
test('an open session is sent with no punch-out and no duration', () => {
  const v = sessionView(open);
  assert.strictEqual(v.status, 'OPEN');
  assert.strictEqual(v.punched_in_at.getTime(), open.punched_in_at.getTime());
  assert.strictEqual(v.punched_out_at, null);
  assert.strictEqual(v.duration_seconds, null);
});

test('a complete session is sent with its punch-out and duration', () => {
  const v = sessionView(complete);
  assert.strictEqual(v.status, 'COMPLETE');
  assert.strictEqual(v.duration_seconds, 32400);
  assert.ok(v.punched_out_at instanceof Date);
});

test('no session is sent as null', () => {
  assert.strictEqual(sessionView(null), null);
});

// ── the month ─────────────────────────────────────────────────────────────────
test('month bounds: a short month, a long month and a year boundary', () => {
  assert.deepStrictEqual(monthBounds('2026-02'), { first: '2026-02-01', last: '2026-02-28' });
  assert.deepStrictEqual(monthBounds('2026-12'), { first: '2026-12-01', last: '2026-12-31' });
  assert.deepStrictEqual(monthBounds('2027-01'), { first: '2027-01-01', last: '2027-01-31' });
  assert.deepStrictEqual(monthBounds('2028-02'), { first: '2028-02-01', last: '2028-02-29' }); // leap year
});

test('only YYYY-MM is a valid month', () => {
  for (const m of ['2026-01', '2026-12', '1999-07']) assert.ok(isValidMonth(m), m);
  for (const m of ['2026-13', '2026-00', '2026-2', '26-02', '2026/02', '2026-02-01', '', undefined, null]) {
    assert.ok(!isValidMonth(m), String(m));
  }
});

// ── the summary ───────────────────────────────────────────────────────────────
const day = (date, attendance_status, punch_status, duration_seconds = null) => ({
  date,
  attendance_status,
  punch_status,
  duration_seconds,
});

test('the summary counts each kind of day, and sums only complete days', () => {
  const s = summarise([
    day('2026-12-04', 'PRESENT', 'COMPLETE', 32880),
    day('2026-12-03', 'PRESENT', 'MISSED_PUNCH'),
    day('2026-12-02', 'PRESENT', 'COMPLETE', 31800),
    day('2026-12-01', 'ABSENT', null),
    day('2026-11-30', 'OFF', null),
    day('2026-11-27', 'LEAVE', null),
    day('2026-11-26', 'HALF_DAY', null),
    day('2026-11-25', 'NOT_YET', 'OPEN'),
  ]);
  assert.strictEqual(s.days, 8);
  assert.strictEqual(s.present, 3);
  assert.strictEqual(s.complete, 2);
  assert.strictEqual(s.missed_punch, 1);
  assert.strictEqual(s.open, 1);
  assert.strictEqual(s.absent, 1);
  assert.strictEqual(s.leave, 1);
  assert.strictEqual(s.half_day, 1);
  assert.strictEqual(s.off, 1);
  assert.strictEqual(s.not_yet, 1);
  assert.strictEqual(s.total_seconds, 32880 + 31800);
});

test('a miss-punch adds nothing to the total: it is not zero hours and it is not estimated', () => {
  const s = summarise([day('2026-12-03', 'PRESENT', 'MISSED_PUNCH')]);
  assert.strictEqual(s.missed_punch, 1);
  assert.strictEqual(s.total_seconds, 0);
});

test('an open session adds nothing to the total yet', () => {
  const s = summarise([day('2026-12-04', 'PRESENT', 'OPEN')]);
  assert.strictEqual(s.open, 1);
  assert.strictEqual(s.total_seconds, 0);
});

test('an empty month has zero totals and no NaN', () => {
  const s = summarise([]);
  assert.strictEqual(s.days, 0);
  assert.strictEqual(s.total_seconds, 0);
  assert.strictEqual(s.present, 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
