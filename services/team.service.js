// Teams: which employees belong to which manager.
//
// The rules (agreed with the product owner):
//   - Each employee has exactly ONE manager, or none until an admin sets one.
//     The database enforces this (migration 015, unique on employee_id).
//   - Only employees can be in a team. Managers and admins never.
//   - A manager cannot have themselves in their own team.
//   - Only active people can be added.
//   - Adding someone who already has a manager MOVES them. The admin is told
//     who will move before saving, and who moved afterwards.
//   - When a manager is deactivated, or stops being a manager, their people are
//     detached: they now have no manager, which the admin is told about.
//   - When an employee stops being an employee, their link is removed.
//   - Deactivating an EMPLOYEE keeps their link, so re-activating restores it.
//
// The decisions are pure functions that are given the facts, so they can be unit
// tested without a database. The functions at the bottom read and write.

const { Op } = require('sequelize');
const ApiError = require('../utils/ApiError');
const { User, Department, ManagerEmployeeAccess, sequelize } = require('../models');
const { logAudit } = require('./audit.service');

// ── Pure rules ────────────────────────────────────────────────────────────────

// Who is allowed to have a team.
const canLeadTeam = (user) => Boolean(user) && user.role === 'MANAGER';

// Who is allowed to be in a team.
const canBeInTeam = (person) => Boolean(person) && person.role === 'EMPLOYEE' && person.is_active === true;

// Whether a manager's team may be set to a list of people.
//   allowed        the list can be saved
//   problems       [{ id, reason }], every person who cannot be added
//   reason: 'not_employee' | 'inactive' | 'self' | 'not_found'
const checkTeam = (manager, people) => {
  const problems = [];
  const seen = new Set();
  for (const person of people) {
    if (!person) continue;
    if (seen.has(person.id)) continue; // the same person twice in one list is one person
    seen.add(person.id);
    if (manager && person.id === manager.id) problems.push({ id: person.id, reason: 'self' });
    else if (person.role !== 'EMPLOYEE') problems.push({ id: person.id, reason: 'not_employee' });
    else if (person.is_active !== true) problems.push({ id: person.id, reason: 'inactive' });
  }
  return { allowed: problems.length === 0, problems };
};

// A person was in the request but does not exist.
const notFound = (id) => ({ id, reason: 'not_found' });

// Out of the people being added, who already belongs to another manager.
// `current` is [{ employee_id, manager_id }] for the people being added.
const whoMoves = (current, managerId) =>
  current.filter((c) => c.manager_id !== managerId).map((c) => ({ employee_id: c.employee_id, from_manager_id: c.manager_id }));

// A manager's team is being replaced. Who is leaving it?
//   leaving = people in the old team who are not in the new one
const whoLeaves = (oldTeamIds, newTeamIds) => {
  const keep = new Set(newTeamIds);
  return oldTeamIds.filter((id) => !keep.has(id));
};

// What should happen to someone's team when their account changes.
//   detach   remove every link from this manager: their people lose their manager
//   keep     nothing to do
//   unlink   this person was in a team and no longer can be: remove their link
const onAccountChange = ({ before, after }) => {
  const wasManager = before.role === 'MANAGER';
  const isManager = after.role === 'MANAGER';
  const wasActive = before.is_active !== false;
  const isActive = after.is_active !== false;

  if (!wasManager || !wasActive) {
    // Was not leading a team. If they were in one and now cannot be, unlink them.
    if (before.role === 'EMPLOYEE' && wasActive && !(after.role === 'EMPLOYEE')) return { action: 'unlink' };
    return { action: 'keep' };
  }
  // Was an active manager.
  if (isManager && isActive) return { action: 'keep' };
  return { action: 'detach' };
};

const describeProblem = (p) => {
  switch (p.reason) {
    case 'self':
      return 'A manager cannot be in their own team.';
    case 'not_employee':
      return 'Only employees can be in a team.';
    case 'inactive':
      return 'A deactivated person cannot be added to a team.';
    case 'not_found':
      return 'One of the people chosen does not exist.';
    default:
      return 'This person cannot be added to the team.';
  }
};

// ── Reading ───────────────────────────────────────────────────────────────────

const teamIdsOf = async (managerId, transaction) => {
  const rows = await ManagerEmployeeAccess.findAll({
    where: { manager_id: managerId },
    attributes: ['employee_id'],
    transaction,
  });
  return rows.map((r) => r.employee_id);
};

// For each of these people, who their manager is: { employeeId: managerId }.
// Someone with no entry has no manager.
const managerMapFor = async (employeeIds, transaction) => {
  if (!employeeIds.length) return {};
  const rows = await ManagerEmployeeAccess.findAll({
    where: { employee_id: { [Op.in]: employeeIds } },
    attributes: ['employee_id', 'manager_id'],
    transaction,
  });
  return Object.fromEntries(rows.map((r) => [r.employee_id, r.manager_id]));
};

const getManagerTeam = async (managerId) => {
  const manager = await User.findByPk(managerId, {
    include: [
      {
        model: User,
        as: 'managedEmployees',
        attributes: { exclude: ['password_hash'] },
        include: [{ model: Department, as: 'department', attributes: ['id', 'name'] }],
      },
    ],
  });

  if (!manager) throw ApiError.notFound('Manager not found');
  return manager.managedEmployees || [];
};

// ── Setting a team ────────────────────────────────────────────────────────────

// Given the manager and the people that were found, list everything wrong with
// saving this team. Pure: no database. Throws the error the caller should show.
//   notFound  an id in the list that matched nobody
//   plus everything checkTeam finds
const problemsWith = (manager, wanted, people) => {
  const foundIds = new Set(people.map((p) => p.id));
  const problems = wanted.filter((id) => !foundIds.has(id)).map(notFound);
  problems.push(...checkTeam(manager, people).problems);
  return problems;
};

// Refuse the whole list, so a team is never half-changed by a bad request.
const refuseTeam = (problems) => {
  const shown = problems.slice(0, 3).map(describeProblem).join(' ');
  const more = problems.length > 3 ? ` (and ${problems.length - 3} more)` : '';
  throw ApiError.badRequest(`The team was not saved. ${shown}${more}`, problems);
};

// Replaces the manager's team with exactly these people.
// Returns { team, moved, left }:
//   moved  [{ id, name, from_manager_id, from_manager_name }] people taken from another manager
//   left   [{ id, name }] people removed from this manager's team
//
// Everything is read and written inside ONE transaction, including the checks:
// is this a manager, are these active employees. If the checks were made
// outside it, a person could be deactivated between the check and the save,
// and the team would end up holding someone who should not be in it.
const setManagerTeam = async (managerId, employeeIds, actorId) => {
  // The same person twice in the list is one person. An empty list empties the team.
  const wanted = [...new Set((employeeIds || []).filter(Boolean))];

  const transaction = await sequelize.transaction();
  try {
    const manager = await User.findByPk(managerId, { attributes: ['id', 'first_name', 'last_name', 'role'], transaction });
    if (!manager) throw ApiError.notFound('Manager not found');
    if (!canLeadTeam(manager)) {
      throw ApiError.badRequest('Only a manager can have a team. Change the person\'s role to Manager first.');
    }

    const people = wanted.length
      ? await User.findAll({ where: { id: { [Op.in]: wanted } }, attributes: ['id', 'first_name', 'last_name', 'role', 'is_active'], transaction })
      : [];
    const problems = problemsWith(manager, wanted, people);
    if (problems.length > 0) refuseTeam(problems);

    const oldTeamIds = await teamIdsOf(managerId, transaction);
    const current = await managerMapFor(wanted, transaction);

    // 1. This manager's old team goes.
    await ManagerEmployeeAccess.destroy({ where: { manager_id: managerId }, transaction });
    // 2. Anyone arriving from another manager leaves that manager first, or the
    //    one-manager rule would refuse the insert.
    const moving = wanted.filter((id) => current[id] && current[id] !== managerId);
    if (moving.length) {
      await ManagerEmployeeAccess.destroy({ where: { employee_id: { [Op.in]: moving } }, transaction });
    }
    // 3. The new team.
    if (wanted.length) {
      await ManagerEmployeeAccess.bulkCreate(
        wanted.map((employee_id) => ({ manager_id: managerId, employee_id })),
        { transaction }
      );
    }

    const left = whoLeaves(oldTeamIds, wanted);

    // Names for the report and the audit log. The people already read will do
    // for those who moved; the rest are fetched.
    const nameOf = Object.fromEntries(people.map((p) => [p.id, `${p.first_name} ${p.last_name}`]));
    const otherManagerIds = [...new Set(moving.map((id) => current[id]))];
    const stillNeeded = [...left.filter((id) => !nameOf[id]), ...otherManagerIds];
    if (stillNeeded.length) {
      const more = await User.findAll({ where: { id: { [Op.in]: stillNeeded } }, attributes: ['id', 'first_name', 'last_name'], transaction });
      more.forEach((p) => (nameOf[p.id] = `${p.first_name} ${p.last_name}`));
    }

    const report = {
      moved: moving.map((id) => ({ id, name: nameOf[id], from_manager_id: current[id], from_manager_name: nameOf[current[id]] })),
      left: left.map((id) => ({ id, name: nameOf[id] })),
    };

    await logAudit({
      actor_user_id: actorId,
      action: 'SET_MANAGER_TEAM',
      entity_type: 'MANAGER_TEAM',
      entity_id: managerId,
      old_values: { employee_ids: oldTeamIds },
      new_values: {
        employee_ids: wanted,
        moved_from_other_managers: report.moved.map((m) => ({ employee_id: m.id, from_manager_id: m.from_manager_id })),
        removed: report.left.map((l) => l.id),
      },
      transaction,
    });

    await transaction.commit();
    return { team: await getManagerTeam(managerId), ...report };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

// What saving this list would do, without saving it. For the admin to see who
// would move before confirming.
const previewTeam = async (managerId, employeeIds) => {
  const manager = await User.findByPk(managerId, { attributes: ['id', 'role'] });
  if (!manager) throw ApiError.notFound('Manager not found');
  const wanted = [...new Set((employeeIds || []).filter(Boolean))];
  const people = wanted.length ? await User.findAll({ where: { id: { [Op.in]: wanted } }, attributes: ['id', 'first_name', 'last_name', 'role', 'is_active'] }) : [];
  const problems = wanted.filter((id) => !people.some((p) => p.id === id)).map(notFound);
  problems.push(...checkTeam(manager, people).problems);

  const [oldTeamIds, current] = await Promise.all([teamIdsOf(managerId), managerMapFor(wanted)]);
  const moving = wanted.filter((id) => current[id] && current[id] !== managerId);
  const otherIds = [...new Set(moving.map((id) => current[id]))];
  const others = otherIds.length ? await User.findAll({ where: { id: { [Op.in]: otherIds } }, attributes: ['id', 'first_name', 'last_name'] }) : [];
  const otherName = Object.fromEntries(others.map((m) => [m.id, `${m.first_name} ${m.last_name}`]));
  const nameOf = Object.fromEntries(people.map((p) => [p.id, `${p.first_name} ${p.last_name}`]));

  return {
    allowed: problems.length === 0,
    problems: problems.map((p) => ({ ...p, message: describeProblem(p) })),
    team_size: wanted.length,
    would_move: moving.map((id) => ({ id, name: nameOf[id], from_manager_id: current[id], from_manager_name: otherName[current[id]] })),
    would_leave: whoLeaves(oldTeamIds, wanted).length,
  };
};

// ── When an account changes ───────────────────────────────────────────────────

// Applies the one-manager rules after someone's role or active flag changed.
// Returns { action, detached, unlinked } for the admin to be told:
//   detached  [{ id, name }] people who have just lost their manager
//   unlinked  true when this person was removed from a manager's team
//
// Pass the transaction the account change is in, so the two are one change: the
// team can never disagree with the account.
const afterAccountChange = async ({ before, after }, actorId, { transaction: given } = {}) => {
  const action = onAccountChange({ before, after });
  if (action.action === 'keep') return { action: 'keep', detached: [], unlinked: false };

  const run = async (transaction) => {
    if (action.action === 'unlink') {
      await ManagerEmployeeAccess.destroy({ where: { employee_id: after.id }, transaction });
      await logAudit({
        actor_user_id: actorId,
        action: 'UNLINK_TEAM_MEMBER',
        entity_type: 'MANAGER_TEAM',
        entity_id: after.id,
        new_values: { reason: 'no longer an employee' },
        transaction,
      });
      return { action: 'unlink', detached: [], unlinked: true };
    }

    // detach
    const links = await ManagerEmployeeAccess.findAll({ where: { manager_id: after.id }, attributes: ['employee_id'], transaction });
    const ids = links.map((l) => l.employee_id);
    let detached = [];
    if (ids.length) {
      const people = await User.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'first_name', 'last_name'], transaction });
      detached = people.map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}` }));
      await ManagerEmployeeAccess.destroy({ where: { manager_id: after.id }, transaction });
    }
    // The true cause, for the audit log. Deactivation counts first: an account
    // can lose its role and its access in one edit, and the deactivation is
    // what stopped this person working.
    const reason = after.is_active === false ? 'manager deactivated' : 'no longer a manager';
    await logAudit({
      actor_user_id: actorId,
      action: 'EMPLOYEE_DETACHED',
      entity_type: 'MANAGER_TEAM',
      entity_id: after.id,
      new_values: { reason, employee_ids: ids },
      transaction,
    });
    return { action: 'detach', detached, unlinked: false };
  };

  if (given) return run(given);

  const transaction = await sequelize.transaction();
  try {
    const result = await run(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

// ── Who has no manager ────────────────────────────────────────────────────────

// Active employees with no manager. They cannot be given work by any manager.
const withoutManager = async () => {
  const rows = await User.findAll({
    where: {
      role: 'EMPLOYEE',
      is_active: true,
      id: { [Op.notIn]: sequelize.literal('(SELECT employee_id FROM manager_employee_access)') },
    },
    attributes: ['id', 'first_name', 'last_name', 'email'],
    include: [{ model: Department, as: 'department', attributes: ['id', 'name'] }],
    order: [['first_name', 'ASC']],
  });
  return rows;
};

const countWithoutManager = async () => {
  const [result] = await sequelize.query(
    `SELECT count(*)::int AS n FROM users u
      WHERE u.role = 'EMPLOYEE' AND u.is_active = true
        AND NOT EXISTS (SELECT 1 FROM manager_employee_access a WHERE a.employee_id = u.id)`,
    { type: sequelize.QueryTypes.SELECT }
  );
  return result.n;
};

// Every user with their manager attached: { id, ..., manager: { id, name } | null }.
// For the Manager column on the Users page.
const listUsersWithManager = async (query = {}) => {
  const users = await listUsers(query);
  const ids = users.map((u) => u.id);
  const links = ids.length ? await ManagerEmployeeAccess.findAll({ where: { employee_id: { [Op.in]: ids } }, attributes: ['employee_id', 'manager_id'] }) : [];
  const managerIds = [...new Set(links.map((l) => l.manager_id))];
  const managers = managerIds.length ? await User.findAll({ where: { id: { [Op.in]: managerIds } }, attributes: ['id', 'first_name', 'last_name'] }) : [];
  const managerName = Object.fromEntries(managers.map((m) => [m.id, `${m.first_name} ${m.last_name}`]));
  const linkOf = Object.fromEntries(links.map((l) => [l.employee_id, l.manager_id]));

  return users.map((u) => {
    const json = u.toJSON();
    const managerId = linkOf[u.id] || null;
    return { ...json, manager: managerId ? { id: managerId, name: managerName[managerId] } : null };
  });
};

// The list of users, with its existing filters. Moved here from the top of the
// file so that listUsersWithManager can reuse it.
const listUsers = async ({ role, department_id, is_active, search, no_manager } = {}) => {
  const where = {};
  if (role) where.role = role;
  if (department_id) where.department_id = department_id;
  if (is_active !== undefined && is_active !== '') where.is_active = String(is_active) === 'true';
  if (search) {
    where[Op.or] = [
      { first_name: { [Op.like]: `%${search}%` } },
      { last_name: { [Op.like]: `%${search}%` } },
      { email: { [Op.like]: `%${search}%` } },
    ];
  }
  // "Without a manager": active employees who have no manager. The same people
  // the dashboard counts, so the number the admin clicks is the number they see.
  // (A manager or an admin having no manager is normal, so they are not listed.)
  if (String(no_manager) === 'true') {
    where.role = 'EMPLOYEE';
    where.is_active = true;
    where.id = { [Op.notIn]: sequelize.literal('(SELECT employee_id FROM manager_employee_access)') };
  }

  const users = await User.findAll({
    where,
    attributes: { exclude: ['password_hash'] },
    include: [{ model: Department, as: 'department', attributes: ['id', 'name'] }],
    order: [['first_name', 'ASC']],
  });

  return users;
};

module.exports = {
  // pure rules, for tests
  canLeadTeam,
  canBeInTeam,
  checkTeam,
  whoMoves,
  whoLeaves,
  onAccountChange,
  describeProblem,
  // reading
  teamIdsOf,
  managerMapFor,
  getManagerTeam,
  listUsers,
  listUsersWithManager,
  withoutManager,
  countWithoutManager,
  previewTeam,
  // writing
  setManagerTeam,
  afterAccountChange,
};
