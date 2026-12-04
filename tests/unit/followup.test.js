// Pure unit tests for the follow-up rules. No database needed.
// Run: node tests/unit/followup.test.js
//
// Test 18a is the one that matters most: the lifecycle IN ORDER, on one row.
// A wrong status rule was once applied to the database, and looking at rows
// one at a time did not catch it. Following one row through its whole life did.

const assert = require('assert');
const {
  isValidDate,
  maySet,
  mayManage,
  decide,
  taskIsFinished,
  effectiveDate,
  offDaySetOf,
  notificationFor,
  planRun,
  JOB_HOUR,
  JOB_MINUTE,
} = require('../../services/followup.service');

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

const M = { id: 'M', role: 'MANAGER' };
const A = { id: 'A', role: 'ADMIN' };
const OTHER = { id: 'OTHER', role: 'MANAGER' };
const F = (over = {}) => ({ id: 'F1', task_id: 'T1', set_by: 'M', due_date: '2026-12-10', note: null, status: 'OPEN', ...over });
const NONE = new Set();
const T10 = '2026-12-10';

// ── dates (plan test 27) ─────────────────────────────────────────────────────
test('27. a real date in YYYY-MM-DD is accepted', () => {
  for (const d of ['2026-12-10', '2026-01-01', '2026-02-28', '2028-02-29']) assert.strictEqual(isValidDate(d), true, d);
});

test('27. an invalid date is refused', () => {
  for (const d of ['2026-13-01', '2026-02-30', '2026-12-32', '2026-12-1', '26-12-10', '10/12/2026', '', null, undefined, 20261210, 'not a date', '2026-12-10T00:00:00Z']) {
    assert.strictEqual(isValidDate(d), false, String(d));
  }
});

test('a leap day is accepted only in a leap year', () => {
  assert.strictEqual(isValidDate('2028-02-29'), true);
  assert.strictEqual(isValidDate('2027-02-29'), false);
});

// ── who may set a follow-up at all ───────────────────────────────────────────
test('only a manager or an admin may set a follow-up', () => {
  assert.strictEqual(maySet('MANAGER'), true);
  assert.strictEqual(maySet('ADMIN'), true);
});

test('an employee, an unknown role, or no role at all may not', () => {
  for (const role of ['EMPLOYEE', undefined, null, '', 'manager', 'admin', 'SUPERUSER']) {
    assert.strictEqual(maySet(role), false, String(role));
  }
});

// ── who may manage a follow-up (plan test 26) ────────────────────────────────
test('26. another manager cannot mark it done', () => {
  assert.strictEqual(mayManage({ role: 'MANAGER', userId: 'OTHER', setBy: 'M' }), false);
});

test('whoever set it may mark it done, and so may an admin', () => {
  assert.strictEqual(mayManage({ role: 'MANAGER', userId: 'M', setBy: 'M' }), true);
  assert.strictEqual(mayManage({ role: 'ADMIN', userId: 'A', setBy: 'M' }), true);
  // An admin who is not the setter, and the setter when they are an admin.
  assert.strictEqual(mayManage({ role: 'ADMIN', userId: 'OTHER', setBy: 'M' }), true);
  assert.strictEqual(mayManage({ role: 'ADMIN', userId: 'M', setBy: 'M' }), true);
});

test('the rule is about WHO set it: anyone else with the same role is refused', () => {
  // The setter is recognised by their id, whoever they are.
  assert.strictEqual(mayManage({ role: 'MANAGER', userId: 'M', setBy: 'M' }), true);
  assert.strictEqual(mayManage({ role: 'MANAGER', userId: 'OTHER', setBy: 'M' }), false);
  assert.strictEqual(mayManage({ role: 'MANAGER', userId: 'M', setBy: 'OTHER' }), false);
});

test('an employee is refused unless they are the setter; a role the rule does not know is no admin', () => {
  // Employees never set follow-ups, so in practice they are never the setter.
  // If the rule is ever handed one, only the id can let them through.
  assert.strictEqual(mayManage({ role: 'EMPLOYEE', userId: 'X', setBy: 'M' }), false);
  assert.strictEqual(mayManage({ role: undefined, userId: 'OTHER', setBy: 'M' }), false);
  assert.strictEqual(mayManage({ role: 'admin', userId: 'OTHER', setBy: 'M' }), false, 'role names are matched exactly');
});

// ── is the task finished (rule 2.4) ──────────────────────────────────────────
test('every assignee completed or cancelled means the task is finished', () => {
  assert.strictEqual(taskIsFinished(['COMPLETED']), true);
  assert.strictEqual(taskIsFinished(['COMPLETED', 'CANCELLED']), true);
  assert.strictEqual(taskIsFinished(['CANCELLED', 'CANCELLED']), true);
});

test('one assignee still working means it is not finished', () => {
  assert.strictEqual(taskIsFinished(['COMPLETED', 'TODO']), false);
  assert.strictEqual(taskIsFinished(['COMPLETED', 'IN_PROGRESS']), false);
  assert.strictEqual(taskIsFinished(['ON_HOLD']), false);
});

test('a task assigned to nobody counts as finished: nobody is left to do the work', () => {
  assert.strictEqual(taskIsFinished([]), true);
});

// ── the daily decision (plan tests 19 to 25) ─────────────────────────────────
test('19. the job, the day before the date: nothing sent', () => {
  assert.strictEqual(decide({ followup: F(), today: '2026-12-09', offDays: NONE, taskFinished: false }), 'no');
});

test('20. the job, on the date: notified', () => {
  assert.strictEqual(decide({ followup: F(), today: T10, offDays: NONE, taskFinished: false }), 'notify');
});

test('overdue is notified too: a job that was down on the date catches up', () => {
  assert.strictEqual(decide({ followup: F(), today: '2026-12-14', offDays: NONE, taskFinished: false }), 'notify');
});

test('21. a follow-up that was already sent is never sent again', () => {
  assert.strictEqual(decide({ followup: F({ status: 'NOTIFIED' }), today: T10, offDays: NONE, taskFinished: false }), 'no');
});

test('21b. a follow-up marked done is never sent', () => {
  assert.strictEqual(decide({ followup: F({ status: 'DONE' }), today: T10, offDays: NONE, taskFinished: false }), 'no');
});

test('there is no follow-up at all: nothing', () => {
  assert.strictEqual(decide({ followup: null, today: T10, offDays: NONE, taskFinished: false }), 'no');
});

test('22. the date is an off day: not sent that day', () => {
  assert.strictEqual(decide({ followup: F(), today: T10, offDays: new Set([T10]), taskFinished: false }), 'no');
});

test('23. the date is an off day, and the job runs the next working day: sent', () => {
  const offDays = new Set([T10, '2026-12-11']);
  assert.strictEqual(decide({ followup: F(), today: '2026-12-12', offDays, taskFinished: false }), 'notify');
});

test('an off day AFTER the date does not hold it back: it was already sent', () => {
  // The off-day rule is about the day the job runs, not the follow-up's date.
  assert.strictEqual(decide({ followup: F(), today: T10, offDays: new Set(['2026-12-11']), taskFinished: false }), 'notify');
});

test('24. every assignee has completed: finished, nothing sent', () => {
  assert.strictEqual(decide({ followup: F(), today: T10, offDays: NONE, taskFinished: true }), 'finish');
});

test('24b. a finished task is finished even on an off day: nothing to wait for', () => {
  // Marking done sends nothing, so there is no reason to hold it until tomorrow.
  assert.strictEqual(decide({ followup: F(), today: T10, offDays: new Set([T10]), taskFinished: true }), 'finish');
});

test('24c. a finished task the day before the date is left alone until the date', () => {
  // The job only looks at follow-ups whose date has arrived, so this is "no".
  assert.strictEqual(decide({ followup: F(), today: '2026-12-09', offDays: NONE, taskFinished: true }), 'no');
});

test('25. the manager marks it done before the date: nothing is ever sent', () => {
  // Status DONE: the job never picks it up, on the date or after.
  assert.strictEqual(decide({ followup: F({ status: 'DONE' }), today: T10, offDays: NONE, taskFinished: false }), 'no');
  assert.strictEqual(decide({ followup: F({ status: 'DONE' }), today: '2027-01-01', offDays: NONE, taskFinished: false }), 'no');
});

test('an unknown status does nothing, rather than something unexpected', () => {
  assert.strictEqual(decide({ followup: F({ status: 'WHATEVER' }), today: T10, offDays: NONE, taskFinished: false }), 'no');
});

// ── the whole run (planRun) ──────────────────────────────────────────────────
test('one run sorts the due follow-ups into send and finish', () => {
  const list = [
    F({ id: 'early', task_id: 'early', due_date: '2026-12-08' }),
    F({ id: 'ontime', task_id: 'ontime' }),
    F({ id: 'done', task_id: 'done', status: 'NOTIFIED' }),
    F({ id: 'later', task_id: 'later', due_date: '2026-12-20' }),
    F({ id: 'finished', task_id: 'finished', due_date: '2026-12-01' }),
  ];
  const r = planRun(list, {
    today: T10,
    offDays: NONE,
    statusesOf: (taskId) => (taskId === 'finished' ? ['COMPLETED'] : ['TODO']),
  });
  assert.deepStrictEqual(r.notify.map((f) => f.id), ['early', 'ontime']);
  assert.deepStrictEqual(r.finish.map((f) => f.id), ['finished']);
});

test('a run on an off day sends nothing, but still finishes finished tasks', () => {
  const list = [F({ id: 'waiting' }), F({ id: 'finished', task_id: 'finished' })];
  const r = planRun(list, { today: T10, offDays: new Set([T10]), statusesOf: (t) => (t === 'finished' ? ['COMPLETED'] : ['TODO']) });
  assert.deepStrictEqual(r.notify, []);
  assert.deepStrictEqual(r.finish.map((f) => f.id), ['finished']);
});

test('an empty run is fine', () => {
  assert.deepStrictEqual(planRun([], { today: T10, offDays: NONE, statusesOf: () => [] }), { notify: [], finish: [] });
  assert.deepStrictEqual(planRun(undefined, { today: T10, offDays: NONE, statusesOf: () => [] }), { notify: [], finish: [] });
});

test('a task with no assignees has its follow-up finished, not sent', () => {
  const r = planRun([F({ task_id: 'orphan' })], { today: T10, offDays: NONE, statusesOf: () => [] });
  assert.deepStrictEqual(r.notify, []);
  assert.deepStrictEqual(r.finish.length, 1);
});

// ── the date the reminder really arrives ─────────────────────────────────────
test('a date that is not an off day is its own effective date', () => {
  assert.strictEqual(effectiveDate(T10, NONE), T10);
});

test('an off day moves the reminder to the next working day', () => {
  assert.strictEqual(effectiveDate(T10, new Set([T10])), '2026-12-11');
});

test('several off days in a row are all skipped', () => {
  assert.strictEqual(effectiveDate(T10, new Set([T10, '2026-12-11', '2026-12-12'])), '2026-12-13');
});

test('off-day rows from the database are read as date strings, and a row with no date is skipped', () => {
  const set = offDaySetOf([{ date: '2026-12-10' }, { date: '2026-12-25T00:00:00.000Z' }, { date: null }, null]);
  assert.deepStrictEqual([...set].sort(), ['2026-12-10', '2026-12-25']);
});

test('no off-day rows gives an empty set', () => {
  assert.strictEqual(offDaySetOf(undefined).size, 0);
  assert.strictEqual(offDaySetOf([]).size, 0);
});

// ── the notification ─────────────────────────────────────────────────────────
test('the notification goes to the setter, names the task and opens it', () => {
  const n = notificationFor(F({ note: 'Ask Ram about the invoice' }), { id: 'T1', title: 'Fix the invoice' });
  assert.strictEqual(n.type, 'FOLLOW_UP_DUE');
  assert.strictEqual(n.title, 'Follow up: Fix the invoice');
  assert.strictEqual(n.body, 'Ask Ram about the invoice');
  assert.strictEqual(n.taskId, 'T1');
});

test('with no note, the notification still says what it is about', () => {
  const n = notificationFor(F({ note: null }), { id: 'T1', title: 'Fix the invoice' });
  assert.ok(/2026-12-10/.test(n.body), n.body);
});

// ── the job's time ───────────────────────────────────────────────────────────
test('the job runs at 09:00 company time', () => {
  assert.strictEqual(JOB_HOUR, 9);
  assert.strictEqual(JOB_MINUTE, 0);
});

// ── 18a. the lifecycle, in order, on ONE row ─────────────────────────────────
// This is a simulation of the status rule the database enforces (migration 016):
//   OPEN      notified_at NULL      completed_at NULL
//   NOTIFIED  notified_at NOT NULL  completed_at NULL
//   DONE      completed_at NOT NULL (notified_at either), completed_at >= notified_at
// The rule, as a function, exactly as the CHECK constraint states it.
const statusRuleAllows = (row) => {
  const s = row.status;
  if (s === 'OPEN') return row.notified_at === null && row.completed_at === null;
  if (s === 'NOTIFIED') return row.notified_at !== null && row.completed_at === null;
  if (s === 'DONE') {
    if (row.completed_at === null) return false;
    if (row.notified_at !== null && row.completed_at < row.notified_at) return false;
    return true;
  }
  return false;
};

test('18a. one row through its whole life: created, sent, then marked done', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const t2 = new Date('2026-12-10T01:30:00Z'); // 09:00 company time that day
  const t3 = new Date('2026-12-10T09:00:00Z');

  // 17. set: OPEN with the date
  const row = { status: 'OPEN', due_date: T10, notified_at: null, completed_at: null, createdAt: t1 };
  assert.strictEqual(statusRuleAllows(row), true, 'a new follow-up satisfies the rule');

  // the date arrives: the job marks it NOTIFIED
  assert.strictEqual(decide({ followup: row, today: T10, offDays: NONE, taskFinished: false }), 'notify');
  row.status = 'NOTIFIED';
  row.notified_at = t2;
  assert.strictEqual(statusRuleAllows(row), true, 'a sent follow-up satisfies the rule');

  // the job runs again: nothing more happens
  assert.strictEqual(decide({ followup: row, today: T10, offDays: NONE, taskFinished: false }), 'no');

  // the manager marks it done
  row.status = 'DONE';
  row.completed_at = t3;
  assert.strictEqual(statusRuleAllows(row), true, 'THIS is the case 015 got wrong: DONE after being sent');
});

test('18a. the other life: marked done before its date, never sent', () => {
  const row = { status: 'OPEN', due_date: T10, notified_at: null, completed_at: null };
  assert.strictEqual(statusRuleAllows(row), true);
  row.status = 'DONE';
  row.completed_at = new Date('2026-12-05T10:00:00Z');
  assert.strictEqual(statusRuleAllows(row), true, 'DONE without ever being sent is allowed');
  assert.strictEqual(decide({ followup: row, today: T10, offDays: NONE, taskFinished: false }), 'no');
});

test('18a. what the rule must refuse', () => {
  const t = new Date('2026-12-10T01:30:00Z');
  assert.strictEqual(statusRuleAllows({ status: 'NOTIFIED', notified_at: null, completed_at: null }), false, 'NOTIFIED without a send time');
  assert.strictEqual(statusRuleAllows({ status: 'NOTIFIED', notified_at: t, completed_at: t }), false, 'NOTIFIED that is also finished');
  assert.strictEqual(statusRuleAllows({ status: 'OPEN', notified_at: t, completed_at: null }), false, 'OPEN that was sent');
  assert.strictEqual(statusRuleAllows({ status: 'DONE', notified_at: null, completed_at: null }), false, 'DONE that is not finished');
  assert.strictEqual(statusRuleAllows({ status: 'DONE', notified_at: t, completed_at: new Date(t.getTime() - 1000) }), false, 'finished before it was sent');
  assert.strictEqual(statusRuleAllows({ status: 'PAUSED', notified_at: null, completed_at: null }), false, 'an unknown status');
});

test('17/18. setting a new follow-up on the same task replaces the old one: there is still one', () => {
  // One row per task is the table's unique rule. What replacing means for that
  // row: it goes back to OPEN with the new date, and nothing is carried over.
  const old = { status: 'NOTIFIED', due_date: T10, notified_at: new Date('2026-12-10T01:30:00Z'), completed_at: null, note: 'old' };
  const replaced = { ...old, due_date: '2026-12-20', note: 'new', status: 'OPEN', notified_at: null, completed_at: null };
  assert.strictEqual(statusRuleAllows(replaced), true);
  assert.strictEqual(decide({ followup: replaced, today: T10, offDays: NONE, taskFinished: false }), 'no', 'the new date has not arrived');
  assert.strictEqual(decide({ followup: replaced, today: '2026-12-20', offDays: NONE, taskFinished: false }), 'notify', 'it is sent again for the new date');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
