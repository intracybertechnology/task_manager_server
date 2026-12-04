const asyncHandler = require('../utils/asyncHandler');
const attendanceStatus = require('../services/attendance-status.service');
const punch = require('../services/punch.service');

// Self-service attendance: employee and manager only (admin is blocked in the service).

// Today for the person signed in: their attendance, their session, and the
// server's clock so the page can show the right elapsed time.
const getMyToday = asyncHandler(async (req, res) => {
  const data = await punch.getMyToday(req.user);
  res.status(200).json({ success: true, data });
});

// Punch in: marks Present and opens a session.
const punchIn = asyncHandler(async (req, res) => {
  const data = await punch.punchIn(req.user);
  res.status(data.already_punched ? 200 : 201).json({
    success: true,
    message: data.already_punched ? 'Already punched in for today' : 'Punched in',
    data,
  });
});

// Punch out: closes the session and saves the duration.
const punchOut = asyncHandler(async (req, res) => {
  const data = await punch.punchOut(req.user);
  res.status(200).json({ success: true, message: 'Punched out', data });
});

// The old name for marking attendance. Kept for one release so a browser tab
// left open overnight keeps working: it does exactly what Punch In does.
const markMe = asyncHandler(async (req, res) => {
  const data = await punch.punchIn(req.user);
  res.status(data.already_punched ? 200 : 201).json({
    success: true,
    message: data.already_punched ? 'Already marked for today' : 'Attendance marked',
    data,
  });
});

// The person's own history, one month at a time.
const getMyHistory = asyncHandler(async (req, res) => {
  const month = req.query.month || require('../utils/clock').companyToday().slice(0, 7);
  const data = await punch.historyFor(req.user.id, month);
  res.status(200).json({ success: true, data });
});

module.exports = { getMyToday, punchIn, punchOut, markMe, getMyHistory };
