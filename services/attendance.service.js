const { Op } = require('sequelize');
const ApiError = require('../utils/ApiError');
const { CompanyOffDay, Attendance, AttendanceException, User, Department } = require('../models');
const { logAudit } = require('./audit.service');
const { loadAbsenceMap, isStickyAbsence } = require('./attendance-status.service');
const clock = require('../utils/clock');

// An absence set from the Today board (or by the cutoff) is a row in
// `attendance`, not in `attendance_exceptions`, so it has no exception id. It is
// listed with an id of this form so the delete route knows which table to touch.
const BOARD_ABSENCE_ID = (employee_id, date) => `attendance:${employee_id}:${date}`;
const parseBoardAbsenceId = (id) => {
  const m = typeof id === 'string' && id.match(/^attendance:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2})$/i);
  return m ? { employee_id: m[1], date: m[2] } : null;
};

// ─── Company Off Days ────────────────────────────────────────────────────────

const listOffDays = async (query = {}) => {
  const { start_date, end_date, type } = query;
  const where = {};
  if (type) where.type = type;
  if (start_date && end_date) {
    where.date = { [Op.between]: [start_date, end_date] };
  } else if (start_date) {
    where.date = { [Op.gte]: start_date };
  } else if (end_date) {
    where.date = { [Op.lte]: end_date };
  }
  return await CompanyOffDay.findAll({
    where,
    include: [{ model: User, as: 'creator', attributes: ['id', 'first_name', 'last_name'] }],
    order: [['date', 'ASC']],
  });
};

const addOffDay = async ({ date, type, reason }, actorId) => {
  const existing = await CompanyOffDay.findOne({ where: { date } });
  if (existing) throw ApiError.badRequest(`${date} is already marked as an off day`);

  const offDay = await CompanyOffDay.create({
    date,
    type: type || 'OTHER',
    reason: reason || null,
    created_by: actorId,
  });

  await logAudit({
    actor_user_id: actorId,
    action: 'ADD_COMPANY_OFF_DAY',
    entity_type: 'COMPANY_OFF_DAY',
    entity_id: offDay.id,
    new_values: { date, type, reason },
  });

  return offDay;
};

// Bulk-add a list of dates at once (used by "mark all Sundays in month" helper)
const bulkAddOffDays = async (entries, actorId) => {
  const dates = entries.map(e => e.date);

  // Skip dates that already exist instead of erroring
  const existing = await CompanyOffDay.findAll({ where: { date: { [Op.in]: dates } } });
  const existingDates = new Set(existing.map(e => e.date));
  const toCreate = entries
    .filter(e => !existingDates.has(e.date))
    .map(e => ({ date: e.date, type: e.type || 'OTHER', reason: e.reason || null, created_by: actorId }));

  if (toCreate.length === 0) return { added: 0, skipped: existing.length };

  await CompanyOffDay.bulkCreate(toCreate);

  await logAudit({
    actor_user_id: actorId,
    action: 'BULK_ADD_COMPANY_OFF_DAYS',
    entity_type: 'COMPANY_OFF_DAY',
    entity_id: actorId,
    new_values: { dates: toCreate.map(e => e.date), count: toCreate.length },
  });

  return { added: toCreate.length, skipped: existing.length };
};

const removeOffDay = async (offDayId, actorId) => {
  const offDay = await CompanyOffDay.findByPk(offDayId);
  if (!offDay) throw ApiError.notFound('Off day record not found');

  await offDay.destroy();

  await logAudit({
    actor_user_id: actorId,
    action: 'REMOVE_COMPANY_OFF_DAY',
    entity_type: 'COMPANY_OFF_DAY',
    entity_id: offDayId,
    old_values: { date: offDay.date, type: offDay.type },
  });

  return { success: true };
};

// ─── Attendance Exceptions ───────────────────────────────────────────────────

const exceptionWhere = (query = {}) => {
  const { employee_id, start_date, end_date, type } = query;
  const where = {};
  if (employee_id) where.employee_id = employee_id;
  if (type) where.type = type;
  if (start_date && end_date) {
    where.date = { [Op.between]: [start_date, end_date] };
  } else if (start_date) {
    where.date = { [Op.gte]: start_date };
  } else if (end_date) {
    where.date = { [Op.lte]: end_date };
  }
  return where;
};

// Lists absences from both places they can be recorded, newest first:
//   - rows in attendance_exceptions (the form on this tab)
//   - sticky absence rows in attendance (set from the Today board or by the cutoff),
//     returned in the same shape so the table can show and remove them
const listAttendanceExceptions = async (query = {}) => {
  const { employee_id, start_date, end_date, type } = query;
  const where = exceptionWhere(query);

  // Same person and date filters for the attendance table. `type` does not apply
  // there: every sticky row is an absence, so a type filter is handled below.
  const attendanceWhere = {};
  if (employee_id) attendanceWhere.employee_id = employee_id;
  if (where.date) attendanceWhere.date = where.date;

  const [exceptions, absenceRows] = await Promise.all([
    AttendanceException.findAll({
      where,
      include: [
        {
          model: User,
          as: 'employee',
          attributes: ['id', 'first_name', 'last_name', 'email'],
          include: [{ model: Department, as: 'department', attributes: ['id', 'name'] }],
        },
        { model: User, as: 'marker', attributes: ['id', 'first_name', 'last_name'] },
      ],
      order: [['date', 'DESC']],
    }),
    // One query for the whole range (no date filter means "all"), then drop the
    // entries that a real exception row already covers for the same person-day.
    Attendance.findAll({
      where: {
        ...attendanceWhere,
        // An absence is a row that carries an absence_reason, whatever wrote it.
        // Keying on (cutoff_auto, source) missed admin-set absences, whose source
        // is ADMIN rather than SYSTEM.
        absence_reason: { [Op.in]: ['ADMIN', 'CUTOFF'] },
      },
      include: [
        {
          model: User,
          as: 'employee',
          attributes: ['id', 'first_name', 'last_name', 'email'],
          include: [{ model: Department, as: 'department', attributes: ['id', 'name'] }],
        },
      ],
      order: [['date', 'DESC']],
    }),
  ]);

  // The admins who set these from the board, to fill "marked by" like a real row.
  const adminIds = [...new Set(absenceRows.map((r) => r.cutoff_override_by).filter(Boolean))];
  const admins = adminIds.length
    ? await User.findAll({ where: { id: { [Op.in]: adminIds } }, attributes: ['id', 'first_name', 'last_name'] })
    : [];
  const adminLookup = new Map(admins.map((a) => [a.id, a]));

  const covered = new Set(exceptions.map((e) => `${e.employee_id}|${e.date}`));
  const fromBoard = absenceRows
    .filter((r) => !covered.has(`${r.employee_id}|${r.date}`))
    .map((r) => {
      const isAdminSet = r.absence_reason === 'ADMIN';
      return {
        id: BOARD_ABSENCE_ID(r.employee_id, r.date),
        employee_id: r.employee_id,
        date: r.date,
        type: 'ABSENT',
        reason: null,
        marked_by: isAdminSet ? r.cutoff_override_by : null,
        createdAt: isAdminSet ? r.cutoff_override_at : r.updatedAt || r.createdAt,
        updatedAt: r.updatedAt || r.createdAt,
        employee: r.employee,
        // The admin who set it from the board, in the same shape as a real row.
        marker: isAdminSet ? adminLookup.get(r.cutoff_override_by) || null : null,
        // Extra field the real rows do not have; the UI uses it for the label.
        origin: isAdminSet ? 'BOARD' : 'CUTOFF',
      };
    });

  // If a type filter was given, apply it to the board rows too (they are all ABSENT).
  const fromBoardFiltered = where.type && where.type !== 'ABSENT' ? [] : fromBoard;

  return [...exceptions, ...fromBoardFiltered].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
};

const markAttendanceException = async ({ employee_id, date, type, reason }, actorId) => {
  const employee = await User.findByPk(employee_id);
  if (!employee) throw ApiError.notFound('Employee not found');

  // Upsert: if a record already exists for this person+date, update it
  const [record, created] = await AttendanceException.findOrCreate({
    where: { employee_id, date },
    defaults: {
      employee_id,
      date,
      type: type || 'ABSENT',
      reason: reason || null,
      marked_by: actorId,
    },
  });

  if (!created) {
    record.type = type || record.type;
    record.reason = reason !== undefined ? reason : record.reason;
    record.marked_by = actorId;
    await record.save();
  }

  await logAudit({
    actor_user_id: actorId,
    action: created ? 'MARK_ATTENDANCE_EXCEPTION' : 'UPDATE_ATTENDANCE_EXCEPTION',
    entity_type: 'ATTENDANCE_EXCEPTION',
    entity_id: record.id,
    new_values: { employee_id, date, type, reason },
  });

  return record;
};

const removeAttendanceException = async (exceptionId, actorId) => {
  const boardId = parseBoardAbsenceId(exceptionId);
  if (boardId) return removeBoardAbsence(boardId, actorId);

  // A non-UUID id would otherwise reach Postgres and surface as a 500 (and log
  // the raw SQL error). This route only ever receives ids it handed out.
  const isUuid = typeof exceptionId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(exceptionId);
  if (!isUuid) throw ApiError.notFound('Attendance exception not found');

  const record = await AttendanceException.findByPk(exceptionId);
  if (!record) throw ApiError.notFound('Attendance exception not found');

  await record.destroy();

  await logAudit({
    actor_user_id: actorId,
    action: 'REMOVE_ATTENDANCE_EXCEPTION',
    entity_type: 'ATTENDANCE_EXCEPTION',
    entity_id: exceptionId,
    old_values: { employee_id: record.employee_id, date: record.date, type: record.type },
  });

  return { success: true };
};

// Removes an absence that lives in the attendance table (set from the Today
// board or by the cutoff). The row is deleted, which returns the person to
// "not marked" for a date that is still open today, or to plain ABSENT for a
// past one (nothing recorded on a past working day is an absence).
// A past date is refused: deleting the row would not make the person present,
// so it would only erase who set the absence and when.
const removeBoardAbsence = async ({ employee_id, date }, actorId) => {
  const employee = await User.findByPk(employee_id, { attributes: ['id', 'first_name', 'last_name'] });
  if (!employee) throw ApiError.notFound('Employee not found');
  const adminName = await User.findByPk(actorId, { attributes: ['id', 'first_name', 'last_name'] });

  const record = await Attendance.findOne({ where: { employee_id, date } });
  if (!record || !isStickyAbsence(record)) throw ApiError.notFound('Attendance record not found');

  if (date < clock.companyToday()) {
    throw ApiError.badRequest('A past absence cannot be removed. Set a status for that date instead.');
  }

  await record.destroy();

  await logAudit({
    actor_user_id: actorId,
    action: 'REMOVE_ATTENDANCE_EXCEPTION',
    entity_type: 'ATTENDANCE',
    entity_id: record.id,
    old_values: {
      employee_id,
      date,
      type: 'ABSENT',
      absence_reason: record.absence_reason,
      set_by: record.cutoff_override_by || null,
    },
  });

  require('./dashboard-events.service').pingDashboard('ATTENDANCE_STATUS_CHANGED');
  // Tell the person, as the board does when an admin changes a status. This is
  // not one of the four board statuses, so the text is written out here rather
  // than reusing attendanceStatusChanged (which would say "set to removed").
  if (employee.id !== actorId) {
    require('./notification-events.service').attendanceAbsenceRemoved({
      admin: { id: actorId, first_name: adminName.first_name, last_name: adminName.last_name },
      employee,
      date,
    });
  }

  return { success: true };
};

// ─── Helpers used by timeline ────────────────────────────────────────────────

// Returns a Set of off-day date strings and a map of employee_id → date → type
// for a given date range (used by admin.service.getSubmissionTimeline).
//
// The map merges both places an absence is recorded: the attendance_exceptions
// table and the sticky absence rows in attendance (admin-set from the Today
// board, or written by the cutoff). Reading only the exceptions table made those
// absences invisible here, so the timeline counted the day as a missing report.
const loadCalendarData = async (start, end) => {
  const [offDays, absenceMap] = await Promise.all([
    CompanyOffDay.findAll({ where: { date: { [Op.between]: [start, end] } }, attributes: ['date'] }),
    loadAbsenceMap(start, end),
  ]);

  const offDaySet = new Set(offDays.map(d => d.date));

  // map: employee_id → { date → type }
  const exceptionMap = {};
  Object.entries(absenceMap).forEach(([employee_id, byDate]) => {
    exceptionMap[employee_id] = {};
    Object.entries(byDate).forEach(([date, entry]) => {
      exceptionMap[employee_id][date] = entry.type;
    });
  });

  return { offDaySet, exceptionMap };
};

module.exports = {
  listOffDays,
  addOffDay,
  bulkAddOffDays,
  removeOffDay,
  listAttendanceExceptions,
  markAttendanceException,
  removeAttendanceException,
  loadCalendarData,
};
