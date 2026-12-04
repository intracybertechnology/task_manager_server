const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Punch In / Punch Out: one row per person per day.
//
//   OPEN           punched in, not yet punched out. No punch-out, no duration.
//   COMPLETE       punched in and punched out. Both times and a duration.
//   MISSED_PUNCH   punched in, never punched out. At 23:00 the day is closed as
//                  a label only: NO duration is calculated and NO punch-out is
//                  written.
//
// The database enforces the link between status and the other columns
// (migration 014, constraint work_sessions_status_consistent), so a writer
// cannot store a miss-punch with a duration, or a complete day without one.
// Keep the comments here and in the migration in step.
const WorkSession = sequelize.define('WorkSession', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  employee_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  // The company date of the punch-in (server clock, company time zone).
  date: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },
  punched_in_at: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  punched_out_at: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  duration_seconds: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
  status: {
    type: DataTypes.ENUM('OPEN', 'COMPLETE', 'MISSED_PUNCH'),
    allowNull: false,
    defaultValue: 'OPEN',
  },
}, {
  tableName: 'work_sessions',
  timestamps: true,
  indexes: [
    // One session per person per day. Also what stops a double click.
    { unique: true, fields: ['employee_id', 'date'], name: 'work_sessions_employee_date_unique' },
    { fields: ['date'], name: 'work_sessions_date_idx' },
  ],
});

module.exports = WorkSession;
