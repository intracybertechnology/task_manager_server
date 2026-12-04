const express = require('express');
const router = express.Router();
const selfController = require('../controllers/attendance-self.controller');
const attendanceController = require('../controllers/attendance.controller');
const authenticate = require('../middlewares/auth.middleware');
const authorize = require('../middlewares/role.middleware');

router.use(authenticate);

// ── Self-service (employees and managers) ────────────────────────────────────
// These come first. Everything below the admin section further down is
// admin-only, so a route for employees or managers must be registered above it.
router.get('/me/today', selfController.getMyToday);
router.post('/me/punch-in', authorize('EMPLOYEE', 'MANAGER'), selfController.punchIn);
router.post('/me/punch-out', authorize('EMPLOYEE', 'MANAGER'), selfController.punchOut);
router.get('/me/history', authorize('EMPLOYEE', 'MANAGER'), selfController.getMyHistory);
// The old name for punch-in. Kept for one release (see the controller).
router.post('/me/mark', authorize('EMPLOYEE', 'MANAGER'), selfController.markMe);

// ── Admin board ──────────────────────────────────────────────────────────────
router.get('/today', authorize('ADMIN'), attendanceController.getTodayBoard);
router.patch('/status', authorize('ADMIN'), attendanceController.setStatus);
// Admin: one person's month, or per-person totals for a month.
router.get('/history', authorize('ADMIN'), attendanceController.getAttendanceHistory);

// ── Admin management (off days, exceptions) ──────────────────────────────────
router.use(authorize('ADMIN'));

// Company off days
router.get('/off-days', attendanceController.listOffDays);
router.post('/off-days', attendanceController.addOffDay);
router.post('/off-days/bulk', attendanceController.bulkAddOffDays);
router.delete('/off-days/:id', attendanceController.removeOffDay);

// Attendance exceptions (per-person absences)
router.get('/exceptions', attendanceController.listAttendanceExceptions);
router.post('/exceptions', attendanceController.markAttendanceException);
router.delete('/exceptions/:id', attendanceController.removeAttendanceException);

module.exports = router;
