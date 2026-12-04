const asyncHandler = require('../utils/asyncHandler');
const userService = require('../services/user.service');

// The department list. Inactive departments are left out by default, so the
// pages that pick a department for something new never offer a retired one.
// The managing page, and the pages that filter old records by department, ask
// for everything with ?include_inactive=true. Admins only, for that.
const listDepartments = asyncHandler(async (req, res) => {
  const includeInactive = req.user.role === 'ADMIN' && req.query.include_inactive === 'true';
  const departments = await userService.listDepartments({ includeInactive });
  res.status(200).json({ success: true, data: departments });
});

const createDepartment = asyncHandler(async (req, res) => {
  const department = await userService.createDepartment(req.body, req.user.id);
  res.status(201).json({ success: true, message: 'Department created', data: department });
});

const updateDepartment = asyncHandler(async (req, res) => {
  const department = await userService.updateDepartment(req.params.id, req.body, req.user.id);
  res.status(200).json({ success: true, message: 'Department updated', data: department });
});

module.exports = {
  listDepartments,
  createDepartment,
  updateDepartment,
};
