const { Op } = require('sequelize');
const ApiError = require('../utils/ApiError');
const {
  Task,
  TaskAssignee,
  TaskComment,
  TaskAttachment,
  TaskStatusHistory,
  User,
  Project,
  ManagerEmployeeAccess,
  Department,
  TaskFollowup,
  sequelize,
} = require('../models');
const { logAudit } = require('./audit.service');
const { isPresentRow, isStickyAbsence, isPastCutoff, CUTOFF_HOUR, CUTOFF_MINUTE } = require('./attendance-status.service');
const clock = require('../utils/clock');

// Verify manager scope for assignees
const validateManagerScope = async (managerId, employeeIds, userRole) => {
  if (userRole === 'ADMIN') return true; // Admin has global scope

  // Manager must only assign to subordinates
  const accessRecords = await ManagerEmployeeAccess.findAll({
    where: {
      manager_id: managerId,
      employee_id: { [Op.in]: employeeIds },
    },
  });

  const authorizedEmployeeIds = accessRecords.map(r => r.employee_id);
  const unauthorized = employeeIds.filter(id => !authorizedEmployeeIds.includes(id));

  if (unauthorized.length > 0) {
    throw ApiError.forbidden(
      `You are not authorized to assign tasks to the selected employee(s). Scope restriction.`
    );
  }

  return true;
};

const createTask = async (data, user) => {
  const {
    title,
    description,
    project_id,
    assignee_ids,
    priority,
    start_date,
    due_date,
    estimated_minutes,
    task_date,
  } = data;

  // Verify all assignees exist and are active employees
  const employees = await User.findAll({
    where: {
      id: { [Op.in]: assignee_ids },
      is_active: true,
    },
  });

  if (employees.length !== assignee_ids.length) {
    throw ApiError.badRequest('One or more assignees are invalid or deactivated');
  }

  // Validate manager scope
  await validateManagerScope(user.id, assignee_ids, user.role);

  // Validate project if provided
  if (project_id) {
    const project = await Project.findByPk(project_id);
    if (!project) throw ApiError.badRequest('Invalid project ID');
  }

  const transaction = await sequelize.transaction();

  try {
    const task = await Task.create(
      {
        title,
        description,
        project_id: project_id || null,
        priority: priority || 'MEDIUM',
        start_date: start_date || null,
        due_date: due_date || null,
        // The day this task belongs to (optional). Without it, the task stays
        // on the assignee's Today list until completed.
        task_date: task_date || null,
        estimated_minutes: estimated_minutes || null,
        created_by: user.id,
        is_archived: false,
      },
      { transaction }
    );

    const assigneeRecords = assignee_ids.map(empId => ({
      task_id: task.id,
      employee_id: empId,
      assigned_by: user.id,
      status: 'TODO',
    }));

    const createdAssignees = await TaskAssignee.bulkCreate(assigneeRecords, { transaction });

    // Record initial status history for each assignee
    const statusHistories = createdAssignees.map(a => ({
      task_assignee_id: a.id,
      old_status: 'NONE',
      new_status: 'TODO',
      changed_by: user.id,
      change_note: 'Initial assignment',
    }));
    await TaskStatusHistory.bulkCreate(statusHistories, { transaction });

    await logAudit({
      actor_user_id: user.id,
      action: 'CREATE_TASK',
      entity_type: 'TASK',
      entity_id: task.id,
      new_values: { title: task.title, assignee_ids },
      transaction,
    });

    await transaction.commit();

    // After commit only: a notification for work that was rolled back would lie.
    await require('./notification-events.service').taskAssigned({
      actor: user,
      task,
      employeeIds: assignee_ids,
    });

    return await getTaskById(task.id, user);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

const listTasks = async (user, query = {}) => {
  const { status, priority, project_id, search, overdue } = query;
  const where = { is_archived: false };
  let eligible = [];

  if (priority) where.priority = priority;
  if (project_id) where.project_id = project_id;
  if (search) {
    where[Op.or] = [
      { title: { [Op.like]: `%${search}%` } },
      { description: { [Op.like]: `%${search}%` } },
    ];
  }
  if (overdue === 'true') {
    const d = new Date();
    const localDate = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    where.due_date = { [Op.lt]: localDate };
  }

  // A follow-up is the manager's reminder, so only a manager or an admin sees
  // it. An employee never does: it is not shown on their pages.
  const followupInclude =
    user.role === 'MANAGER' || user.role === 'ADMIN'
      ? [{ model: TaskFollowup, as: 'followup', attributes: ['id', 'due_date', 'note', 'status', 'notified_at', 'completed_at', 'set_by'] }]
      : [];

  const include = [
    { model: Project, as: 'project', attributes: ['id', 'name'] },
    { model: User, as: 'creator', attributes: ['id', 'first_name', 'last_name', 'email'] },
    {
      model: TaskAssignee,
      as: 'assignees',
      include: [
        {
          model: User,
          as: 'employee',
          attributes: ['id', 'first_name', 'last_name', 'email'],
          include: [{ model: Department, as: 'department', attributes: ['id', 'name'] }],
        },
      ],
    },
    {
      model: TaskComment,
      as: 'comments',
      include: [{ model: User, as: 'author', attributes: ['id', 'first_name', 'last_name', 'email'] }],
    },
    ...followupInclude,
  ];

  if (user.role === 'ADMIN') {
    eligible = await Task.findAll({ where, include, order: [['createdAt', 'DESC']] });
  } else if (user.role === 'MANAGER') {
    // Managers see tasks they created or tasks assigned to employees in their scope
    const teamMembers = await ManagerEmployeeAccess.findAll({
      where: { manager_id: user.id },
      attributes: ['employee_id'],
    });
    const teamIds = teamMembers.map(t => t.employee_id);

    const tasks = await Task.findAll({ where, include, order: [['createdAt', 'DESC']] });
    eligible = tasks.filter(t => t.created_by === user.id || t.assignees.some(a => teamIds.includes(a.employee_id)));
  } else {
    // Employee: returns tasks assigned to them
    const tasks = await Task.findAll({ where, include, order: [['createdAt', 'DESC']] });
    eligible = tasks.filter(t => t.assignees.some(a => a.employee_id === user.id));
  }

  // "Follow-ups due": this manager's own follow-ups whose date has arrived and
  // that are still waiting to be marked done. An admin sees everyone's.
  if (query.followup === 'due') {
    const today = clock.companyToday();
    eligible = eligible.filter((t) => {
      const f = t.followup;
      if (!f || f.status === 'DONE') return false;
      if (user.role !== 'ADMIN' && f.set_by !== user.id) return false;
      return String(f.due_date).slice(0, 10) <= today;
    });
  }

  // A per-task summary of individual assignee progress. The task has no single
  // status: the summary is counts, never one status standing for everyone.
  const summarise = (t) => {
    const list = (t.assignees || []).map((a) => a.status);
    const counts = { total: list.length, completed: 0, in_progress: 0, todo: 0, on_hold: 0, missed: 0, cancelled: 0 };
    list.forEach((s) => {
      if (s === 'COMPLETED') counts.completed++;
      else if (s === 'IN_PROGRESS') counts.in_progress++;
      else if (s === 'ON_HOLD') counts.on_hold++;
      else if (s === 'MISSED') counts.missed++;
      else if (s === 'CANCELLED') counts.cancelled++;
      else counts.todo++;
    });
    const open = counts.total - counts.cancelled;
    counts.percent = open ? Math.round((counts.completed / open) * 100) : 0;
    return counts;
  };

  // Optional paging. Without `page`, the response stays a plain array so older
  // callers (and a manager's task list) keep working unchanged.
  if (query.page === undefined && query.limit === undefined) return eligible;

  const sort = ['title', 'priority', 'date', 'progress'].includes(query.sort) ? query.sort : 'date';
  const dir = query.dir === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const PRIORITY_RANK = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  const key = (t) => {
    if (sort === 'title') return String(t.title || '').toLowerCase();
    if (sort === 'priority') return PRIORITY_RANK[t.priority] ?? 9;
    if (sort === 'progress') return summarise(t).percent;
    return t.task_date || t.due_date || '9999-12-31';
  };
  const sorted = [...eligible].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    const cmp = typeof ka === 'number' && typeof kb === 'number' ? ka - kb : String(ka).localeCompare(String(kb));
    return dir === 'desc' ? -cmp : cmp;
  });

  const total = sorted.length;
  const start = (page - 1) * limit;
  return {
    items: sorted.slice(start, start + limit).map((t) => ({ ...t.toJSON(), progress: summarise(t) })),
    page,
    limit,
    total,
    total_pages: Math.max(1, Math.ceil(total / limit)),
  };
};

const getMyTasks = async (userId, query = {}) => {
  const { status, search, scope } = query;
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const sort = ['title', 'status', 'due', 'source', 'assigned_by'].includes(query.sort) ? query.sort : 'due';
  const dir = query.dir === 'desc' ? 'desc' : 'asc';

  const OPEN = ['TODO', 'IN_PROGRESS', 'ON_HOLD', 'MISSED'];
  const assigneeWhere = { employee_id: userId };

  // Scope decides which statuses are included:
  //   open    (default) active work: everything except COMPLETED and CANCELLED
  //   closed  completed and cancelled only — the history
  //   all     everything
  // An explicit `status` wins over the scope.
  if (status && status !== 'ALL') {
    assigneeWhere.status = status;
  } else if (scope === 'closed') {
    assigneeWhere.status = { [Op.in]: ['COMPLETED', 'CANCELLED'] };
  } else if (scope !== 'all') {
    assigneeWhere.status = { [Op.in]: OPEN };
  }

  const assignments = await TaskAssignee.findAll({
    where: assigneeWhere,
    include: [
      {
        model: Task,
        as: 'task',
        where: { is_archived: false },
        include: [
          { model: Project, as: 'project', attributes: ['id', 'name'] },
          { model: User, as: 'creator', attributes: ['id', 'first_name', 'last_name', 'email'] },
          { model: TaskAttachment, as: 'attachments' },
          {
            model: TaskComment,
            as: 'comments',
            include: [{ model: User, as: 'author', attributes: ['id', 'first_name', 'last_name'] }],
          },
          // Nested inside the task: TaskTemplate belongs to Task, not TaskAssignee.
          {
            model: require('../models').TaskTemplate,
            as: 'template',
            attributes: ['id', 'frequency'],
            required: false,
          },
        ],
      },
      {
        model: TaskStatusHistory,
        as: 'statusHistories',
        include: [{ model: User, as: 'changer', attributes: ['id', 'first_name', 'last_name'] }],
        order: [['createdAt', 'DESC']],
      },
    ],
    order: [['createdAt', 'DESC']],
  });

  // Sort in memory rather than in SQL: the sortable fields live partly on the
  // task (title, due) and partly on the assignment (status, source), and the
  // per-user set is small. Pagination still happens here, after the sort.
  const rank = { MISSED: 0, TODO: 1, IN_PROGRESS: 2, ON_HOLD: 3, COMPLETED: 4, CANCELLED: 5 };
  const key = (a) => {
    const t = a.task || {};
    const src = t.reassigned_from ? 'reassigned' : t.task_type === 'RECURRING' || t.auto_generated ? 'recurring' : 'assigned';
    switch (sort) {
      case 'title': return String(t.title || '').toLowerCase();
      case 'status': return rank[a.status] ?? 9;
      case 'source': return src;
      case 'assigned_by': return String(a.assigner?.first_name || '').toLowerCase();
      case 'due':
      default: return t.due_date || t.task_date || '9999-12-31';
    }
  };

  let rows = assignments;
  if (search && String(search).trim()) {
    const q = String(search).trim().toLowerCase();
    rows = rows.filter((a) => {
      const t = a.task || {};
      return (
        String(t.title || '').toLowerCase().includes(q) ||
        String(t.description || '').toLowerCase().includes(q) ||
        String(t.project?.name || '').toLowerCase().includes(q)
      );
    });
  }

  rows = [...rows].sort((x, y) => {
    const kx = key(x);
    const ky = key(y);
    const cmp = typeof kx === 'number' && typeof ky === 'number' ? kx - ky : String(kx).localeCompare(String(ky));
    return dir === 'desc' ? -cmp : cmp;
  });

  const total = rows.length;
  const start = (page - 1) * limit;
  const pageRows = rows.slice(start, start + limit);

  return {
    items: pageRows.map(a => ({
      assignment_id: a.id,
      assignment_status: a.status,
      assigned_at: a.assigned_at,
      // The person who made THIS assignment. Usually the same as task.creator,
      // but not when someone else added this employee later.
      assigned_by: a.assigner,
      completed_at: a.completed_at,
      task: a.task,
      status_histories: a.statusHistories,
    })),
    page,
    limit,
    total,
    total_pages: Math.max(1, Math.ceil(total / limit)),
  };
};

// Today's tasks for one person, split by where they came from.
// Used by the login popup and the Today tab. Read-only.
const getMyToday = async (userId, now = new Date()) => {
  const clock = require('../utils/clock');
  const { TaskTemplate } = require('../models');
  const { Attendance } = require('../models');
  const { Op } = require('sequelize');
  const today = clock.companyToday(now);

  const CLOSED = ['COMPLETED', 'CANCELLED'];

  const rows = await TaskAssignee.findAll({
    where: { employee_id: userId },
    include: [
      {
        model: Task,
        as: 'task',
        required: true,
        where: {
          is_archived: false,
          // Recurring copies belong to exactly one day; assigned tasks belong to
          // a window of days (or no day at all) and stay until they are closed.
          [Op.or]: [
            { task_date: today },
            { task_type: 'ONE_OFF', task_date: null },
            { task_type: 'ADDITIONAL', task_date: null },
          ],
        },
        attributes: ['id', 'title', 'description', 'task_date', 'start_date', 'due_date', 'start_time', 'end_time', 'task_type', 'auto_generated', 'reassigned_from', 'priority'],
        include: [
          { model: User, as: 'creator', attributes: ['id', 'first_name', 'last_name'] },
          { model: TaskTemplate, as: 'template', attributes: ['id', 'frequency'], required: false },
        ],
      },
      { model: User, as: 'assigner', attributes: ['id', 'first_name', 'last_name'] },
    ],
  });

  const tasks = rows
    .filter((a) => {
      const t = a.task;
      const recurring = t.task_type === 'RECURRING' || t.auto_generated;
      if (recurring) return t.task_date === today; // dated by the generator
      // Assigned: a task the person completed TODAY stays in the list, so the
      // row they just ticked does not vanish under the cursor (and can be
      // changed again). Anything completed on an earlier day is history.
      if (a.status === 'CANCELLED') return false;
      if (a.status === 'COMPLETED') {
        const doneOn = a.completed_at ? clock.localDateStr(new Date(a.completed_at)) : null;
        return doneOn === today;
      }
      if (t.start_date && t.start_date > today) return false;
      return true;
    })
    .map((a) => {
      const t = a.task;
      const recurring = t.task_type === 'RECURRING' || t.auto_generated;
      const overdue = Boolean(t.due_date && t.due_date < today);
      return {
        assignment_id: a.id,
        task_id: t.id,
        title: t.title,
        description: t.description,
        task_date: t.task_date,
        due_date: t.due_date,
        start_time: t.start_time,
        end_time: t.end_time,
        priority: t.priority,
        status: a.status,
        source: t.reassigned_from ? 'reassigned' : recurring ? 'recurring' : 'assigned',
        frequency: t.template?.frequency || null,
        assigned_by: a.assigner ? `${a.assigner.first_name} ${a.assigner.last_name}` : null,
        created_by: t.creator ? `${t.creator.first_name} ${t.creator.last_name}` : null,
        // overdue: past its due date and still open. missed: the 23:10 job flagged it.
        overdue,
        missed: a.status === 'MISSED',
      };
    })
    .sort((a, b) => String(a.start_time || '99:99').localeCompare(String(b.start_time || '99:99')));

  const countable = tasks.filter((t) => t.status !== 'CANCELLED');
  const done = countable.filter((t) => t.status === 'COMPLETED').length;

  // "Marked" must mean present, not merely "a row exists": an absence (set by an
  // admin or by the cutoff) is also a row, and used to show as "Attendance marked".
  // The same rule as the top-bar button decides whether marking is still open.
  const attendance = await Attendance.findOne({ where: { employee_id: userId, date: today }, attributes: ['source', 'cutoff_auto', 'absence_reason'] });
  const present = isPresentRow(attendance);
  const attendanceClosed = !present && (isStickyAbsence(attendance) || isPastCutoff(clock.companyParts(now)));

  return {
    date: today,
    recurring: tasks.filter((t) => t.source === 'recurring'),
    assigned: tasks.filter((t) => t.source !== 'recurring'),
    progress: { done, total: countable.length },
    attendance_marked: present,
    attendance_closed: attendanceClosed,
    attendance_label: attendanceClosed
      ? isStickyAbsence(attendance)
        ? attendance.absence_reason === 'ADMIN'
          ? 'Absent · set by admin'
          : 'Absent · admin only'
        : `Marking closed (${CUTOFF_HOUR}:${String(CUTOFF_MINUTE).padStart(2, '0')})`
      : null,
  };
};

const getTaskById = async (id, user) => {
  const task = await Task.findByPk(id, {
    include: [
      { model: Project, as: 'project', attributes: ['id', 'name', 'status'] },
      { model: User, as: 'creator', attributes: ['id', 'first_name', 'last_name', 'email'] },
      {
        model: TaskAssignee,
        as: 'assignees',
        include: [
          {
            model: User,
            as: 'employee',
            attributes: ['id', 'first_name', 'last_name', 'email'],
            include: [{ model: Department, as: 'department', attributes: ['id', 'name'] }],
          },
          {
            model: TaskStatusHistory,
            as: 'statusHistories',
            include: [{ model: User, as: 'changer', attributes: ['id', 'first_name', 'last_name'] }],
          },
        ],
      },
      {
        model: TaskComment,
        as: 'comments',
        include: [{ model: User, as: 'author', attributes: ['id', 'first_name', 'last_name', 'email'] }],
      },
      { model: TaskAttachment, as: 'attachments' },
    ],
  });

  if (!task) throw ApiError.notFound('Task not found');

  // Verify access permission
  if (user.role === 'EMPLOYEE') {
    const isAssigned = task.assignees.some(a => a.employee_id === user.id);
    if (!isAssigned) throw ApiError.forbidden('You do not have access to this task');
  } else if (user.role === 'MANAGER') {
    if (task.created_by !== user.id) {
      const team = await ManagerEmployeeAccess.findAll({
        where: { manager_id: user.id },
        attributes: ['employee_id'],
      });
      const teamIds = team.map(t => t.employee_id);
      const hasTeamAssignee = task.assignees.some(a => teamIds.includes(a.employee_id));
      if (!hasTeamAssignee) throw ApiError.forbidden('You do not have access to this task');
    }
  }

  // The follow-up is the manager's reminder. Attached here, after the access
  // check, for a manager or an admin only. An employee opening the same task
  // is never shown it.
  if (user.role === 'MANAGER' || user.role === 'ADMIN') {
    task.setDataValue('followup', await require('./followup.service').forTask(task.id));
  }

  return task;
};

const updateTask = async (id, data, user) => {
  const task = await Task.findByPk(id);
  if (!task) throw ApiError.notFound('Task not found');

  if (user.role !== 'ADMIN' && task.created_by !== user.id) {
    throw ApiError.forbidden('Only task creator or admin can update task details');
  }

  const old_values = task.toJSON();
  await task.update(data);

  await logAudit({
    actor_user_id: user.id,
    action: 'UPDATE_TASK',
    entity_type: 'TASK',
    entity_id: task.id,
    old_values,
    new_values: task.toJSON(),
  });

  return await getTaskById(id, user);
};

const addAssignees = async (taskId, employeeIds, user) => {
  const task = await Task.findByPk(taskId);
  if (!task) throw ApiError.notFound('Task not found');

  if (user.role !== 'ADMIN' && task.created_by !== user.id) {
    throw ApiError.forbidden('Only task creator or admin can add assignees');
  }

  await validateManagerScope(user.id, employeeIds, user.role);

  const existingAssignees = await TaskAssignee.findAll({
    where: { task_id: taskId, employee_id: { [Op.in]: employeeIds } },
  });

  const existingEmpIds = existingAssignees.map(a => a.employee_id);
  const newEmpIds = employeeIds.filter(id => !existingEmpIds.includes(id));

  if (newEmpIds.length === 0) {
    return await getTaskById(taskId, user);
  }

  const transaction = await sequelize.transaction();
  try {
    const records = newEmpIds.map(empId => ({
      task_id: taskId,
      employee_id: empId,
      assigned_by: user.id,
      status: 'TODO',
    }));

    const created = await TaskAssignee.bulkCreate(records, { transaction });
    const histories = created.map(a => ({
      task_assignee_id: a.id,
      old_status: 'NONE',
      new_status: 'TODO',
      changed_by: user.id,
      change_note: 'Added assignee',
    }));
    await TaskStatusHistory.bulkCreate(histories, { transaction });

    await logAudit({
      actor_user_id: user.id,
      action: 'ADD_TASK_ASSIGNEES',
      entity_type: 'TASK',
      entity_id: taskId,
      new_values: { added_employee_ids: newEmpIds },
      transaction,
    });

    await transaction.commit();

    await require('./notification-events.service').taskAssigned({
      actor: user,
      task,
      employeeIds: newEmpIds,
    });

    return await getTaskById(taskId, user);
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
};

const removeAssignee = async (taskId, assigneeId, user) => {
  const task = await Task.findByPk(taskId);
  if (!task) throw ApiError.notFound('Task not found');

  if (user.role !== 'ADMIN' && task.created_by !== user.id) {
    throw ApiError.forbidden('Only task creator or admin can remove assignees');
  }

  const assignee = await TaskAssignee.findOne({
    where: { id: assigneeId, task_id: taskId },
  });
  if (!assignee) throw ApiError.notFound('Assignee record not found');

  await assignee.destroy();

  await logAudit({
    actor_user_id: user.id,
    action: 'REMOVE_TASK_ASSIGNEE',
    entity_type: 'TASK_ASSIGNEE',
    entity_id: assigneeId,
  });

  return { success: true, message: 'Assignee removed' };
};

// ── Who may change an assignment's status ─────────────────────────────────────
//
// A pure rule, given the facts, so it can be tested without a database.
//   allowed  true | false
//   reason   when refused, which rule refused
//     not_assigned   an employee tried to change someone else's assignment
//     outside_team   a manager tried to change the status of someone who is not
//                    in their team, on a task they did not create
//
// Who may:
//   admin              anyone
//   the assigned person   their own assignment, whatever their role
//   manager            someone in their team, OR anyone on a task they created
const mayChangeStatus = ({ role, userId, assigneeEmployeeId, taskCreatorId, inTeam }) => {
  if (role === 'ADMIN') return { allowed: true };
  // Your own assignment is yours to update, whatever your role.
  if (assigneeEmployeeId === userId) return { allowed: true };
  if (role === 'EMPLOYEE') return { allowed: false, reason: 'not_assigned' };
  if (role === 'MANAGER') {
    if (taskCreatorId === userId) return { allowed: true };
    if (inTeam === true) return { allowed: true };
  }
  // A manager outside the team who did not create the task, or a role the rule
  // does not know.
  return { allowed: false, reason: 'outside_team' };
};

const updateAssignmentStatus = async (assigneeId, newStatus, note, user) => {
  const assignee = await TaskAssignee.findByPk(assigneeId, {
    include: [{ model: Task, as: 'task' }],
  });
  if (!assignee) throw ApiError.notFound('Task assignment not found');

  // Who may change a status: the assigned person, a manager whose team the
  // person is in or who created the task, or an admin. Everyone else is refused.
  // (Until now only the employee case was checked, so a manager could change the
  // status of any assignment in the company.)
  const verdict = mayChangeStatus({
    role: user.role,
    userId: user.id,
    assigneeEmployeeId: assignee.employee_id,
    taskCreatorId: assignee.task.created_by,
    // Only asked when it can matter: a manager who is not the assigned person
    // and did not create the task.
    inTeam:
      user.role === 'MANAGER' && assignee.task.created_by !== user.id
        ? Boolean(await ManagerEmployeeAccess.findOne({ where: { manager_id: user.id, employee_id: assignee.employee_id } }))
        : false,
  });
  if (!verdict.allowed) {
    throw ApiError.forbidden(
      verdict.reason === 'not_assigned'
        ? 'You can only update your own task assignment progress'
        : 'You can change the status of your own team members, or on a task you created.'
    );
  }

  const oldStatus = assignee.status;
  if (oldStatus === newStatus) {
    return assignee;
  }

  const transaction = await sequelize.transaction();
  try {
    assignee.status = newStatus;
    if (newStatus === 'COMPLETED') {
      assignee.completed_at = new Date();
    } else {
      assignee.completed_at = null;
    }
    await assignee.save({ transaction });

    await TaskStatusHistory.create(
      {
        task_assignee_id: assignee.id,
        old_status: oldStatus,
        new_status: newStatus,
        changed_by: user.id,
        change_note: note || `Status updated to ${newStatus}`,
      },
      { transaction }
    );

    await logAudit({
      actor_user_id: user.id,
      action: 'UPDATE_TASK_ASSIGNMENT_STATUS',
      entity_type: 'TASK_ASSIGNEE',
      entity_id: assignee.id,
      old_values: { status: oldStatus },
      new_values: { status: newStatus },
      transaction,
    });

    // If this finished the task, its follow-up is done too (rule 2.4). It joins
    // this transaction, so the two are one change.
    await require('./followup.service').closeIfTaskFinished(assignee.task_id, { transaction });

    await transaction.commit();

    await require('./notification-events.service').taskStatusChanged({
      actor: user,
      assignee,
      task: assignee.task,
      oldStatus,
      newStatus,
    });

    return assignee;
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
};

const addComment = async (taskId, commentText, assigneeId, user) => {
  const task = await getTaskById(taskId, user); // verifies permission

  const comment = await TaskComment.create({
    task_id: taskId,
    task_assignee_id: assigneeId || null,
    user_id: user.id,
    comment: commentText,
  });

  await logAudit({
    actor_user_id: user.id,
    action: 'ADD_TASK_COMMENT',
    entity_type: 'TASK_COMMENT',
    entity_id: comment.id,
  });

  // Tell the other side about the comment (never blocks the comment itself).
  require('./notification-events.service').taskCommentAdded({
    actor: user,
    task,
    commentText,
    assigneeIds: (task.assignees || []).map((a) => a.employee_id),
  });

  return await TaskComment.findByPk(comment.id, {
    include: [{ model: User, as: 'author', attributes: ['id', 'first_name', 'last_name', 'email'] }],
  });
};

module.exports = {
  // pure rule, for tests
  mayChangeStatus,
  createTask,
  listTasks,
  getMyTasks,
  getMyToday,
  getTaskById,
  updateTask,
  addAssignees,
  removeAssignee,
  updateAssignmentStatus,
  addComment,
};
