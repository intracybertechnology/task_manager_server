const ApiError = require('../utils/ApiError');
const { Project, ProjectMember, User, Task, ManagerEmployeeAccess } = require('../models');
const { logAudit } = require('./audit.service');

// F0.4 S4: a manager may only touch a project's membership if the project is
// theirs or contains at least one employee in their team. Admins are unrestricted.
const assertCanManageProjectMembers = async (project, user) => {
  if (user.role === 'ADMIN') return;
  if (project.created_by === user.id) return;

  if (user.role === 'MANAGER') {
    const team = await ManagerEmployeeAccess.findAll({
      where: { manager_id: user.id },
      attributes: ['employee_id'],
    });
    const teamIds = team.map((t) => t.employee_id);
    const members = await ProjectMember.findAll({
      where: { project_id: project.id },
      attributes: ['employee_id'],
    });
    if (members.some((m) => teamIds.includes(m.employee_id))) return;
  }

  throw ApiError.forbidden('You are not allowed to manage members of this project');
};

// Same rule for members chosen at creation time.
const assertCanAssignMembers = async (memberIds, user) => {
  if (!memberIds || memberIds.length === 0 || user.role === 'ADMIN') return;
  if (user.role !== 'MANAGER') {
    throw ApiError.forbidden('Only admins and managers can set project members');
  }
  const team = await ManagerEmployeeAccess.findAll({
    where: { manager_id: user.id },
    attributes: ['employee_id'],
  });
  const teamIds = new Set(team.map((t) => t.employee_id));
  const unauthorized = memberIds.filter((id) => !teamIds.has(id));
  if (unauthorized.length > 0) {
    throw ApiError.forbidden('You can only add employees from your team to a project');
  }
};

const listProjects = async (user) => {
  const include = [
    {
      model: User,
      as: 'members',
      attributes: ['id', 'first_name', 'last_name', 'email', 'role'],
      through: { attributes: [] },
    },
    {
      model: User,
      as: 'creator',
      attributes: ['id', 'first_name', 'last_name', 'email'],
    },
  ];

  if (user.role === 'ADMIN') {
    return await Project.findAll({ include, order: [['createdAt', 'DESC']] });
  }

  // Managers and Employees see projects where they are creator or member
  const allProjects = await Project.findAll({ include, order: [['createdAt', 'DESC']] });
  return allProjects.filter(p => p.created_by === user.id || p.members.some(m => m.id === user.id));
};

const getProjectById = async (id, user) => {
  const project = await Project.findByPk(id, {
    include: [
      {
        model: User,
        as: 'members',
        attributes: ['id', 'first_name', 'last_name', 'email', 'role'],
        through: { attributes: [] },
      },
      {
        model: User,
        as: 'creator',
        attributes: ['id', 'first_name', 'last_name', 'email'],
      },
      {
        model: Task,
        as: 'tasks',
      },
    ],
  });

  if (!project) throw ApiError.notFound('Project not found');

  if (user.role !== 'ADMIN' && project.created_by !== user.id && !project.members.some(m => m.id === user.id)) {
    throw ApiError.forbidden('You do not have access to this project');
  }

  return project;
};

const createProject = async (data, user) => {
  await assertCanAssignMembers(data.member_ids, user);

  const project = await Project.create({
    name: data.name,
    description: data.description,
    status: data.status || 'ACTIVE',
    start_date: data.start_date || null,
    end_date: data.end_date || null,
    created_by: user.id,
  });

  if (data.member_ids && data.member_ids.length > 0) {
    const members = data.member_ids.map(employeeId => ({
      project_id: project.id,
      employee_id: employeeId,
      added_by: user.id,
    }));
    await ProjectMember.bulkCreate(members);
  }

  await logAudit({
    actor_user_id: user.id,
    action: 'CREATE_PROJECT',
    entity_type: 'PROJECT',
    entity_id: project.id,
    new_values: project.toJSON(),
  });

  return await getProjectById(project.id, user);
};

const updateProject = async (id, data, user) => {
  const project = await Project.findByPk(id);
  if (!project) throw ApiError.notFound('Project not found');

  if (user.role !== 'ADMIN' && project.created_by !== user.id) {
    throw ApiError.forbidden('Only admin or project creator can update this project');
  }

  const old_values = project.toJSON();
  await project.update(data);

  await logAudit({
    actor_user_id: user.id,
    action: 'UPDATE_PROJECT',
    entity_type: 'PROJECT',
    entity_id: project.id,
    old_values,
    new_values: project.toJSON(),
  });

  return await getProjectById(project.id, user);
};

// ── Active / on hold ─────────────────────────────────────────────────────────
// A project is never deleted. Deleting one would take the project away from
// every task and every logged worklog entry in it (both are ON DELETE SET
// NULL), and the hours-by-project figures would lose that history for good.
//
// A project is retired by putting it on hold and brought back by reactivating.
// Nothing is hidden by this: the project, its tasks and its logged hours stay
// exactly where they were, on every page. The one number that moves is "active
// projects" on the Overview page, which counts projects with status ACTIVE.
//
// ON_HOLD is the parked state. PLANNING and COMPLETED are real stages of the
// work and are left alone by this toggle; they can still be chosen by editing
// the project.
const PARKED_STATUS = 'ON_HOLD';

const isProjectParked = (project) => project.status === PARKED_STATUS;

// Can the Deactivate button be used on this project? Only on one that is in
// use. A planned or completed project is not "active", so the button would not
// mean anything there; editing its status is the right tool.
const canBeDeactivated = (project) => project.status === 'ACTIVE';

const setProjectActive = async (id, user, active) => {
  const project = await Project.findByPk(id);
  if (!project) throw ApiError.notFound('Project not found');

  // Same rule as an edit: an admin, or the manager who created it.
  if (user.role !== 'ADMIN' && project.created_by !== user.id) {
    throw ApiError.forbidden('Only an admin or the project creator can change this project');
  }

  const old_status = project.status;
  if (active === !isProjectParked(project)) {
    return getProjectById(project.id, user); // already there: nothing to do, nothing to log
  }
  if (active === false && !canBeDeactivated(project)) {
    throw ApiError.badRequest(
      `Only an active project can be deactivated. This one is ${old_status.toLowerCase().replace('_', ' ')}; edit it to change its status.`
    );
  }

  // A parked project comes back as ACTIVE.
  project.status = active ? 'ACTIVE' : PARKED_STATUS;
  await project.save();

  await logAudit({
    actor_user_id: user.id,
    action: active ? 'ACTIVATE_PROJECT' : 'DEACTIVATE_PROJECT',
    entity_type: 'PROJECT',
    entity_id: project.id,
    old_values: { status: old_status },
    new_values: { status: project.status },
  });

  return getProjectById(project.id, user);
};

const activateProject = async (id, user) => setProjectActive(id, user, true);
const deactivateProject = async (id, user) => setProjectActive(id, user, false);

const addProjectMember = async (projectId, employeeId, actor) => {
  const project = await Project.findByPk(projectId);
  if (!project) throw ApiError.notFound('Project not found');

  await assertCanManageProjectMembers(project, actor);
  await assertCanAssignMembers([employeeId], actor);

  const existing = await ProjectMember.findOne({
    where: { project_id: projectId, employee_id: employeeId },
  });
  if (existing) throw ApiError.conflict('User is already a member of this project');

  await ProjectMember.create({
    project_id: projectId,
    employee_id: employeeId,
    added_by: actor.id,
  });

  await logAudit({
    actor_user_id: actor.id,
    action: 'ADD_PROJECT_MEMBER',
    entity_type: 'PROJECT_MEMBER',
    entity_id: `${projectId}_${employeeId}`,
    new_values: { project_id: projectId, employee_id: employeeId },
  });

  return await getProjectById(projectId, actor);
};

const removeProjectMember = async (projectId, employeeId, actor) => {
  const project = await Project.findByPk(projectId);
  if (!project) throw ApiError.notFound('Project not found');

  await assertCanManageProjectMembers(project, actor);

  const member = await ProjectMember.findOne({
    where: { project_id: projectId, employee_id: employeeId },
  });
  if (!member) throw ApiError.notFound('Project member not found');

  await member.destroy();

  await logAudit({
    actor_user_id: actor.id,
    action: 'REMOVE_PROJECT_MEMBER',
    entity_type: 'PROJECT_MEMBER',
    entity_id: `${projectId}_${employeeId}`,
  });

  return { success: true, message: 'Member removed from project' };
};

module.exports = {
  listProjects,
  getProjectById,
  createProject,
  updateProject,
  activateProject,
  deactivateProject,
  addProjectMember,
  removeProjectMember,
};
