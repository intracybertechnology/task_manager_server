const express = require('express');
const router = express.Router();
const departmentController = require('../controllers/department.controller');
const authenticate = require('../middlewares/auth.middleware');
const authorize = require('../middlewares/role.middleware');
const validate = require('../middlewares/validation.middleware');
const { createDepartmentSchema, updateDepartmentSchema } = require('../validators/user.validator');

router.use(authenticate);

// Signed-in users: the active departments, for picking one.
router.get('/', departmentController.listDepartments);
// Admins only, from here down: managing the departments themselves.
router.post('/', authorize('ADMIN'), validate(createDepartmentSchema), departmentController.createDepartment);
router.patch('/:id', authorize('ADMIN'), validate(updateDepartmentSchema), departmentController.updateDepartment);

module.exports = router;
