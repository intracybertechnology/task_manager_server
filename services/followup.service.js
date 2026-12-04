// Follow-ups: a manager's reminder to come back to a task on a certain day.
//
// The rules (agreed with the product owner):
//   - A manager or an admin sets one, on any task they can open.
//   - It is a date and an optional note.
//   - One per task. Setting a new one replaces the old one.
//   - It belongs to whoever set it. It is their reminder, not the employee's.
//   - A job at 09:00 company time sends it when the date has arrived and the
//     follow-up is still open.
//   - It is done when the manager marks it done, or when every assignee on the
//     task has completed or cancelled.
//   - One notification, to the person who set it. Not repeated.
//   - A date that is an off day waits for the next working day.
//
// The decisions are pure functions that are given the facts, so they can be unit
// tested without a database. The functions at the bottom read and write.

const { Op } = require('sequelize');
const ApiError = require('../utils/ApiError');
const { TaskFollowup, Task, TaskAssignee, User, CompanyOffDay, sequelize } = require('../models');
const { logAudit } = require('./audit.service');
const clock = require('../utils/clock');

const JOB_HOUR = 9;
const JOB_MINUTE = 0;

// ── Pure rules ────────────────────────────────────────────────────────────────

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Whether a date string is a real calendar day, written YYYY-MM-DD.
const isValidDate = (value) => {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === value;
};

// Whether this person may set a follow-up at all. Only a manager or an admin:
// it is their reminder. The route refuses other roles too; the rule is applied
// here as well, so it holds however the function is reached.
const maySet = (role) => role === 'MANAGER' || role === 'ADMIN';

// Whether this person may act on a follow-up: only who set it, or an admin.
const mayManage = ({ role, userId, setBy }) => role === 'ADMIN' || userId === setBy;

// Whether a follow-up is waiting to be sent on `today`.
//   no      nothing to do
//   notify  the date has arrived: tell the manager
//   finish  the task is already finished: mark it done, tell nobody
// It is not sent on an off day, and waits for the next working day. A finished
// task does not wait: closing it sends nothing, so there is nothing to hold back.
const decide = ({ followup, today, offDays, taskFinished }) => {
  if (!followup || followup.status !== 'OPEN') return 'no';
  if (followup.due_date > today) return 'no';
  if (taskFinished) return 'finish';
  if (offDays.has(today)) return 'no';
  return 'notify';
};

// Every assignee has completed or cancelled. A task nobody is assigned to
// counts as finished: there is nobody left to do the work, so the reminder
// has nothing left to remind about. `statuses` is the assignees' statuses.
const taskIsFinished = (statuses) => statuses.length === 0 || statuses.every((s) => s === 'COMPLETED' || s === 'CANCELLED');

// The first working day on or after the follow-up's date. Used to show the
// manager the day the reminder will really arrive.
const effectiveDate = (dueDate, offDays) => {
  let d = dueDate;
  for (let i = 0; i < 60 && offDays.has(d); i += 1) d = clock.addDays(d, 1);
  return d;
};

// The dates the job may look at, as strings. A row with no date is skipped:
// it would otherwise become the string "null" and be matched against nothing.
const offDaySetOf = (rows) =>
  new Set((rows || []).map((r) => r && r.date).filter(Boolean).map((d) => String(d).slice(0, 10)));

// What the manager is told.
const notificationFor = (followup, task) => ({
  type: 'FOLLOW_UP_DUE',
  title: `Follow up: ${task.title}`,
  body: followup.note || `You asked to be reminded about this on ${followup.due_date}.`,
  link: '/manager/tasks',
  taskId: task.id,
});

// What is sent to the client for one follow-up.
const view = (f) =>
  f
    ? {
        id: f.id,
        task_id: f.task_id,
        due_date: String(f.due_date).slice(0, 10),
        note: f.note || null,
        status: f.status,
        notified_at: f.notified_at || null,
        completed_at: f.completed_at || null,
        set_by: f.set_by,
      }
    : null;

// ── Reading ───────────────────────────────────────────────────────────────────

const forTask = async (taskId) => {
  const f = await TaskFollowup.findOne({ where: { task_id: taskId } });
  return view(f);
};

// The off days, read once for a date range.
const offDaysBetween = async (from, to) => {
  const rows = await CompanyOffDay.findAll({
    where: { date: { [Op.between]: [from, to] } },
    attributes: ['date'],
  });
  return offDaySetOf(rows);
};

// ── Setting a follow-up ───────────────────────────────────────────────────────

// Replaces the follow-up on a task. One per task.
// Returns the follow-up as the client sees it, plus `replaced`: true when there
// was one before.
const setFollowup = async ({ taskId, dueDate, note }, user) => {
  // Only a manager or an admin sets follow-ups, checked before anything is read.
  if (!maySet(user && user.role)) throw ApiError.forbidden('Only a manager or an admin can set a follow-up.');
  if (!isValidDate(dueDate)) throw ApiError.badRequest('Choose a date for the follow-up.');

  const task = await Task.findByPk(taskId, { attributes: ['id', 'title', 'created_by'], include: [{ model: TaskAssignee, as: 'assignees', attributes: ['id', 'status'] }] });
  if (!task) throw ApiError.notFound('Task not found');

  // Access is the same as opening the task: whoever may open it may set a
  // reminder on it. That check lives in one place, so it cannot drift.
  const taskService = require('./task.service');
  await taskService.getTaskById(taskId, user);

  const trimmed = typeof note === 'string' ? note.trim().slice(0, 1000) : null;
  const transaction = await sequelize.transaction();
  try {
    const existing = await TaskFollowup.findOne({ where: { task_id: taskId }, transaction });
    // What the follow-up was, for the audit log, read before anything changes it.
    const before = existing ? view(existing) : null;

    let saved;
    if (existing) {
      // Replacing resets the follow-up: it waits for the new date, and the
      // reminder is sent again for it.
      existing.due_date = dueDate;
      existing.note = trimmed;
      existing.set_by = user.id;
      existing.status = 'OPEN';
      existing.notified_at = null;
      existing.completed_at = null;
      saved = await existing.save({ transaction });
    } else {
      saved = await TaskFollowup.create({ task_id: taskId, set_by: user.id, due_date: dueDate, note: trimmed, status: 'OPEN' }, { transaction });
    }

    await logAudit({
      actor_user_id: user.id,
      action: 'SET_TASK_FOLLOWUP',
      entity_type: 'TASK_FOLLOWUP',
      entity_id: saved.id,
      old_values: before ? { due_date: before.due_date, note: before.note, status: before.status } : null,
      new_values: { task_id: taskId, due_date: dueDate, note: trimmed, replaced: Boolean(before) },
      transaction,
    });

    await transaction.commit();
    const result = view(saved);
    return { ...result, replaced: Boolean(existing) };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

// Marks a follow-up done. Only whoever set it, or an admin.
const markDone = async (followupId, user) => {
  // The whole row, not a few columns: the answer sent back shows the date and
  // whether it was ever sent, and both must be true.
  const followup = await TaskFollowup.findByPk(followupId);
  if (!followup) throw ApiError.notFound('Follow-up not found');
  if (!mayManage({ role: user.role, userId: user.id, setBy: followup.set_by })) {
    throw ApiError.forbidden('Only the person who set this follow-up can mark it done.');
  }
  if (followup.status === 'DONE') return view(followup);

  const transaction = await sequelize.transaction();
  try {
    followup.status = 'DONE';
    followup.completed_at = new Date();
    await followup.save({ transaction });
    await logAudit({
      actor_user_id: user.id,
      action: 'DONE_TASK_FOLLOWUP',
      entity_type: 'TASK_FOLLOWUP',
      entity_id: followup.id,
      new_values: { task_id: followup.task_id, by: 'hand' },
      transaction,
    });
    await transaction.commit();
    return view(followup);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

// Called when an assignment's status changes. If that finished the task (every
// assignee has now completed or cancelled), the task's open follow-up is done:
// there is nothing left to remind about. Joins the caller's transaction, so the
// status change and the follow-up are one change.
// Returns true when a follow-up was closed.
const closeIfTaskFinished = async (taskId, { transaction, now = new Date() } = {}) => {
  const open = await TaskFollowup.findOne({ where: { task_id: taskId, status: { [Op.in]: ['OPEN', 'NOTIFIED'] } }, transaction });
  if (!open) return false;

  const assignees = await TaskAssignee.findAll({ where: { task_id: taskId }, attributes: ['status'], transaction });
  if (!taskIsFinished(assignees.map((a) => a.status))) return false;

  open.status = 'DONE';
  open.completed_at = now;
  await open.save({ transaction });
  await logAudit({
    actor_user_id: null,
    action: 'DONE_TASK_FOLLOWUP',
    entity_type: 'TASK_FOLLOWUP',
    entity_id: open.id,
    new_values: { task_id: taskId, by: 'task finished' },
    transaction,
  });
  return true;
};

// ── The 09:00 job ─────────────────────────────────────────────────────────────

// Sends every follow-up that is due today. Split in two so the decisions can be
// tested without a database: `planRun` decides, `runDue` writes.
//
//   planRun(followups, { today, offDays, statusesOf }) returns
//     { notify: [...], finish: [...] }  the follow-ups, each with its decision
const planRun = (followups, { today, offDays, statusesOf }) => {
  const notify = [];
  const finish = [];
  for (const f of followups || []) {
    const verdict = decide({ followup: f, today, offDays, taskFinished: taskIsFinished(statusesOf(f.task_id)) });
    if (verdict === 'notify') notify.push(f);
    else if (verdict === 'finish') finish.push(f);
  }
  return { notify, finish };
};

// Runs the job for one day. Returns what it did, for the log and the tests.
const runDue = async ({ today = clock.companyToday(), now = new Date() } = {}) => {
  // Every open follow-up whose date has arrived.
  const open = await TaskFollowup.findAll({
    where: { status: 'OPEN', due_date: { [Op.lte]: today } },
    attributes: ['id', 'task_id', 'set_by', 'due_date', 'note', 'status'],
    order: [['due_date', 'ASC']],
  });
  if (open.length === 0) return { date: today, notified: 0, finished: 0 };

  // Dates as strings (YYYY-MM-DD), so the comparisons below compare like with like.
  const dayOf = (f) => String(f.due_date).slice(0, 10);
  const earliest = open.reduce((min, f) => (dayOf(f) < min ? dayOf(f) : min), dayOf(open[0]));
  const offDays = await offDaysBetween(earliest, today);
  const taskIds = [...new Set(open.map((f) => f.task_id))];
  const assignees = await TaskAssignee.findAll({ where: { task_id: { [Op.in]: taskIds } }, attributes: ['task_id', 'status'] });
  const statusesOf = (taskId) => assignees.filter((a) => a.task_id === taskId).map((a) => a.status);

  const { notify, finish } = planRun(open, { today, offDays, statusesOf });
  if (notify.length === 0 && finish.length === 0) return { date: today, notified: 0, finished: 0 };

  const tasks = await Task.findAll({ where: { id: { [Op.in]: [...notify.map((f) => f.task_id), ...finish.map((f) => f.task_id)] } }, attributes: ['id', 'title'] });
  const titleOf = Object.fromEntries(tasks.map((t) => [t.id, t.title]));

  const transaction = await sequelize.transaction();
  try {
    for (const f of finish) {
      await TaskFollowup.update({ status: 'DONE', completed_at: now }, { where: { id: f.id, status: 'OPEN' }, transaction });
    }
    // The status rule: NOTIFIED needs notified_at, and no completed_at.
    for (const f of notify) {
      await TaskFollowup.update({ status: 'NOTIFIED', notified_at: now }, { where: { id: f.id, status: 'OPEN' }, transaction });
    }
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }

  // Sent after the rows are committed, so nobody is told about a reminder that
  // did not stick. notifyUser saves a row first and then pushes it.
  const { notifyUser } = require('./notification.service');
  for (const f of notify) {
    await notifyUser({
      userId: f.set_by,
      ...notificationFor({ ...f.get({ plain: true }), due_date: dayOf(f) }, { id: f.task_id, title: titleOf[f.task_id] || 'a task' }),
    });
  }

  return { date: today, notified: notify.length, finished: finish.length };
};

const registerFollowupJob = () => {
  require('./jobs.service').registerJob({
    name: 'followups-due',
    atHour: JOB_HOUR,
    atMinute: JOB_MINUTE,
    run: async () => {
      const r = await runDue();
      if (r.notified || r.finished) console.log(`[followups] ${r.date}: ${r.notified} sent, ${r.finished} finished`);
    },
  });
};

module.exports = {
  // pure rules, for tests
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
  // reading
  forTask,
  offDaysBetween,
  // writing
  setFollowup,
  markDone,
  closeIfTaskFinished,
  runDue,
  registerFollowupJob,
};
