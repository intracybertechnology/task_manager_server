const express = require('express');
const router = express.Router();
const managerController = require('../controllers/manager.controller');
const authenticate = require('../middlewares/auth.middleware');
const authorize = require('../middlewares/role.middleware');

router.use(authenticate);
router.use(authorize('MANAGER', 'ADMIN'));

router.get('/team', managerController.getTeam);
// Today's punch times for the team. On the manager router, so it is a manager
// route by construction and cannot end up admin-only by accident.
router.get('/team/punches', managerController.getTeamPunches);
router.get('/dashboard', managerController.getDashboard);
router.get('/worklogs', managerController.getSubmittedWorklogs);
router.get('/worklogs/:reportId', managerController.getSubmittedReportById);

module.exports = router;
