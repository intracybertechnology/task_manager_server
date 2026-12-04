// Punch In / Punch Out: one row per person per day.
//
//   punched_in_at      set by Punch In. Never changes.
//   punched_out_at     set by Punch Out. Empty until then.
//   duration_seconds   punched_out_at - punched_in_at, for a COMPLETE day only.
//
//   status   OPEN           punched in, not yet punched out. No punch-out, no duration.
//            COMPLETE       punched in and punched out. Both times and a duration.
//            MISSED_PUNCH   punched in, never punched out. At 23:00 the day is
//                           closed as a label only: NO duration is calculated
//                           and NO punch-out time is written.
//
// A row is OPEN from the moment of Punch In, and leaves that state exactly once:
// by Punch Out (COMPLETE) or by the 23:00 job (MISSED_PUNCH). Neither is ever
// undone.
//
// The CHECK constraint makes the rules impossible to break, whatever writes to
// the table:
//   OPEN          must have neither a punch-out nor a duration
//   MISSED_PUNCH  must have neither a punch-out nor a duration
//   COMPLETE      must have both, the duration must be the time between the two
//                 punches, and nobody can punch out before punching in
//
// The unique index on (employee_id, date) enforces one session per person per
// day, so two quick clicks or two browser tabs cannot create two rows.
//
// Nothing else changes: no existing table is altered. Safe to run twice.

const name = '014_work_sessions';

const hasTable = async (qi, t) =>
  (await qi.showAllTables()).map((x) => (typeof x === 'string' ? x : x.tableName)).includes(t);

const up = async (queryInterface, DataTypes) => {
  const sql = queryInterface.sequelize;
  const Q = { type: sql.QueryTypes.SELECT };

  // ── 1. The status type ──────────────────────────────────────────────────────
  const enumExists = await sql.query(`SELECT 1 FROM pg_type WHERE typname = 'enum_work_session_status' LIMIT 1`, Q);
  if (enumExists.length === 0) {
    await sql.query(`CREATE TYPE "enum_work_session_status" AS ENUM ('OPEN', 'COMPLETE', 'MISSED_PUNCH')`);
    console.log('  created enum_work_session_status');
  }

  // ── 2. The table ────────────────────────────────────────────────────────────
  if (!(await hasTable(queryInterface, 'work_sessions'))) {
    await queryInterface.createTable('work_sessions', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      employee_id: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      // The company date of the punch-in (server clock, company time zone).
      date: { type: DataTypes.DATEONLY, allowNull: false },
      punched_in_at: { type: DataTypes.DATE, allowNull: false },
      punched_out_at: { type: DataTypes.DATE, allowNull: true },
      duration_seconds: { type: DataTypes.INTEGER, allowNull: true },
      status: { type: '"enum_work_session_status"', allowNull: false, defaultValue: 'OPEN' },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
    });
    console.log('  created work_sessions');
  }

  // ── 3. Indexes ──────────────────────────────────────────────────────────────
  const indexNames = async () =>
    (await sql.query(`SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'work_sessions'`, Q)).map(
      (r) => r.indexname
    );
  const have = await indexNames();

  // One session per person per day. This is also what stops a double click.
  if (!have.includes('work_sessions_employee_date_unique')) {
    await sql.query('CREATE UNIQUE INDEX work_sessions_employee_date_unique ON work_sessions (employee_id, date)');
    console.log('  created work_sessions_employee_date_unique');
  }
  if (!have.includes('work_sessions_date_idx')) {
    await sql.query('CREATE INDEX work_sessions_date_idx ON work_sessions (date)');
    console.log('  created work_sessions_date_idx');
  }

  // ── 4. The rules, enforced by the database ──────────────────────────────────
  const constraint = await sql.query(
    `SELECT 1 FROM pg_constraint WHERE conname = 'work_sessions_status_consistent' LIMIT 1`,
    Q
  );
  if (constraint.length === 0) {
    await sql.query(`
      ALTER TABLE work_sessions ADD CONSTRAINT work_sessions_status_consistent CHECK (
        status IN ('OPEN', 'COMPLETE', 'MISSED_PUNCH')
        -- not finished: no punch-out and no duration, whether still open or a miss-punch
        AND (status = 'COMPLETE' OR (punched_out_at IS NULL AND duration_seconds IS NULL))
        -- finished: both
        AND (status <> 'COMPLETE' OR (punched_out_at IS NOT NULL AND duration_seconds IS NOT NULL))
        -- the duration is the time between the two punches
        AND (status <> 'COMPLETE' OR duration_seconds = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (punched_out_at - punched_in_at)))))
        -- nobody punches out before punching in
        AND (punched_out_at IS NULL OR punched_out_at >= punched_in_at)
      )`);
    console.log('  added work_sessions_status_consistent check');
  }

  // ── 5. Refuse to continue if the table is not as described ──────────────────
  const bad = await sql.query(
    `SELECT id, status FROM work_sessions
      WHERE (status = 'COMPLETE') = (punched_out_at IS NULL)
         OR (status = 'COMPLETE') <> (duration_seconds IS NOT NULL)`,
    Q
  );
  if (bad.length > 0) {
    console.error('  rows that contradict their status:', bad);
    throw new Error(`${bad.length} work_sessions row(s) contradict their status; refusing to continue`);
  }
};

module.exports = { name, up };
