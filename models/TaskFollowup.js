const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// A manager's reminder to follow up on a task. One per task.
//
// The table is created by migration 015. Its rules, enforced by the database:
//   - one row per task (task_followups_task_unique)
//   - the status moves forward only:
//       OPEN      waiting for its date. notified_at and completed_at are null.
//       NOTIFIED  the manager was told. notified_at is set, completed_at is null.
//       DONE      finished. completed_at is set; notified_at may or may not be,
//                 because a follow-up marked done before its date was never sent.
//     (migration 016 replaced 015's first version of this rule, which refused
//     every DONE row that had been sent.)
//
//   status      as a plain string here, not an ES enum: the column's type is a
//               Postgres enum the migration made, and Sequelize must not try to
//               create or alter it.
const TaskFollowup = sequelize.define(
  'TaskFollowup',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    task_id: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    // The manager or admin who set it. The reminder is theirs alone.
    set_by: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    due_date: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },
    note: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    status: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: 'OPEN',
      validate: {
        isIn: [['OPEN', 'NOTIFIED', 'DONE']],
      },
    },
    notified_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    completed_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    tableName: 'task_followups',
    timestamps: true,
    // The unique index and the (status, due_date) index are made by the
    // migration. None are declared here, so nothing is ever created twice.
    indexes: [],
  }
);

module.exports = TaskFollowup;
