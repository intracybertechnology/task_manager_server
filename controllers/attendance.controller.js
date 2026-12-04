const asyncHandler = require('../utils/asyncHandler');
const attendanceService = require('../services/attendance.service');
const attendanceStatusService = require('../services/attendance-status.service');
const punchService = require('../services/punch.service');

// Admin live board for today (Present / Not yet / Absent / Other)
const getTodayBoard = asyncHandler(async (req, res) => {
  const data = await attendanceStatusService.getTodayBoard();
  res.status(200).json({ success: true, data });
});

// Admin: attendance and punch history for a month.
//   ?month=YYYY-MM&employee_id=<id>   one person's days
//   ?month=YYYY-MM[&department_id=]   one row per person
const getAttendanceHistory = asyncHandler(async (req, res) => {
  const month = req.query.month || require('../utils/clock').companyToday().slice(0, 7);
  let data;
  if (req.query.employee_id) {
    data = await punchService.historyFor(req.query.employee_id, month);
    const employee = await require('../models').User.findByPk(req.query.employee_id, {
      attributes: ['id', 'first_name', 'last_name', 'email', 'role'],
    });
    data.employee = employee ? employee.toJSON() : null;
  } else {
    data = await punchService.adminMonthOverview({ month, department_id: req.query.department_id || null });
  }
  res.status(200).json({ success: true, data });
});

// Admin override of a cutoff absence
const setStatus = asyncHandler(async (req, res) => {
  const data = await attendanceStatusService.setStatus(req.user, req.body);
  res.status(200).json({ success: true, message: 'Attendance status updated', data });
});

// Off days
const listOffDays = asyncHandler(async (req, res) => {
  const data = await attendanceService.listOffDays(req.query);
  res.status(200).json({ success: true, data });
});

const addOffDay = asyncHandler(async (req, res) => {
  const offDay = await attendanceService.addOffDay(req.body, req.user.id);
  res.status(201).json({ success: true, data: offDay });
});

const bulkAddOffDays = asyncHandler(async (req, res) => {
  const result = await attendanceService.bulkAddOffDays(req.body.entries, req.user.id);
  res.status(201).json({ success: true, data: result });
});

const removeOffDay = asyncHandler(async (req, res) => {
  const result = await attendanceService.removeOffDay(req.params.id, req.user.id);
  res.status(200).json({ success: true, message: 'Off day removed', data: result });
});

// Attendance exceptions
const listAttendanceExceptions = asyncHandler(async (req, res) => {
  const data = await attendanceService.listAttendanceExceptions(req.query);
  res.status(200).json({ success: true, data });
});

const markAttendanceException = asyncHandler(async (req, res) => {
  const record = await attendanceService.markAttendanceException(req.body, req.user.id);
  res.status(201).json({ success: true, data: record });
});

const removeAttendanceException = asyncHandler(async (req, res) => {
  const result = await attendanceService.removeAttendanceException(req.params.id, req.user.id);
  res.status(200).json({ success: true, message: 'Attendance exception removed', data: result });
});

module.exports = {
  getTodayBoard,
  setStatus,
  getAttendanceHistory,
  listOffDays,
  addOffDay,
  bulkAddOffDays,
  removeOffDay,
  listAttendanceExceptions,
  markAttendanceException,
  removeAttendanceException,
};
