// Pure unit tests for the team rules. No database needed.
// Run: node tests/unit/team.test.js
//
// The rules are given their facts, so each case can be set up exactly.

const assert = require('assert');
const {
  canLeadTeam,
  canBeInTeam,
  checkTeam,
  whoMoves,
  whoLeaves,
  onAccountChange,
  describeProblem,
} = require('../../services/team.service');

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

const M = { id: 'M', role: 'MANAGER', is_active: true };
const M2 = { id: 'M2', role: 'MANAGER', is_active: true };
const A = { id: 'A', role: 'ADMIN', is_active: true };
const E = (id, over = {}) => ({ id, role: 'EMPLOYEE', is_active: true, ...over });

// ── who leads, who is in a team (plan tests 3, 4, 5, 6) ───────────────────────
test('only a manager can lead a team', () => {
  assert.strictEqual(canLeadTeam(M), true);
  assert.strictEqual(canLeadTeam(E('E')), false);
  assert.strictEqual(canLeadTeam(A), false);
  assert.strictEqual(canLeadTeam(null), false);
  assert.strictEqual(canLeadTeam(undefined), false);
});

test('a manager who is not active is still a manager as far as leading goes: the active check is made when the team changes', () => {
  // canLeadTeam answers "is this a manager". Whether an inactive manager keeps
  // a team is decided by onAccountChange, not here.
  assert.strictEqual(canLeadTeam({ ...M, is_active: false }), true);
});

test('only an active employee can be in a team', () => {
  assert.strictEqual(canBeInTeam(E('E')), true);
  assert.strictEqual(canBeInTeam(E('E', { is_active: false })), false);
  assert.strictEqual(canBeInTeam(M), false);
  assert.strictEqual(canBeInTeam(A), false);
  assert.strictEqual(canBeInTeam(null), false);
});

test('a team of active employees is allowed', () => {
  assert.deepStrictEqual(checkTeam(M, [E('E1'), E('E2')]), { allowed: true, problems: [] });
});

test('a team with no people is allowed: it empties the team', () => {
  assert.deepStrictEqual(checkTeam(M, []), { allowed: true, problems: [] });
});

test('a manager cannot be in their own team', () => {
  const r = checkTeam(M, [E('E1'), M]);
  assert.strictEqual(r.allowed, false);
  assert.deepStrictEqual(r.problems, [{ id: 'M', reason: 'self' }]);
});

test('another manager cannot be in a team', () => {
  assert.deepStrictEqual(checkTeam(M, [E('E1'), M2]).problems, [{ id: 'M2', reason: 'not_employee' }]);
});

test('an admin cannot be in a team', () => {
  assert.deepStrictEqual(checkTeam(M, [A]).problems, [{ id: 'A', reason: 'not_employee' }]);
});

test('a deactivated person cannot be added', () => {
  assert.deepStrictEqual(checkTeam(M, [E('E1', { is_active: false })]).problems, [{ id: 'E1', reason: 'inactive' }]);
});

test('a deactivated manager cannot be added either: the role is refused first', () => {
  const r = checkTeam(M, [{ id: 'M3', role: 'MANAGER', is_active: false }]);
  assert.deepStrictEqual(r.problems, [{ id: 'M3', reason: 'not_employee' }]);
});

test('every problem is reported, not only the first', () => {
  const r = checkTeam(M, [E('E1'), M, A, E('E4', { is_active: false })]);
  assert.strictEqual(r.problems.length, 3);
  assert.deepStrictEqual(r.problems.map((p) => p.id), ['M', 'A', 'E4']);
});

test('the same person twice in one list is one person, and is allowed', () => {
  assert.deepStrictEqual(checkTeam(M, [E('E1'), E('E1')]), { allowed: true, problems: [] });
});

test('the same person twice with one bad copy is still one problem', () => {
  // If dedupe were broken this could give two answers for one person. It gives one.
  const r = checkTeam(M, [E('E1', { is_active: false }), E('E1', { is_active: false })]);
  assert.deepStrictEqual(r.problems, [{ id: 'E1', reason: 'inactive' }]);
});

test('a valid person and a bad copy of the same person: the first copy is the one that counts', () => {
  // This is the behaviour that depends on dedupe happening BEFORE the checks:
  // the first time a person is met decides their verdict, and a later copy
  // does not add a second one.
  const first = checkTeam(M, [E('E1'), E('E1', { is_active: false })]);
  const second = checkTeam(M, [E('E1', { is_active: false }), E('E1')]);
  assert.deepStrictEqual(first.problems, []);
  assert.deepStrictEqual(second.problems, [{ id: 'E1', reason: 'inactive' }]);
});

test('every problem is reported, not only the first', () => {
  const r = checkTeam(M, [E('E1'), M, A, E('E4', { is_active: false })]);
  assert.strictEqual(r.problems.length, 3);
  assert.deepStrictEqual(r.problems.map((p) => p.id), ['M', 'A', 'E4']);
});

test('problems keep the order of the list, so the message names people in order', () => {
  const r = checkTeam(M, [A, E('E9', { is_active: false }), M]);
  assert.deepStrictEqual(
    r.problems.map((p) => p.reason),
    ['not_employee', 'inactive', 'self']
  );
});

test('a list of nothing but problems reports all of them', () => {
  const r = checkTeam(M, [M, A, M2, E('E1', { is_active: false })]);
  assert.strictEqual(r.allowed, false);
  assert.strictEqual(r.problems.length, 4);
});

test('the last problem in a long list is not dropped', () => {
  const people = [A, E('E2', { is_active: false }), E('E3'), E('E4'), M];
  const r = checkTeam(M, people);
  assert.strictEqual(r.problems.length, 3);
  assert.strictEqual(r.problems[r.problems.length - 1].id, 'M', 'the final person is reported');
});
test('someone already under this manager does not move', () => {
  assert.deepStrictEqual(whoMoves([{ employee_id: 'E1', manager_id: 'M' }], 'M'), []);
});

test('someone under another manager moves, and says from where', () => {
  assert.deepStrictEqual(whoMoves([{ employee_id: 'E1', manager_id: 'M2' }], 'M'), [
    { employee_id: 'E1', from_manager_id: 'M2' },
  ]);
});

test('someone with no manager does not count as moving', () => {
  // A person with no link has no entry in `current` at all.
  assert.deepStrictEqual(whoMoves([], 'M'), []);
});

test('only mixed lists report the ones from elsewhere', () => {
  const current = [
    { employee_id: 'E1', manager_id: 'M' },
    { employee_id: 'E2', manager_id: 'M2' },
    { employee_id: 'E3', manager_id: 'M3' },
  ];
  assert.deepStrictEqual(whoMoves(current, 'M').map((m) => m.employee_id), ['E2', 'E3']);
});

test('who leaves a team when it is replaced', () => {
  assert.deepStrictEqual(whoLeaves(['E1', 'E2', 'E3'], ['E2', 'E4']), ['E1', 'E3']);
});

test('nobody leaves when the new team keeps everyone', () => {
  assert.deepStrictEqual(whoLeaves(['E1', 'E2'], ['E2', 'E1']), []);
});

test('everyone leaves when the team is emptied', () => {
  assert.deepStrictEqual(whoLeaves(['E1', 'E2'], []), ['E1', 'E2']);
});

test('nobody leaves a team that was already empty', () => {
  assert.deepStrictEqual(whoLeaves([], ['E1']), []);
});

// ── what happens to a team when an account changes (plan tests 7, 8, 9, 10) ──
const change = (before, over) => onAccountChange({ before, after: { ...before, ...over } });

test('an active manager who stays an active manager keeps their team', () => {
  assert.deepStrictEqual(change(M, { first_name: 'X' }), { action: 'keep' });
  assert.deepStrictEqual(change(M, { department_id: 'D1' }), { action: 'keep' });
});

test('deactivating a manager detaches their people (plan test 7)', () => {
  assert.deepStrictEqual(change(M, { is_active: false }), { action: 'detach' });
});

test('a manager whose role becomes employee is detached (plan test 8)', () => {
  assert.deepStrictEqual(change(M, { role: 'EMPLOYEE' }), { action: 'detach' });
});

test('a manager whose role becomes admin is detached too: they no longer lead a team', () => {
  assert.deepStrictEqual(change(M, { role: 'ADMIN' }), { action: 'detach' });
});

test('an employee whose role becomes manager loses their link (plan test 9)', () => {
  assert.deepStrictEqual(change(E('E'), { role: 'MANAGER' }), { action: 'unlink' });
});

test('an employee whose role becomes admin loses their link', () => {
  assert.deepStrictEqual(change(E('E'), { role: 'ADMIN' }), { action: 'unlink' });
});

test('an employee who stays an employee keeps their link', () => {
  assert.deepStrictEqual(change(E('E'), { department_id: 'D1' }), { action: 'keep' });
  assert.deepStrictEqual(change(E('E'), { email: 'x@y.z' }), { action: 'keep' });
});

test('deactivating an employee keeps their link, so re-activating restores it (plan test 10)', () => {
  assert.deepStrictEqual(change(E('E'), { is_active: false }), { action: 'keep' });
  assert.deepStrictEqual(change(E('E', { is_active: false }), { is_active: true }), { action: 'keep' });
});

test('re-activating a deactivated manager keeps the team they no longer have', () => {
  // The team was detached when they were deactivated. There is nothing to detach now.
  assert.deepStrictEqual(change({ ...M, is_active: false }, { is_active: true }), { action: 'keep' });
});

test('an admin never has a team to detach or a link to lose', () => {
  assert.deepStrictEqual(change(A, { is_active: false }), { action: 'keep' });
  assert.deepStrictEqual(change(A, { role: 'EMPLOYEE' }), { action: 'keep' });
});

test('a deactivated employee who changes role is left alone: they had a link and it is kept', () => {
  // Rule: deactivating an employee keeps their link. Changing a deactivated
  // employee's role must not silently remove it.
  assert.deepStrictEqual(change(E('E', { is_active: false }), { role: 'MANAGER' }), { action: 'keep' });
});

test('a manager becoming an inactive employee detaches once, not twice', () => {
  assert.deepStrictEqual(change(M, { role: 'EMPLOYEE', is_active: false }), { action: 'detach' });
});

test('an inactive manager whose account is edited detaches nothing: their team went when they were deactivated', () => {
  // The team was detached at the moment of deactivation. A later edit to the
  // same inactive account must not act on a team that no longer exists, or the
  // audit log would record a second detachment that did not happen.
  const off = { ...M, is_active: false };
  assert.deepStrictEqual(change(off, { first_name: 'X' }), { action: 'keep' });
  assert.deepStrictEqual(change(off, { email: 'x@y.z' }), { action: 'keep' });
});

test('an inactive manager who becomes an employee detaches nothing', () => {
  // Nothing left to detach, and they must not be unlinked either.
  assert.deepStrictEqual(change({ ...M, is_active: false }, { role: 'EMPLOYEE' }), { action: 'keep' });
});

test('deactivating a manager detaches exactly once: the first time only', () => {
  const first = change(M, { is_active: false });
  const again = change({ ...M, is_active: false }, { is_active: false });
  assert.deepStrictEqual(first, { action: 'detach' });
  assert.deepStrictEqual(again, { action: 'keep' });
});

test('re-activating a manager detaches nothing, and they start with no team', () => {
  assert.deepStrictEqual(change({ ...M, is_active: false }, { is_active: true }), { action: 'keep' });
});
test('every problem has a message a person can read', () => {
  for (const reason of ['self', 'not_employee', 'inactive', 'not_found', 'something_else']) {
    const message = describeProblem({ id: 'X', reason });
    assert.ok(typeof message === 'string' && message.length > 10, reason);
    assert.ok(/[a-z]/i.test(message), `${reason}: ${message}`);
  }
});

test('the messages name what is wrong', () => {
  assert.ok(/own team/i.test(describeProblem({ reason: 'self' })));
  assert.ok(/employees/i.test(describeProblem({ reason: 'not_employee' })));
  assert.ok(/deactivated/i.test(describeProblem({ reason: 'inactive' })));
  assert.ok(/does not exist/i.test(describeProblem({ reason: 'not_found' })));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
