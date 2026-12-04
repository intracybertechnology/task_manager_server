// Pure unit tests: who may change an assignment's status. No database needed.
// Run: node tests/unit/task-access.test.js
//
// This is the test for the hole in the plan (P5): a manager could change the
// status of ANY assignment in the company, because only the employee case was
// checked. Test 14 is the one that catches it.

const assert = require('assert');
const { mayChangeStatus } = require('../../services/task.service');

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

// The facts of one request.
const ask = (role, { isAssignee = false, isCreator = false, inTeam = false } = {}) =>
  mayChangeStatus({
    role,
    userId: 'me',
    assigneeEmployeeId: isAssignee ? 'me' : 'someone',
    taskCreatorId: isCreator ? 'me' : 'other',
    inTeam,
  });

const allowed = (verdict) => assert.deepStrictEqual(verdict, { allowed: true });

// ── employees (plan tests 11 and 16) ──────────────────────────────────────────
test('11. the assigned employee changes their own status: allowed', () => {
  allowed(ask('EMPLOYEE', { isAssignee: true }));
});

test('16. an employee changes someone else\'s status: refused, and says why', () => {
  assert.deepStrictEqual(ask('EMPLOYEE', { inTeam: true }), { allowed: false, reason: 'not_assigned' });
  assert.deepStrictEqual(ask('EMPLOYEE', { isCreator: true }), { allowed: false, reason: 'not_assigned' });
});

test('an employee cannot borrow a manager\'s route: being "in the team" or the creator changes nothing for them', () => {
  // The role decides first. An employee who is in some team is still only an
  // employee, and may change only their own assignment.
  assert.strictEqual(ask('EMPLOYEE', { inTeam: true, isCreator: true }).allowed, false);
  allowed(ask('EMPLOYEE', { isAssignee: true, inTeam: false }));
});

// ── managers (plan tests 12, 13, 14) ──────────────────────────────────────────
test('12. a manager changes the status of someone in their team: allowed', () => {
  allowed(ask('MANAGER', { inTeam: true }));
});

test('12b. a manager changes the status of someone in their team on a task someone else created: allowed', () => {
  // Being in the team is enough. Who created the task does not matter.
  allowed(ask('MANAGER', { inTeam: true, isCreator: false }));
});

test('13. a manager changes the status on a task they created: allowed, even outside their team', () => {
  allowed(ask('MANAGER', { isCreator: true, inTeam: false }));
});

test('14. a manager changes the status of someone OUTSIDE their team, on a task they did not create: REFUSED', () => {
  assert.deepStrictEqual(ask('MANAGER', { inTeam: false, isCreator: false }), { allowed: false, reason: 'outside_team' });
});

test('14b. the refusal is the same whatever else is true about a manager who is neither in charge nor the creator', () => {
  // inTeam left out, null, or a truthy string must not open the gate. Only true does.
  for (const inTeam of [undefined, null, 'yes', 1]) {
    const v = mayChangeStatus({ role: 'MANAGER', userId: 'me', assigneeEmployeeId: 's', taskCreatorId: 'o', inTeam });
    assert.deepStrictEqual(v, { allowed: false, reason: 'outside_team' }, `inTeam = ${String(inTeam)}`);
  }
});

test('a manager who is the assigned person changes their own status: allowed', () => {
  // A manager is never an assignee in practice (only employees are assigned),
  // but the rule should not refuse someone changing their own row.
  allowed(ask('MANAGER', { isAssignee: true, inTeam: false, isCreator: false }));
});

// ── admins (plan test 15) ─────────────────────────────────────────────────────
test('15. an admin changes any status: allowed', () => {
  for (const flags of [{}, { inTeam: true }, { isCreator: true }, { isAssignee: true }]) {
    allowed(ask('ADMIN', flags));
  }
});

// ── the rule holds its shape ──────────────────────────────────────────────────
test('an unknown role changes nothing', () => {
  for (const role of [undefined, null, '', 'SUPERUSER', 'admin', 'manager']) {
    const v = mayChangeStatus({ role, userId: 'me', assigneeEmployeeId: 'someone-else', taskCreatorId: 'other', inTeam: true });
    assert.deepStrictEqual(v, { allowed: false, reason: 'outside_team' }, String(role));
  }
});

test('a role the rule does not know may still change its own assignment', () => {
  // Own row is own row. This lets someone act only on themselves.
  allowed(mayChangeStatus({ role: 'SUPERUSER', userId: 'me', assigneeEmployeeId: 'me', taskCreatorId: 'other', inTeam: false }));
});

test('role names are matched exactly: "admin" in lower case is not an admin', () => {
  // A role is never lower case in the database, but if it ever were, it must
  // not be treated as the admin role.
  assert.strictEqual(ask('admin', {}).allowed, false);
});

test('a manager who created the task is recognised by id, not by "truthy"', () => {
  const v = mayChangeStatus({ role: 'MANAGER', userId: 'm1', assigneeEmployeeId: 'e1', taskCreatorId: 'm2', inTeam: false });
  assert.deepStrictEqual(v, { allowed: false, reason: 'outside_team' });
});

test('every verdict is either allowed or a refusal with a known reason', () => {
  const reasons = new Set(['not_assigned', 'outside_team']);
  const roles = ['ADMIN', 'MANAGER', 'EMPLOYEE', 'OTHER'];
  for (const role of roles) {
    for (const isAssignee of [true, false]) {
      for (const isCreator of [true, false]) {
        for (const inTeam of [true, false]) {
          const v = ask(role, { isAssignee, isCreator, inTeam });
          assert.ok(v.allowed === true || reasons.has(v.reason), JSON.stringify({ role, isAssignee, isCreator, inTeam, v }));
          if (v.allowed) assert.deepStrictEqual(Object.keys(v), ['allowed']);
        }
      }
    }
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
