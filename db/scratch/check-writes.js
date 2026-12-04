// Exercises the team and follow-up WRITE paths against the SCRATCH database, by
// calling the services the way the controllers do. Proves the SQL and the status
// rules work on the real tables, which unit tests cannot.
//
//   node db/scratch/check-writes.js
//
// Refuses to run unless the models are connected to task_management_scratch.
// The app's own database is never opened. Scratch is rebuilt from scratch
// afterwards with:  node db/scratch/drop.js --drop  &&  node db/scratch/create.js
require('dotenv').config();
const path = require('path');

const SCRATCH = 'task_management_scratch';
const real = new URL(process.env.DATABASE_URL);
if (!['localhost', '127.0.0.1'].includes(real.hostname)) {
  console.error(`REFUSED: the configured database is on ${real.hostname}, not localhost.`);
  process.exit(3);
}
if (real.pathname.replace(/^\//, '') === SCRATCH) {
  console.error('REFUSED: DATABASE_URL itself names the scratch database. Point the app at its real database first.');
  process.exit(3);
}
const scratchUrl = new URL(real.toString());
scratchUrl.pathname = `/${SCRATCH}`;
process.env.DATABASE_URL = scratchUrl.toString();
process.env.NODE_ENV = 'production';

const models = require(path.join(__dirname, '..', '..', 'models'));
const { sequelize } = models;
const team = require(path.join(__dirname, '..', '..', 'services', 'team.service'));
const user = require(path.join(__dirname, '..', '..', 'services', 'user.service'));
const taskService = require(path.join(__dirname, '..', '..', 'services', 'task.service'));
const followup = require(path.join(__dirname, '..', '..', 'services', 'followup.service'));
const ApiError = require(path.join(__dirname, '..', '..', 'utils', 'ApiError'));

let passed = 0;
let failed = 0;
const check = (label, ok, detail) => {
  if (ok) {
    passed++;
    console.log(`  ok    ${label}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ''}`);
  }
};
const section = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 66 - t.length))}`);

// What the attempt did: { ok, value } or { refused: message } or { error: message }
const attempt = async (fn) => {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof ApiError) return { refused: e.message, status: e.statusCode };
    return { error: `${e.name}: ${e.parent ? e.parent.message : e.message}` };
  }
};

const linksOf = async (employeeId) =>
  (await models.ManagerEmployeeAccess.findAll({ where: { employee_id: employeeId }, attributes: ['manager_id'] })).map((l) => l.manager_id);
const teamOf = async (managerId) =>
  (await models.ManagerEmployeeAccess.findAll({ where: { manager_id: managerId }, attributes: ['employee_id'] })).map((l) => l.employee_id);
const as = (u) => ({ id: u.id, role: u.role });

(async () => {
  const [{ name }] = await sequelize.query('SELECT current_database() AS name', { type: 'SELECT' });
  if (name !== SCRATCH) {
    console.error(`REFUSED: the models are connected to "${name}", not "${SCRATCH}". Nothing was done.`);
    process.exit(4);
  }
  console.log(`database: ${name}`);

  const U = {};
  for (const k of ['admin', 'meera', 'rahul', 'vijay', 'priya', 'arjun', 'lakshmi', 'suresh', 'divya', 'kiran']) {
    U[k] = await models.User.findOne({ where: { email: `${k}@scratch.local` } });
    if (!U[k]) throw new Error(`seeded user ${k} is missing. Rebuild scratch first.`);
  }
  const A = as(U.admin);

  // ──────────────────────────────────────────────────────────────────────────
  section('1. setting a team (the one-manager rule)');
  // Save Meera's team as [vijay, lakshmi]. Lakshmi is Rahul's: she must MOVE.
  const save = await attempt(() => team.setManagerTeam(U.meera.id, [U.vijay.id, U.lakshmi.id], A.id));
  check('saving a team works', save.ok, save.refused || save.error);
  check('the team is exactly the list saved', save.ok && JSON.stringify((await teamOf(U.meera.id)).sort()) === JSON.stringify([U.vijay.id, U.lakshmi.id].sort()));
  check('the person taken from another manager now belongs to the new one', (await linksOf(U.lakshmi.id)).length === 1 && (await linksOf(U.lakshmi.id))[0] === U.meera.id);
  check('the report says who moved, and from whom', save.ok && save.value.moved.length === 1 && save.value.moved[0].id === U.lakshmi.id && save.value.moved[0].from_manager_name === 'Rahul Rao', JSON.stringify(save.value && save.value.moved));
  check('the report says who left the team', save.ok && save.value.left.map((l) => l.id).sort().join() === [U.priya.id, U.arjun.id].sort().join(), JSON.stringify(save.value && save.value.left));

  // ──────────────────────────────────────────────────────────────────────────
  section('2. what is refused, and that a refusal changes nothing');
  const before = await teamOf(U.meera.id);
  const r1 = await attempt(() => team.setManagerTeam(U.meera.id, [U.vijay.id, U.rahul.id], A.id));
  check('adding a manager to a team is refused', r1.refused && /Only employees/.test(r1.refused), r1.ok ? 'IT WAS ALLOWED' : r1.error);
  const r2 = await attempt(() => team.setManagerTeam(U.meera.id, [U.admin.id], A.id));
  check('adding an admin is refused', r2.refused && /Only employees/.test(r2.refused), r2.ok ? 'IT WAS ALLOWED' : r2.error);
  const r3 = await attempt(() => team.setManagerTeam(U.meera.id, [U.meera.id], A.id));
  check('a manager adding themselves is refused', r3.refused && /own team/.test(r3.refused), r3.ok ? 'IT WAS ALLOWED' : r3.error);
  const r4 = await attempt(() => team.setManagerTeam(U.meera.id, [U.kiran.id], A.id));
  check('a deactivated person is refused', r4.refused && /deactivated/.test(r4.refused), r4.ok ? 'IT WAS ALLOWED' : r4.error);
  const r5 = await attempt(() => team.setManagerTeam(U.meera.id, [U.vijay.id, '00000000-0000-4000-8000-000000000000'], A.id));
  check('a list with one bad id is refused whole', r5.refused && /does not exist/.test(r5.refused), r5.ok ? 'IT WAS ALLOWED' : r5.error);
  const r6 = await attempt(() => team.setManagerTeam(U.vijay.id, [U.priya.id], A.id));
  check('an employee cannot be given a team', r6.refused && /Only a manager/.test(r6.refused), r6.ok ? 'IT WAS ALLOWED' : r6.error);
  check('after six refusals the team is unchanged', JSON.stringify((await teamOf(U.meera.id)).sort()) === JSON.stringify(before.sort()));

  // ──────────────────────────────────────────────────────────────────────────
  section('3. deactivating a manager detaches their team');
  const off = await attempt(() => user.toggleUserStatus(U.meera.id, A.id));
  check('deactivating works', off.ok, off.refused || off.error);
  check('the result says the team was detached', off.ok && off.value.team && off.value.team.action === 'detach', JSON.stringify(off.value));
  check('it names the people who lost their manager', off.ok && off.value.team.detached.map((d) => d.name).sort().join() === 'Lakshmi Pillai,Vijay Kumar', JSON.stringify(off.ok && off.value.team));
  check('the links are gone', (await teamOf(U.meera.id)).length === 0);
  check('those people now have no manager', (await linksOf(U.vijay.id)).length === 0 && (await linksOf(U.lakshmi.id)).length === 0);
  // Without a manager now: priya, arjun, lakshmi, vijay (just detached) AND divya
  // (who started with none). Kiran is deactivated and so is not counted.
  const noManagerNames = (await team.withoutManager()).map((p) => `${p.first_name} ${p.last_name}`).sort();
  check('the admin can list exactly who has no manager', noManagerNames.join() === 'Arjun Das,Divya Thomas,Lakshmi Pillai,Priya Nair,Vijay Kumar', noManagerNames.join());
  check('and count them', (await user.countWithoutManager()) === noManagerNames.length && noManagerNames.length === 5, `count was ${await user.countWithoutManager()}`);
  const listed = await user.listUsers({ no_manager: 'true' });
  check('the Users page filter returns the same people', listed.length === 5 && listed.every((u) => u.manager === null), `${listed.length} rows`);
  const allListed = await user.listUsers({});
  check('every user in the list carries their manager or null', allListed.every((u) => u.manager === null || (u.manager.id && u.manager.name)));
  check('password hashes are never in the list', allListed.every((u) => u.password_hash === undefined));
  const again = await attempt(() => user.toggleUserStatus(U.meera.id, A.id));
  check('re-activating works and detaches nothing', again.ok && again.value.team === null, JSON.stringify(again.value));
  check('a re-activated manager starts with no team', (await teamOf(U.meera.id)).length === 0);

  // ──────────────────────────────────────────────────────────────────────────
  section('4. deactivating an ordinary employee keeps their link');
  await team.setManagerTeam(U.rahul.id, [U.suresh.id, U.priya.id], A.id);
  const offE = await attempt(() => user.toggleUserStatus(U.suresh.id, A.id));
  check('deactivating an employee reports no team change', offE.ok && offE.value.team === null, JSON.stringify(offE.value));
  check('their link is kept', (await linksOf(U.suresh.id))[0] === U.rahul.id);

  // ──────────────────────────────────────────────────────────────────────────
  section('5. changing a role');
  // Rahul (leads suresh, priya) becomes an employee: team detached.
  const demote = await attempt(() => user.updateUser(U.rahul.id, { role: 'EMPLOYEE' }, A.id));
  check('demoting a manager works', demote.ok, demote.refused || demote.error);
  check('their team is detached and reported', demote.ok && demote.value.team && demote.value.team.action === 'detach' && demote.value.team.detached.length === 2, JSON.stringify(demote.ok && demote.value.team));
  check('the audit reason is "no longer a manager", not "deactivated"', demote.ok && demote.value.team.action === 'detach' && demote.value.is_active === true);
  check('the links are gone', (await teamOf(U.rahul.id)).length === 0);

  // Priya is in nobody's team now. Put her under Meera, then promote her: unlinked.
  await team.setManagerTeam(U.meera.id, [U.priya.id], A.id);
  check('(set up) Priya is under Meera', (await linksOf(U.priya.id))[0] === U.meera.id);
  const promote = await attempt(() => user.updateUser(U.priya.id, { role: 'MANAGER' }, A.id));
  check('promoting an employee works', promote.ok, promote.refused || promote.error);
  check('they are unlinked from their old team, and it is reported', promote.ok && promote.value.team && promote.value.team.action === 'unlink' && promote.value.team.unlinked === true, JSON.stringify(promote.ok && promote.value.team));
  check('the link is gone', (await linksOf(U.priya.id)).length === 0);

  // An edit that changes nothing about role or status leaves the team alone.
  await team.setManagerTeam(U.meera.id, [U.arjun.id, U.vijay.id], A.id);
  const rename = await attempt(() => user.updateUser(U.meera.id, { first_name: 'Meera' }, A.id));
  check('editing a name reports no team change', rename.ok && rename.value.team === null, JSON.stringify(rename.ok && rename.value.team));
  check('the team survived the edit', (await teamOf(U.meera.id)).length === 2);

  // ──────────────────────────────────────────────────────────────────────────
  section('6. who may change an assignment status (the hole, P5)');
  // Tasks: 'Build the login page' meera->vijay ; 'Reconcile the ledger' rahul->lakshmi
  const tasks = await models.Task.findAll({ include: [{ model: models.TaskAssignee, as: 'assignees' }] });
  const loginPage = tasks.find((t) => t.title === 'Build the login page');
  const ledger = tasks.find((t) => t.title === 'Reconcile the ledger');
  const vijayAssign = loginPage.assignees.find((a) => a.employee_id === U.vijay.id);
  const lakshmiAssign = ledger.assignees.find((a) => a.employee_id === U.lakshmi.id);

  // Make Rahul a manager again with no team, so he is an outsider to the ledger task's assignee... he created it.
  await user.updateUser(U.rahul.id, { role: 'MANAGER' }, A.id);
  // Priya is a manager now, in nobody's team, and created nothing.
  const outsider = as(U.priya);
  const s1 = await attempt(() => taskService.updateAssignmentStatus(vijayAssign.id, 'COMPLETED', null, outsider));
  check('14. a manager OUTSIDE the team, on a task they did not create: REFUSED', s1.refused && s1.status === 403, s1.ok ? 'IT WAS ALLOWED' : s1.error);
  check('    the status was not changed', (await models.TaskAssignee.findByPk(vijayAssign.id)).status === 'TODO');
  const s2 = await attempt(() => taskService.updateAssignmentStatus(vijayAssign.id, 'IN_PROGRESS', null, outsider));
  check('    and a different status is refused too', s2.refused && (await models.TaskAssignee.findByPk(vijayAssign.id)).status === 'TODO');
  const s3 = await attempt(() => taskService.updateAssignmentStatus(lakshmiAssign.id, 'IN_PROGRESS', null, as(U.rahul)));
  check('13. the manager who CREATED the task may change a status', s3.ok, s3.refused || s3.error);
  const s4 = await attempt(() => taskService.updateAssignmentStatus(vijayAssign.id, 'IN_PROGRESS', null, as(U.meera)));
  check('12. a manager may change the status of someone in their team', s4.ok, s4.refused || s4.error);
  const s5 = await attempt(() => taskService.updateAssignmentStatus(vijayAssign.id, 'ON_HOLD', null, as(U.arjun)));
  check('16. an employee may not change someone else\'s status', s5.refused && s5.status === 403, s5.ok ? 'IT WAS ALLOWED' : s5.error);
  const s6 = await attempt(() => taskService.updateAssignmentStatus(vijayAssign.id, 'TODO', null, A));
  check('15. an admin may change any status', s6.ok, s6.refused || s6.error);

  // ──────────────────────────────────────────────────────────────────────────
  section('7. follow-ups, through the real table and its status rule');
  const d = (n) => {
    const x = new Date(Date.now() + n * 86400000);
    return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(x.getUTCDate()).padStart(2, '0')}`;
  };
  const today = d(0);
  const tomorrow = d(1);
  const fuTask = tasks.find((t) => t.title === 'Company-wide audit'); // admin -> vijay, lakshmi, divya

  // A manager who truly cannot open the audit task: a manager who leads nobody
  // on it and did not create it. (Set up here, not borrowed from an earlier
  // section, so a change there cannot quietly make this a non-test.)
  const stranger = await models.User.create({
    first_name: 'Stranger', last_name: 'Manager', email: 'stranger@scratch.local',
    password_hash: U.priya.password_hash, role: 'MANAGER', is_active: true,
  });
  const onIt = await models.TaskAssignee.findAll({ where: { task_id: fuTask.id }, attributes: ['employee_id'] });
  check('(set up) the stranger leads nobody on the audit task', !(await teamOf(stranger.id)).some((id) => onIt.some((a) => a.employee_id === id)));
  const f1 = await attempt(() => followup.setFollowup({ taskId: fuTask.id, dueDate: tomorrow, note: 'Ask about the audit' }, as(stranger)));
  check('a manager who cannot open the task cannot set a follow-up on it', f1.refused && f1.status === 403, f1.ok ? 'IT WAS ALLOWED' : f1.error);
  check('    no row was written for it', (await models.TaskFollowup.count({ where: { task_id: fuTask.id } })) === 0);
  const f1b = await attempt(() => followup.setFollowup({ taskId: fuTask.id, dueDate: tomorrow }, as(U.vijay)));
  check('an employee assigned to the task cannot set one either', f1b.refused && f1b.status === 403, f1b.ok ? 'IT WAS ALLOWED' : f1b.error);
  const f2 = await attempt(() => followup.setFollowup({ taskId: fuTask.id, dueDate: tomorrow, note: 'Ask about the audit' }, A));
  check('17. an admin sets a follow-up: OPEN with the date', f2.ok && f2.value.status === 'OPEN' && f2.value.due_date === tomorrow, f2.refused || f2.error || JSON.stringify(f2.value));
  const f3 = await attempt(() => followup.setFollowup({ taskId: fuTask.id, dueDate: d(3), note: 'Later' }, A));
  check('18. a second follow-up on the same task replaces the first', f3.ok && f3.value.replaced === true && f3.value.due_date === d(3));
  check('    there is still exactly one row for the task', (await models.TaskFollowup.count({ where: { task_id: fuTask.id } })) === 1);
  const f4 = await attempt(() => followup.setFollowup({ taskId: fuTask.id, dueDate: '2026-02-30', note: null }, A));
  check('27. an impossible date is refused', f4.refused && /date/.test(f4.refused), f4.ok ? 'IT WAS ALLOWED' : f4.error);
  const f5 = await attempt(() => followup.setFollowup({ taskId: fuTask.id, dueDate: '2026-13-01', note: null }, A));
  check('    a month that does not exist is refused', f5.refused, f5.ok ? 'IT WAS ALLOWED' : f5.error);

  // The lifecycle, on the real row, against the real CHECK constraint.
  await followup.setFollowup({ taskId: fuTask.id, dueDate: today, note: 'Today' }, A); // admin's
  const auditRow = await models.TaskFollowup.findOne({ where: { task_id: fuTask.id } });
  const other = await attempt(() => followup.markDone(auditRow.id, as(U.meera)));
  check('26. another manager cannot mark it done', other.refused && other.status === 403, other.ok ? 'IT WAS ALLOWED' : other.error);

  const beforeRun = await models.Notification.count({ where: { user_id: U.admin.id, type: 'FOLLOW_UP_DUE' } });
  const run = await followup.runDue({ today });
  const row = await models.TaskFollowup.findOne({ where: { task_id: fuTask.id } });
  check('20. the job, on the date: the row becomes NOTIFIED, with the time kept', run.notified >= 1 && row.status === 'NOTIFIED' && row.notified_at !== null && row.completed_at === null, JSON.stringify({ run, row: row && row.toJSON() }));
  check('    one notification to whoever set it', (await models.Notification.count({ where: { user_id: U.admin.id, type: 'FOLLOW_UP_DUE' } })) === beforeRun + 1);
  const run2 = await followup.runDue({ today });
  check('21. the job run again sends nothing more', run2.notified === 0 && run2.finished === 0);
  const done = await attempt(() => followup.markDone(row.id, A));
  check('18a. marked DONE after being sent: the case the first rule got wrong', done.ok && done.value.status === 'DONE' && done.value.notified_at !== null && done.value.completed_at !== null, done.refused || done.error || JSON.stringify(done.value));

  // A finished task closes its follow-up at once.
  await followup.setFollowup({ taskId: loginPage.id, dueDate: d(5), note: 'later' }, as(U.meera));
  await taskService.updateAssignmentStatus(vijayAssign.id, 'COMPLETED', null, as(U.vijay));
  const closed = await models.TaskFollowup.findOne({ where: { task_id: loginPage.id } });
  check('24. when the last assignee completes, the follow-up is DONE at once', closed.status === 'DONE' && closed.completed_at !== null, JSON.stringify(closed.toJSON()));
  check('    and nothing was sent for it', (await models.Notification.count({ where: { type: 'FOLLOW_UP_DUE', task_id: loginPage.id } })) === 0);

  // An off day holds the reminder back.
  await models.CompanyOffDay.create({ date: d(2), type: 'OTHER', reason: 'test', created_by: U.admin.id });
  await followup.setFollowup({ taskId: ledger.id, dueDate: d(2), note: null }, as(U.rahul));
  const offDayRun = await followup.runDue({ today: d(2) });
  check('22. on an off day nothing is sent', offDayRun.notified === 0, JSON.stringify(offDayRun));
  const nextRun = await followup.runDue({ today: d(3) });
  check('23. the next working day it is sent', nextRun.notified >= 1, JSON.stringify(nextRun));

  // ──────────────────────────────────────────────────────────────────────────
  section('8. the list, and that an employee never sees a follow-up');
  // A fresh follow-up, due today, set by the admin.
  await models.TaskFollowup.destroy({ where: {} });
  await followup.setFollowup({ taskId: fuTask.id, dueDate: today, note: 'mine' }, A);
  const adminList = await taskService.listTasks(A, { followup: 'due' });
  check('the "due" filter finds the task for an admin', adminList.some((t) => t.id === fuTask.id));
  // Meera can see the audit task (her team member Vijay is on it) but it is not
  // HER follow-up, so "Follow-ups due" shows her nothing.
  const meeraList = await taskService.listTasks(as(U.meera), { followup: 'due' });
  check('another manager\'s follow-up is not shown as "due" to a manager', !meeraList.some((t) => t.id === fuTask.id), `filter returned ${meeraList.length} task(s)`);
  const empList = await taskService.listTasks(as(U.vijay), {});
  check('an employee\'s list never carries a follow-up', empList.every((t) => t.followup === undefined));
  const empTask = await taskService.getTaskById(fuTask.id, as(U.divya));
  check('an employee opening the task does not see the follow-up', empTask.toJSON().followup === undefined, `got ${JSON.stringify(empTask.toJSON().followup)}`);
  const mgrTask = await taskService.getTaskById(fuTask.id, A);
  check('an admin opening the task sees it', mgrTask.toJSON().followup && mgrTask.toJSON().followup.due_date === today);

  await sequelize.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => {
  console.error('\nSTOPPED:', e.name, e.parent ? e.parent.message : e.message);
  console.error(e.stack.split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});
