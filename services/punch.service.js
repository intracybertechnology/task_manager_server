// Punch In / Punch Out. All the rules live here.
//
// Decisions (agreed with the product owner):
//   - The Punch In button starts the session. Signing in does not.
//   - One session per person per day. After Punch Out there is no punching in
//     again that day.
//   - Breaks are NOT deducted. The duration is everything between the two punches.
//   - A session never punched out is closed at 23:00 as a MISSED_PUNCH: a label
//     only. No duration is calculated and no punch-out time is written.
//   - Signing out, being signed out for inactivity, or closing the browser does
//     NOT end a session.
//   - The numbers are for information only. There is no minimum-hours rule.
//
// The structure follows attendance-status.service.js: the decisions are pure
// functions that are given the clock and the stored rows, so they can be unit
// tested without a database. The functions at the bottom do the reading and
// writing.

const { Op } = require('sequelize');
const ApiError = require('../utils/ApiError');
const { WorkSession, Attendance, AttendanceException, CompanyOffDay, User, Department, ManagerEmployeeAccess } = require('../models');
const { logAudit } = require('./audit.service');
const clock = require('../utils/clock');
const jobs = require('./jobs.service');
const attendanceStatus = require('./attendance-status.service');

// When a day that was never punched out is closed as a miss-punch.
const CLOSE_HOUR = 23;
const CLOSE_MINUTE = 0;

// ── Pure rules ────────────────────────────────────────────────────────────────

const isPuncher = (user) => user.role === 'EMPLOYEE' || user.role === 'MANAGER';

// Seconds between two punches, never below zero. Rounded, because the column is
// an integer and the database checks it against the two times.
const secondsBetween = (from, to) => Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));

// What a punch-in is allowed to do, given the day's facts.
//   go     the punch is allowed
//   reason if not: 'admin' | 'off_day' | 'absent' | 'leave' | 'already'
const canPunchIn = ({ user, isOffDay, attendanceStatusToday, existingSession }) => {
  if (!isPuncher(user)) return { go: false, reason: 'admin' };
  if (isOffDay) return { go: false, reason: 'off_day' };
  if (existingSession) return { go: false, reason: 'already' };
  // Leave or half day: no punch is expected.
  if (attendanceStatusToday === 'LEAVE' || attendanceStatusToday === 'HALF_DAY') return { go: false, reason: 'leave' };
  // Already absent (the 11:55 cutoff, or an admin): only an admin can change it.
  if (attendanceStatusToday === 'ABSENT') return { go: false, reason: 'absent' };
  return { go: true, reason: null };
};

// What a punch-out is allowed to do.
//   go     allowed
//   reason if not: 'not_in' (no session today) | 'finished' (already closed)
const canPunchOut = ({ session }) => {
  if (!session) return { go: false, reason: 'not_in' };
  if (session.status !== 'OPEN') return { go: false, reason: 'finished' };
  return { go: true, reason: null };
};

// Which open sessions the 23:00 job should close, out of a day's sessions.
const toCloseAsMissed = (sessions) => sessions.filter((s) => s.status === 'OPEN');

// A session as the page shows it. The timer is display only: the page works it
// out from punched_in_at and the server's clock, so nothing here counts time.
const sessionView = (session) => {
  if (!session) return null;
  return {
    id: session.id,
    date: session.date,
    status: session.status,
    punched_in_at: session.punched_in_at,
    punched_out_at: session.punched_out_at || null,
    duration_seconds: session.duration_seconds ?? null,
  };
};

// ── Reading ───────────────────────────────────────────────────────────────────

const sessionFor = (employeeId, date) =>
  WorkSession.findOne({ where: { employee_id: employeeId, date } });

// The server's clock, for the timer. The page is told the server's time and
// works out the difference from its own clock once, so a computer whose clock is
// wrong still shows the right elapsed time.
const serverNow = (now) => now;

// ── Punch in ──────────────────────────────────────────────────────────────────

const punchIn = async (user, now = new Date()) => {
  const today = clock.companyToday(now);
  const [offDay, attendanceRow, exception, existing] = await Promise.all([
    CompanyOffDay.findOne({ where: { date: today }, attributes: ['date'] }),
    Attendance.findOne({ where: { employee_id: user.id, date: today } }),
    AttendanceException.findOne({ where: { employee_id: user.id, date: today } }),
    sessionFor(user.id, today),
  ]);

  // The attendance status from the same rule every other screen uses, so a
  // person who is already Absent at 11:55 cannot punch in at 12:00.
  const statusToday = attendanceStatus.statusFor({
    date: today,
    today,
    mark: attendanceRow,
    exceptionType: exception?.type || null,
    isOffDay: Boolean(offDay),
    cutoffPassed: attendanceStatus.isPastCutoff(clock.companyParts(now)),
  });

  const check = canPunchIn({
    user,
    isOffDay: Boolean(offDay),
    attendanceStatusToday: statusToday,
    existingSession: existing,
  });

  if (!check.go) {
    switch (check.reason) {
      case 'admin':
        throw ApiError.forbidden('Admins do not punch in');
      case 'off_day':
        throw ApiError.badRequest('Today is a company off day. Attendance is not marked.');
      case 'leave':
        throw ApiError.badRequest('You are on leave or a half day today. No punch is needed.');
      case 'absent':
        throw ApiError.forbidden(
          attendanceRow?.absence_reason === 'ADMIN'
            ? 'An admin marked you absent. Only an admin can change it.'
            : 'You were marked absent by the cutoff. Ask an admin to change it.'
        );
      case 'already':
      default:
        // Not an error: the first punch is the one that counts.
        return { date: today, session: sessionView(existing), already_punched: true };
    }
  }

  // Marked present and the session opened together. If the session cannot be
  // written, the attendance is not left saying Present on its own.
  const { sequelize } = require('../models');
  const result = await sequelize.transaction(async (t) => {
    const record = await Attendance.create(
      {
        employee_id: user.id,
        date: today,
        marked_at: now,
        source: 'SELF',
        ...attendanceStatus.statusColumns('PRESENT', 'SELF', { at: now }),
      },
      { transaction: t }
    );
    const session = await WorkSession.create(
      {
        employee_id: user.id,
        date: today,
        punched_in_at: now,
        status: 'OPEN',
      },
      { transaction: t }
    );
    return { record, session };
  });

  await logAudit({
    actor_user_id: user.id,
    action: 'PUNCH_IN',
    entity_type: 'WORK_SESSION',
    entity_id: result.session.id,
    new_values: { date: today, punched_in_at: now },
  });

  // Saved above; now announce to admins (never blocks the punch).
  require('./notification-events.service').attendanceMarked({ employee: user });
  require('./dashboard-events.service').pingDashboard('ATTENDANCE_MARKED');

  return { date: today, session: sessionView(result.session), already_punched: false };
};

// ── Punch out ─────────────────────────────────────────────────────────────────

const punchOut = async (user, now = new Date()) => {
  if (!isPuncher(user)) throw ApiError.forbidden('Admins do not punch out');
  const today = clock.companyToday(now);
  const session = await sessionFor(user.id, today);

  const check = canPunchOut({ session });
  if (!check.go) {
    if (check.reason === 'not_in') throw ApiError.badRequest('You have not punched in today');
    // OPEN is the only state a punch-out can close. COMPLETE and MISSED_PUNCH are
    // both finished, and a miss-punch can never gain a duration.
    throw ApiError.forbidden('You have already punched out for today');
  }

  const duration = secondsBetween(session.punched_in_at, now);
  session.punched_out_at = now;
  session.duration_seconds = duration;
  session.status = 'COMPLETE';
  await session.save();

  await logAudit({
    actor_user_id: user.id,
    action: 'PUNCH_OUT',
    entity_type: 'WORK_SESSION',
    entity_id: session.id,
    new_values: { date: today, punched_out_at: now, duration_seconds: duration },
  });

  require('./dashboard-events.service').pingDashboard('PUNCH_OUT');

  return { date: today, session: sessionView(session) };
};

// ── The 23:00 job ─────────────────────────────────────────────────────────────

// Close every session still open for a date as a miss-punch.
// Writes a label only: no punch-out time and no duration, ever.
const closeMissed = async (date = clock.companyToday(), now = new Date()) => {
  const open = await WorkSession.findAll({ where: { date, status: 'OPEN' } });
  const toClose = toCloseAsMissed(open);

  for (const session of toClose) {
    session.status = 'MISSED_PUNCH';
    await session.save();
    await logAudit({
      actor_user_id: null,
      action: 'PUNCH_MISSED_AUTO_CLOSE',
      entity_type: 'WORK_SESSION',
      entity_id: session.id,
      new_values: { date, employee_id: session.employee_id },
    });
  }

  if (toClose.length > 0) require('./dashboard-events.service').pingDashboard('PUNCH_MISSED');
  return { date, closed: toClose.length };
};

const registerPunchCloseJob = () => {
  jobs.registerJob({ name: 'punch-missed-close', atHour: CLOSE_HOUR, atMinute: CLOSE_MINUTE, run: () => closeMissed() });
};

// ── What the header needs ─────────────────────────────────────────────────────

// Today for one person: whether they can punch, and their session.
const getMyToday = async (user, now = new Date()) => {
  const today = clock.companyToday(now);
  const [attendance, session] = await Promise.all([
    attendanceStatus.getMyToday(user, now),
    sessionFor(user.id, today),
  ]);
  return {
    ...attendance,
    session: sessionView(session),
    server_time: serverNow(now),
  };
};

// ── History ───────────────────────────────────────────────────────────────────

// First and last day of a month in the company calendar. `month` is 'YYYY-MM'.
const monthBounds = (month) => {
  const [y, m] = String(month).split('-').map(Number);
  const first = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDate = new Date(Date.UTC(y, m, 0)); // day 0 of the next month
  const last = `${y}-${String(m).padStart(2, '0')}-${String(lastDate.getUTCDate()).padStart(2, '0')}`;
  return { first, last };
};

const isValidMonth = (month) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month));

// One person's days for a month, newest first, joined with their attendance.
//   each day: { date, attendance_status, punch_status, punched_in_at,
//               punched_out_at, duration_seconds }
//   attendance_status  PRESENT | ABSENT | LEAVE | HALF_DAY | OFF | NOT_YET
//                      (the same rule every other screen uses)
//   punch_status       OPEN | COMPLETE | MISSED_PUNCH | null (no punch that day)
// and: { month, today, days, summary }. Future days are not listed.
const historyFor = async (employeeId, month, now = new Date()) => {
  if (!isValidMonth(month)) throw ApiError.badRequest('month must be YYYY-MM');
  const { first, last } = monthBounds(month);
  const today = clock.companyToday(now);

  const [sessions, marks, exceptions, offDays] = await Promise.all([
    WorkSession.findAll({ where: { employee_id: employeeId, date: { [Op.between]: [first, last] } } }),
    Attendance.findAll({ where: { employee_id: employeeId, date: { [Op.between]: [first, last] } } }),
    AttendanceException.findAll({ where: { employee_id: employeeId, date: { [Op.between]: [first, last] } } }),
    CompanyOffDay.findAll({ where: { date: { [Op.between]: [first, last] } }, attributes: ['date'] }),
  ]);

  const byDate = (rows) => Object.fromEntries(rows.map((r) => [r.date, r]));
  const sessionMap = byDate(sessions);
  const markMap = byDate(marks);
  const exceptionMap = byDate(exceptions);
  const offDaySet = new Set(offDays.map((d) => d.date));

  // Every day of the month up to today. Future days are not listed.
  const days = [];
  for (let d = new Date(`${first}T12:00:00Z`); d.toISOString().slice(0, 10) <= last; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    if (date > today) break;
    const session = sessionMap[date] || null;
    const mark = markMap[date] || null;
    const exception = exceptionMap[date] || null;
    const status = attendanceStatus.statusFor({
      date,
      today,
      mark,
      exceptionType: exception?.type || null,
      isOffDay: offDaySet.has(date),
      // Inside the month "today" is handled by the rule: before the cutoff a
      // person with nothing recorded is NOT_YET. Past days with nothing are ABSENT.
      cutoffPassed: attendanceStatus.isPastCutoff(clock.companyParts(now)),
    });
    days.push({
      date,
      attendance_status: status,
      punch_status: session ? session.status : null,
      punched_in_at: session ? session.punched_in_at : null,
      punched_out_at: session ? session.punched_out_at || null : null,
      duration_seconds: session ? session.duration_seconds ?? null : null,
    });
  }
  days.reverse();

  // `today` is the company date. The page marks that row with it, rather than
  // asking the browser's clock, which can be a day out near midnight.
  return { month, today, days, summary: summarise(days) };
};

// The month's totals. A miss-punch counts as a miss-punch, never as hours.
const summarise = (days) => {
  const summary = {
    days: days.length,
    present: 0,
    complete: 0,
    missed_punch: 0,
    open: 0,
    absent: 0,
    leave: 0,
    half_day: 0,
    off: 0,
    not_yet: 0,
    total_seconds: 0,
  };
  for (const d of days) {
    if (d.punch_status === 'COMPLETE') {
      summary.complete += 1;
      summary.total_seconds += d.duration_seconds;
    } else if (d.punch_status === 'MISSED_PUNCH') summary.missed_punch += 1;
    else if (d.punch_status === 'OPEN') summary.open += 1;

    if (d.attendance_status === 'PRESENT') summary.present += 1;
    else if (d.attendance_status === 'ABSENT') summary.absent += 1;
    else if (d.attendance_status === 'LEAVE') summary.leave += 1;
    else if (d.attendance_status === 'HALF_DAY') summary.half_day += 1;
    else if (d.attendance_status === 'OFF') summary.off += 1;
    else summary.not_yet += 1;
  }
  return summary;
};

// ── For managers: the team's punches today ────────────────────────────────────

const teamToday = async (managerId, now = new Date()) => {
  const today = clock.companyToday(now);
  const access = await ManagerEmployeeAccess.findAll({ where: { manager_id: managerId }, attributes: ['employee_id'] });
  const ids = access.map((a) => a.employee_id);
  if (ids.length === 0) return { date: today, people: [] };

  const [people, sessions] = await Promise.all([
    User.findAll({
      where: { id: { [Op.in]: ids }, is_active: true },
      attributes: ['id', 'first_name', 'last_name'],
      include: [{ model: Department, as: 'department', attributes: ['name'] }],
      order: [['first_name', 'ASC']],
    }),
    WorkSession.findAll({ where: { date: today, employee_id: { [Op.in]: ids } } }),
  ]);
  const sessionMap = Object.fromEntries(sessions.map((s) => [s.employee_id, s]));

  return {
    date: today,
    people: people.map((p) => {
      const s = sessionMap[p.id] || null;
      return {
        id: p.id,
        first_name: p.first_name,
        last_name: p.last_name,
        department: p.department ? p.department.name : null,
        punch_status: s ? s.status : null,
        punched_in_at: s ? s.punched_in_at : null,
        punched_out_at: s && s.punched_out_at ? s.punched_out_at : null,
        duration_seconds: s && s.duration_seconds != null ? s.duration_seconds : null,
      };
    }),
  };
};

// ── For admins: per-person totals for a month ─────────────────────────────────

// One row per person for the month, so an admin can scan a whole team.
const adminMonthOverview = async ({ month, department_id }, now = new Date()) => {
  if (!isValidMonth(month)) throw ApiError.badRequest('month must be YYYY-MM');
  const { first, last } = monthBounds(month);

  const where = { is_active: true, role: { [Op.in]: ['EMPLOYEE', 'MANAGER'] } };
  if (department_id) where.department_id = department_id;
  const users = await User.findAll({
    where,
    attributes: ['id', 'first_name', 'last_name', 'email'],
    include: [{ model: Department, as: 'department', attributes: ['name'] }],
    order: [['first_name', 'ASC']],
  });
  const ids = users.map((u) => u.id);
  if (ids.length === 0) return { month, today: clock.companyToday(now), people: [] };

  const sessions = await WorkSession.findAll({
    where: { employee_id: { [Op.in]: ids }, date: { [Op.between]: [first, last] } },
    attributes: ['employee_id', 'status', 'duration_seconds'],
  });
  const per = {};
  for (const s of sessions) {
    per[s.employee_id] = per[s.employee_id] || { complete: 0, missed_punch: 0, open: 0, total_seconds: 0 };
    if (s.status === 'COMPLETE') {
      per[s.employee_id].complete += 1;
      per[s.employee_id].total_seconds += s.duration_seconds;
    } else if (s.status === 'MISSED_PUNCH') per[s.employee_id].missed_punch += 1;
    else per[s.employee_id].open += 1;
  }

  return {
    month,
    // The server's date, so the page knows which month is current and can stop
    // at it. Sent with the data, so no other request is needed for it.
    today: clock.companyToday(now),
    people: users.map((u) => ({
      id: u.id,
      first_name: u.first_name,
      last_name: u.last_name,
      email: u.email,
      department: u.department ? u.department.name : null,
      ...(per[u.id] || { complete: 0, missed_punch: 0, open: 0, total_seconds: 0 }),
    })),
  };
};

module.exports = {
  // pure rules, for tests
  isPuncher,
  secondsBetween,
  canPunchIn,
  canPunchOut,
  toCloseAsMissed,
  monthBounds,
  isValidMonth,
  summarise,
  sessionView,
  // actions
  punchIn,
  punchOut,
  closeMissed,
  registerPunchCloseJob,
  getMyToday,
  historyFor,
  teamToday,
  adminMonthOverview,
  CLOSE_HOUR,
  CLOSE_MINUTE,
};
