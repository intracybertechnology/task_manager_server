// One manager per employee, and follow-ups on tasks.
//
// ── 1. One manager per employee ────────────────────────────────────────────────
// Until now the only unique rule on manager_employee_access was on the PAIR
// (manager_id, employee_id), so one employee could sit under several managers.
// This adds a unique rule on the employee alone.
//
// It will not guess. If anyone on this database already has more than one
// manager, the migration STOPS and lists them, and changes nothing. A person
// decides which manager to keep, and the migration is run again. Silently
// choosing could move someone to the wrong manager on a live system.
//
// The old pair index becomes redundant (the employee rule covers it) and is
// dropped. The plain index on manager_id stays: every "who is in this
// manager's team" query uses it.
//
// ── 2. Follow-ups ──────────────────────────────────────────────────────────────
// A manager's reminder to follow up on a task. One per task.
//
//   status  OPEN      waiting for its date
//           NOTIFIED  the date arrived and the manager was told
//           DONE      marked done by the manager, or the task was finished
//
// Safe to run twice: every step checks first.

const name = '015_one_manager_and_followups';

const hasTable = async (qi, t) =>
  (await qi.showAllTables()).map((x) => (typeof x === 'string' ? x : x.tableName)).includes(t);

const indexNames = async (sql, table) =>
  (
    await sql.query(`SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = '${table}'`, {
      type: sql.QueryTypes.SELECT,
    })
  ).map((r) => r.indexname);

const up = async (queryInterface, DataTypes) => {
  const sql = queryInterface.sequelize;
  const Q = { type: sql.QueryTypes.SELECT };

  // ── 1. One manager per employee ──────────────────────────────────────────────

  // 1a. Who already has more than one manager?
  const doubled = await sql.query(
    `SELECT e.id AS employee_id, e.email, e.first_name, e.last_name,
            array_agg(m.email ORDER BY m.email) AS managers
       FROM manager_employee_access a
       JOIN users e ON e.id = a.employee_id
       JOIN manager_employee_access b ON b.employee_id = a.employee_id AND b.manager_id <> a.manager_id
       JOIN users m ON m.id = b.manager_id
      GROUP BY e.id, e.email, e.first_name, e.last_name
      ORDER BY e.email`,
    Q
  );

  if (doubled.length > 0) {
    console.error(`\n  ${doubled.length} person(s) have more than one manager. The migration has stopped and changed nothing.`);
    for (const d of doubled) {
      console.error(`    ${d.first_name} ${d.last_name} <${d.email}>  managers: ${d.managers.join(', ')}`);
    }
    console.error('  Decide which manager to keep for each of them, then run the migration again.');
    console.error('  To keep the most recent manager for all of them: node db/keep-latest-manager.js\n');
    throw new Error(`${doubled.length} employee(s) have more than one manager; refusing to continue`);
  }

  // 1b. The unique rule on the employee.
  const linkIndexes = await indexNames(sql, 'manager_employee_access');
  if (!linkIndexes.includes('manager_employee_access_employee_unique')) {
    await sql.query('CREATE UNIQUE INDEX manager_employee_access_employee_unique ON manager_employee_access (employee_id)');
    console.log('  added manager_employee_access_employee_unique (one manager per employee)');
  }

  // 1c. The old pair rule is now redundant.
  const pairIdx = linkIndexes.find((n) => n === 'manager_employee_access_manager_id_employee_id');
  if (pairIdx) {
    await sql.query(`DROP INDEX ${pairIdx}`);
    console.log('  dropped the redundant pair index manager_employee_access_manager_id_employee_id');
  }

  // ── 2. Follow-ups ────────────────────────────────────────────────────────────

  const enumExists = await sql.query(`SELECT 1 FROM pg_type WHERE typname = 'enum_task_followup_status' LIMIT 1`, Q);
  if (enumExists.length === 0) {
    await sql.query(`CREATE TYPE "enum_task_followup_status" AS ENUM ('OPEN', 'NOTIFIED', 'DONE')`);
    console.log('  created enum_task_followup_status');
  }

  if (!(await hasTable(queryInterface, 'task_followups'))) {
    await queryInterface.createTable('task_followups', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      task_id: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'tasks', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      // The manager or admin who set it. The reminder is theirs alone.
      set_by: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      due_date: { type: DataTypes.DATEONLY, allowNull: false },
      note: { type: DataTypes.TEXT, allowNull: true },
      status: { type: '"enum_task_followup_status"', allowNull: false, defaultValue: 'OPEN' },
      notified_at: { type: DataTypes.DATE, allowNull: true },
      completed_at: { type: DataTypes.DATE, allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
    });
    console.log('  created task_followups');
  }

  // One follow-up per task.
  const fuIndexes = await indexNames(sql, 'task_followups');
  if (!fuIndexes.includes('task_followups_task_unique')) {
    await sql.query('CREATE UNIQUE INDEX task_followups_task_unique ON task_followups (task_id)');
    console.log('  created task_followups_task_unique');
  }
  // What the morning job looks for.
  if (!fuIndexes.includes('task_followups_status_due_idx')) {
    await sql.query('CREATE INDEX task_followups_status_due_idx ON task_followups (status, due_date)');
    console.log('  created task_followups_status_due_idx');
  }

  // ── 3. The rules, enforced by the database ───────────────────────────────────
  const constraint = await sql.query(
    `SELECT 1 FROM pg_constraint WHERE conname = 'task_followups_status_consistent' LIMIT 1`,
    Q
  );
  if (constraint.length === 0) {
    await sql.query(`
      ALTER TABLE task_followups ADD CONSTRAINT task_followups_status_consistent CHECK (
        status IN ('OPEN', 'NOTIFIED', 'DONE')
        -- only NOTIFIED has been sent
        AND (status <> 'NOTIFIED' OR notified_at IS NOT NULL)
        AND (status = 'NOTIFIED' OR notified_at IS NULL)
        -- only DONE is finished
        AND (status = 'DONE' OR completed_at IS NULL)
        AND (status <> 'DONE' OR completed_at IS NOT NULL)
      )`);
    console.log('  added task_followups_status_consistent check');
  }
};

module.exports = { name, up };
