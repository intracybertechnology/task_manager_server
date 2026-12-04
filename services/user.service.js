const bcrypt = require('bcryptjs');
const ApiError = require('../utils/ApiError');
const { User, Department, ManagerEmployeeAccess, sequelize } = require('../models');
const { logAudit } = require('./audit.service');
const team = require('./team.service');

// The user list, with its filters, now lives in the team service so that the
// Manager column and the "without a manager" filter sit beside the rules.
const listUsers = team.listUsersWithManager;

const getUserById = async (id) => {
  const user = await User.findByPk(id, {
    attributes: { exclude: ['password_hash'] },
    include: [
      { model: Department, as: 'department', attributes: ['id', 'name'] },
      { model: User, as: 'managedEmployees', attributes: ['id', 'first_name', 'last_name', 'email'] },
      { model: User, as: 'reportingManagers', attributes: ['id', 'first_name', 'last_name', 'email'] },
    ],
  });

  if (!user) {
    throw ApiError.notFound('User not found');
  }

  return user;
};

const createUser = async (data, actorId) => {
  const existing = await User.findOne({ where: { email: data.email.toLowerCase().trim() } });
  if (existing) {
    throw ApiError.badRequest('A user with this email already exists');
  }

  // A new person can only be placed in a department that is still active.
  if (data.department_id) {
    await assertDepartmentCanBeAssigned(data.department_id, 'a new user');
  }

  const password_hash = await bcrypt.hash(data.password, 10);
  const user = await User.create({
    first_name: data.first_name,
    last_name: data.last_name,
    email: data.email.toLowerCase().trim(),
    password_hash,
    role: data.role,
    department_id: data.department_id || null,
    is_active: true,
  });

  await logAudit({
    actor_user_id: actorId,
    action: 'CREATE_USER',
    entity_type: 'USER',
    entity_id: user.id,
    new_values: { email: user.email, role: user.role },
  });

  const created = user.toJSON();
  delete created.password_hash;
  return created;
};

// What an edit to an account did to that person's team. Told to the admin.
const teamEffect = (result) =>
  result && result.action !== 'keep'
    ? { action: result.action, detached: result.detached || [], unlinked: Boolean(result.unlinked) }
    : null;

const updateUser = async (id, data, actorId) => {
  // One transaction: the account and its team links change together or not at all.
  const transaction = await sequelize.transaction();
  try {
    const user = await User.findByPk(id, { transaction });
    if (!user) throw ApiError.notFound('User not found');

    const old_values = user.toJSON();
    delete old_values.password_hash;

    if (data.email && data.email.toLowerCase().trim() !== user.email) {
      const existing = await User.findOne({ where: { email: data.email.toLowerCase().trim() }, transaction });
      if (existing) throw ApiError.badRequest('Email is already in use');
      user.email = data.email.toLowerCase().trim();
    }

    if (data.first_name) user.first_name = data.first_name;
    if (data.last_name) user.last_name = data.last_name;
    if (data.role) user.role = data.role;

    // Only a CHANGE of department is checked. Someone already in a deactivated
    // department keeps it, and their account can still be edited; a deactivated
    // department just cannot be chosen again.
    if (data.department_id !== undefined && data.department_id !== user.department_id) {
      if (data.department_id) {
        await assertDepartmentCanBeAssigned(data.department_id, 'this user');
      }
      user.department_id = data.department_id;
    }
    if (data.is_active !== undefined) user.is_active = data.is_active;

    if (data.password) {
      user.password_hash = await bcrypt.hash(data.password, 10);
    }

    await user.save({ transaction });

    const new_values = user.toJSON();
    delete new_values.password_hash;

    // The team follows the account (one-manager rules): a manager who stops
    // being one loses their team; a person who stops being an employee leaves theirs.
    const teamChange = teamEffect(
      await team.afterAccountChange({ before: old_values, after: new_values }, actorId, { transaction })
    );

    await logAudit({
      actor_user_id: actorId,
      action: 'UPDATE_USER',
      entity_type: 'USER',
      entity_id: user.id,
      old_values,
      new_values: teamChange ? { ...new_values, team: teamChange } : new_values,
      transaction,
    });

    await transaction.commit();
    return { ...new_values, team: teamChange };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

const toggleUserStatus = async (id, actorId) => {
  const transaction = await sequelize.transaction();
  try {
    const user = await User.findByPk(id, { transaction });
    if (!user) throw ApiError.notFound('User not found');

    const before = user.toJSON();
    user.is_active = !user.is_active;
    await user.save({ transaction });

    // Deactivating a manager detaches their people: they now have no manager.
    const teamChange = teamEffect(await team.afterAccountChange({ before, after: user.toJSON() }, actorId, { transaction }));

    await logAudit({
      actor_user_id: actorId,
      action: user.is_active ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
      entity_type: 'USER',
      entity_id: user.id,
      new_values: teamChange ? { is_active: user.is_active, team: teamChange } : { is_active: user.is_active },
      transaction,
    });

    await transaction.commit();
    return { id: user.id, is_active: user.is_active, team: teamChange };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

const resetUserPassword = async (id, newPassword, actorId) => {
  const user = await User.findByPk(id);
  if (!user) throw ApiError.notFound('User not found');

  user.password_hash = await bcrypt.hash(newPassword, 10);
  await user.save();

  await logAudit({
    actor_user_id: actorId,
    action: 'RESET_PASSWORD',
    entity_type: 'USER',
    entity_id: user.id,
  });

  return { id: user.id };
};

// ── Departments ──────────────────────────────────────────────────────────────
// A department is deactivated, never deleted. Deleting one would silently take
// the department away from its people (ON DELETE SET NULL) and leave a recurring
// template pointing at nothing, because that link has no foreign key.
//
//   active     can be chosen for new users and new recurring templates
//   inactive   kept for history. Existing users and templates keep working;
//              it just cannot be chosen again.
//
// `includeInactive` is for the pages that manage departments or filter old
// records by one. Pages that pick a department for something new leave it off.

const listDepartments = async ({ includeInactive = false } = {}) => {
  return await Department.findAll({
    where: includeInactive ? {} : { is_active: true },
    include: [{ model: User, as: 'users', attributes: ['id', 'first_name', 'last_name', 'role'] }],
    order: [['name', 'ASC']],
  });
};

// A department with this name already exists. Checked before the write so the
// admin gets a message, not a database error about a unique index.
const assertDepartmentNameIsFree = async (name, exceptId = null) => {
  const existing = await Department.findOne({ where: { name } });
  if (existing && existing.id !== exceptId) {
    throw ApiError.badRequest(`A department named "${name}" already exists`);
  }
};

// True when the department can still be chosen. One place answers the question
// for everyone who assigns a department to something.
const assertDepartmentCanBeAssigned = async (departmentId, what = 'it') => {
  const dept = await Department.findByPk(departmentId);
  if (!dept) throw ApiError.badRequest('Invalid department ID');
  if (dept.is_active === false) {
    throw ApiError.badRequest(
      `The department "${dept.name}" is deactivated and cannot be chosen for ${what}. Reactivate ${what === 'it' ? 'the department' : 'it'} first.`
    );
  }
  return dept;
};

const createDepartment = async (data, actorId) => {
  await assertDepartmentNameIsFree(data.name);

  const dept = await Department.create({
    name: data.name,
    description: data.description || null,
    is_active: true,
  });
  await logAudit({
    actor_user_id: actorId,
    action: 'CREATE_DEPARTMENT',
    entity_type: 'DEPARTMENT',
    entity_id: dept.id,
    new_values: dept.toJSON(),
  });
  return dept;
};

const updateDepartment = async (id, data, actorId) => {
  const dept = await Department.findByPk(id);
  if (!dept) throw ApiError.notFound('Department not found');

  if (data.name !== undefined && data.name !== dept.name) {
    await assertDepartmentNameIsFree(data.name, dept.id);
  }

  const old_values = dept.toJSON();

  const wasActive = dept.is_active !== false;
  const willBeActive = data.is_active === undefined ? wasActive : data.is_active;

  // Only the fields an edit may change. The validator already dropped the rest;
  // naming them here means a new column can never be written by accident.
  if (data.name !== undefined) dept.name = data.name;
  if (data.description !== undefined) dept.description = data.description || null;
  if (data.is_active !== undefined) dept.is_active = data.is_active;
  await dept.save();

  // Deactivating and reactivating are recorded as their own actions, so the
  // audit log can be read for "who retired this department and when".
  const switched = wasActive !== willBeActive;
  const userCount = (await User.count({ where: { department_id: dept.id } })) || 0;

  await logAudit({
    actor_user_id: actorId,
    action: switched ? (willBeActive ? 'ACTIVATE_DEPARTMENT' : 'DEACTIVATE_DEPARTMENT') : 'UPDATE_DEPARTMENT',
    entity_type: 'DEPARTMENT',
    entity_id: dept.id,
    old_values,
    new_values: { ...dept.toJSON(), users_affected: userCount },
  });

  return dept;
};

module.exports = {
  listUsers,
  getUserById,
  createUser,
  updateUser,
  toggleUserStatus,
  resetUserPassword,
  // Teams follow the one-manager rules. They are written here, but live in
  // services/team.service.js, which is the only place that changes them.
  getManagerTeam: team.getManagerTeam,
  setManagerTeam: team.setManagerTeam,
  previewTeam: team.previewTeam,
  withoutManager: team.withoutManager,
  countWithoutManager: team.countWithoutManager,
  listDepartments,
  createDepartment,
  updateDepartment,
  assertDepartmentCanBeAssigned,
};
