// Gives every attendance row ONE explicit status, so a reader no longer has to
// decode (source, cutoff_auto, absence_reason) to work out what a row means,
// and no longer has to look in a second table for leave and half days.
//
//   status         PRESENT | ABSENT | LEAVE | HALF_DAY
//                  (never NOT_YET or OFF: those depend on the clock and the
//                   company calendar, and are computed, never stored)
//   status_source  SELF / SYSTEM (the 11:55 cutoff) / ADMIN
//   status_by      the admin who decided (NULL for SELF and SYSTEM)
//   status_at      when the status was set
//   status_reason  the admin's note, carried over from attendance_exceptions
//
// It also makes the old columns agree with `status`, which closes the class of
// bug where an absent person showed as "not yet": the board read absence_reason
// while the rule read source/cutoff_auto, and the two could disagree.
//
// Nothing is dropped. attendance_exceptions and the old columns stay until the
// next release, so a rollback is a code revert rather than a restore.
//
// Each step checks first, so running it again is harmless. It does NOT try to
// preserve app changes made between two runs: the migration runner records each
// migration in `_migrations` and never re-applies it, so that case cannot arise.

const name = '012_attendance_status';

const STATUSES = ['PRESENT', 'ABSENT', 'LEAVE', 'HALF_DAY'];
const SOURCES = ['SELF', 'ADMIN', 'SYSTEM'];

const up = async (queryInterface, DataTypes) => {
  const sql = queryInterface.sequelize;

  // ── 1. The status enum ────────────────────────────────────────────────────
  const enumExists = await sql.query(
    `SELECT 1 FROM pg_type WHERE typname = 'enum_attendance_status' LIMIT 1`,
    { type: sql.QueryTypes.SELECT }
  );
  if (enumExists.length === 0) {
    await sql.query(`CREATE TYPE "enum_attendance_status" AS ENUM (${STATUSES.map((s) => `'${s}'`).join(', ')})`);
    console.log('  created enum_attendance_status');
  }

  // ── 2. The columns (nullable for now, so the backfill can run) ─────────────
  const cols = await queryInterface.describeTable('attendance');
  const add = async (column, definition) => {
    if (cols[column]) return;
    await queryInterface.addColumn('attendance', column, definition);
    console.log(`  added attendance.${column}`);
  };
  await add('status', { type: `"enum_attendance_status"`, allowNull: true });
  await add('status_source', { type: `"enum_attendance_source"`, allowNull: true });
  await add('status_by', {
    type: DataTypes.UUID,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  });
  await add('status_at', { type: DataTypes.DATE, allowNull: true });
  await add('status_reason', { type: DataTypes.STRING, allowNull: true });

  // Small helper: run an UPDATE and report how many rows it touched.
  const reports = (label) => async (q) => {
    const [, meta] = await sql.query(q);
    const n = Array.isArray(meta) ? meta.length : meta;
    if (n > 0) console.log(`  ${label}: ${n} row(s)`);
  };

  // ── 3. Backfill `status` from the old encoding ────────────────────────────
  //    A cutoff / admin absence row is an absence. Everything else is present.

  // 3a. Absence rows. The "who set it" test comes first: an admin-lifted row
  //     keeps source = 'SYSTEM', so testing cutoff_auto first would label it
  //     SYSTEM here and SELF in 3b, and the CHECK would refuse it.
  await reports('backfilled absence rows')(
    `UPDATE attendance
        SET status = 'ABSENT',
            status_source = CASE WHEN cutoff_override_by IS NOT NULL THEN 'ADMIN'::"enum_attendance_source"
                                 ELSE 'SYSTEM'::"enum_attendance_source" END,
            status_by = cutoff_override_by,
            status_at = COALESCE(cutoff_override_at, marked_at),
            status_reason = NULL
      WHERE status IS NULL
        AND COALESCE(cutoff_auto, false) = true
        AND source = 'SYSTEM'`
  );

  // 3b. Everything else with a row is a presence (self-mark, or an admin who set
  //     the person Present).
  await reports('backfilled present rows')(
    `UPDATE attendance
        SET status = 'PRESENT',
            status_source = CASE WHEN source = 'ADMIN' OR cutoff_override_by IS NOT NULL
                                 THEN 'ADMIN'::"enum_attendance_source"
                                 ELSE 'SELF'::"enum_attendance_source" END,
            status_by = CASE WHEN source = 'ADMIN' OR cutoff_override_by IS NOT NULL
                             THEN cutoff_override_by ELSE NULL END,
            status_at = COALESCE(cutoff_override_at, marked_at),
            status_reason = NULL
      WHERE status IS NULL`
  );

  // ── 4. Fold in attendance_exceptions (leave / half day) ───────────────────
  const hasExceptions = await queryInterface
    .showAllTables()
    .then((tables) => tables.map((t) => (typeof t === 'string' ? t : t.tableName)).includes('attendance_exceptions'));

  if (hasExceptions) {
    // 4a. An exception with no attendance row gets one.
    await reports('copied exceptions into attendance')(
      `INSERT INTO attendance
              (id, employee_id, date, marked_at, source, cutoff_auto, absence_reason,
               status, status_source, status_by, status_at, status_reason, "createdAt", "updatedAt")
       SELECT gen_random_uuid(), e.employee_id, e.date, e."createdAt", 'ADMIN', false, NULL,
              e.type::text::"enum_attendance_status", 'ADMIN', e.marked_by, e."createdAt", e.reason,
              e."createdAt", e."updatedAt"
         FROM attendance_exceptions e
        WHERE NOT EXISTS (
                SELECT 1 FROM attendance a
                 WHERE a.employee_id = e.employee_id AND a.date = e.date
              )`
    );

    // 4b. Where both exist for a person-day, the exception is the decision in
    //     effect. The old readers always preferred it, with no timestamp test,
    //     and a row plus an exception can only both exist because the admin
    //     recorded the exception afterwards (the cutoff skips anyone with one).
    await reports('applied exceptions over existing rows')(
      `UPDATE attendance a
          SET status = e.type::text::"enum_attendance_status",
              status_source = 'ADMIN',
              status_by = e.marked_by,
              status_at = e."createdAt",
              status_reason = e.reason
         FROM attendance_exceptions e
        WHERE e.employee_id = a.employee_id
          AND e.date = a.date`
    );
  }

  // ── 5. Derive the old columns from status, so the two encodings agree ─────
  await sql.query(
    `UPDATE attendance SET
       source         = status_source,
       cutoff_auto    = (status <> 'PRESENT'),
       absence_reason = CASE WHEN status = 'PRESENT' THEN NULL
                             WHEN status_source = 'SYSTEM' THEN 'CUTOFF'
                             ELSE 'ADMIN' END,
       cutoff_override_by = CASE WHEN status_source = 'ADMIN' THEN status_by ELSE NULL END,
       cutoff_override_at = CASE WHEN status_source = 'ADMIN' THEN status_at ELSE NULL END
     WHERE source::text IS DISTINCT FROM status_source::text
        OR cutoff_auto IS DISTINCT FROM (status <> 'PRESENT')
        OR absence_reason IS DISTINCT FROM (CASE WHEN status = 'PRESENT' THEN NULL
                                                 WHEN status_source = 'SYSTEM' THEN 'CUTOFF'
                                                 ELSE 'ADMIN' END)`
  );
  console.log('  derived old columns from status');

  // ── 6. Refuse to continue if any row still has no status ──────────────────
  const missing = await sql.query(
    `SELECT id, employee_id, date, source, cutoff_auto FROM attendance
      WHERE status IS NULL OR status_source IS NULL`,
    { type: sql.QueryTypes.SELECT }
  );
  if (missing.length > 0) {
    console.error('  rows with no derivable status:', missing);
    throw new Error(`${missing.length} attendance row(s) have no derivable status; refusing to continue`);
  }

  // ── 7. Enforce ───────────────────────────────────────────────────────────
  const columns = await sql.query(
    `SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_name = 'attendance' AND column_name IN ('status','status_source')`,
    { type: sql.QueryTypes.SELECT }
  );
  for (const c of columns) {
    if (c.is_nullable === 'YES') {
      await sql.query(`ALTER TABLE attendance ALTER COLUMN ${c.column_name} SET NOT NULL`);
    }
  }
  console.log('  status and status_source are NOT NULL');

  const hasCheck = await sql.query(
    `SELECT 1 FROM pg_constraint WHERE conname = 'attendance_status_consistent' LIMIT 1`,
    { type: sql.QueryTypes.SELECT }
  );
  if (hasCheck.length === 0) {
    await sql.query(
      `ALTER TABLE attendance ADD CONSTRAINT attendance_status_consistent CHECK (
         status IN (${STATUSES.map((s) => `'${s}'`).join(', ')})
         AND status_source IN (${SOURCES.map((s) => `'${s}'`).join(', ')})
         -- who set it
         AND (status_source <> 'ADMIN' OR status_by IS NOT NULL)
         AND (status_source = 'ADMIN' OR status_by IS NULL)
         AND (status_source = 'ADMIN' OR status_reason IS NULL)
         -- while the old columns still exist, they must agree with status
         AND (cutoff_auto = (status <> 'PRESENT'))
         AND (status <> 'PRESENT' OR absence_reason IS NULL)
         AND (status = 'PRESENT' OR absence_reason IS NOT NULL)
         AND (status_source <> 'SYSTEM' OR absence_reason = 'CUTOFF')
       )`
    );
    console.log('  added attendance_status_consistent check');
  }
};

module.exports = { name, up };
