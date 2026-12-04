// Creates the SCRATCH database for testing: the exact structure of the app's
// database (every table, column, index, constraint and enum) with none of its
// rows, then seeded with known people.
//
//   task_management_scratch
//
// Built as numbered steps, each printing when it starts and ends, so a failure
// says where it is.
//
// The app's own database is only READ. One command touches it, pg_dump with
// --schema-only, which writes a file and changes nothing. Before the app's
// models are loaded, DATABASE_URL is switched to the scratch database.
//
//   node db/scratch/create.js
require('dotenv').config();
const path = require('path');
const os = require('os');
const fs = require('fs');
const { execFileSync } = require('child_process');
const pg = require('pg');

const SCRATCH = 'task_management_scratch';
const SEED_PASSWORD = 'Scratch123!';

// pg_dump is installed beside Postgres. The project's own backup script looks
// in the same place.
function findPgDump() {
  const root = 'C:/Program Files/PostgreSQL';
  const besideInstall = fs.existsSync(root)
    ? fs.readdirSync(root).map((v) => `${root}/${v}/bin/pg_dump.exe`)
    : [];
  return [...besideInstall, 'pg_dump'].find((c) => c === 'pg_dump' || fs.existsSync(c));
}

async function main() {
  console.log('[1] main started');
  const real = new URL(process.env.DATABASE_URL);
  console.log('[2] DATABASE_URL read, host =', real.hostname, 'database =', real.pathname);

  if (!['localhost', '127.0.0.1'].includes(real.hostname)) {
    throw new Error(`the app's database is on ${real.hostname}, not localhost`);
  }
  const realName = real.pathname.replace(/^\//, '');
  if (realName === SCRATCH) {
    throw new Error(`DATABASE_URL already names ${SCRATCH}. Point the app at its real database first.`);
  }
  console.log('[3] checks passed');

  const connection = {
    host: real.hostname,
    port: Number(real.port || 5432),
    user: decodeURIComponent(real.username),
    password: decodeURIComponent(real.password),
  };
  // Open a connection to a database on the server, and wait until it is open.
  // (An earlier version only MADE the client here. Awaiting a client that was
  // never connected returns at once, the first query gets no answer, and the
  // process ends with exit 0 and no message.)
  const connect = async (database) => {
    const c = new pg.Client({ ...connection, database });
    await c.connect();
    return c;
  };

  // ── step 4: create the empty database ───────────────────────────────────────
  console.log('[4] creating the empty database...');
  let client = await connect('postgres');
  try {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [SCRATCH]);
    if (found.rowCount > 0) {
      throw new Error(`${SCRATCH} already exists. Drop it first: node db/scratch/drop.js --drop`);
    }
    await client.query(`CREATE DATABASE "${SCRATCH}"`);
  } finally {
    await client.end();
  }
  console.log('[4] created the empty database', SCRATCH);

  // ── step 5: read the structure of the real database (read-only) ─────────────
  const pgDump = findPgDump();
  if (!pgDump) throw new Error('pg_dump was not found. It is installed with Postgres.');

  const dumpFile = path.join(os.tmpdir(), `scratch-schema-${process.pid}.sql`);
  const dumpUrl = new URL(real.toString());
  const password = decodeURIComponent(dumpUrl.password || '');
  dumpUrl.password = '';
  try {
    // The password reaches pg_dump through the environment, not its command line.
    execFileSync(pgDump, [dumpUrl.toString(), '--schema-only', '--no-owner', '--no-privileges', '--file', dumpFile], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PGPASSWORD: password },
    });
  } catch (e) {
    fs.rmSync(dumpFile, { force: true });
    throw new Error(`pg_dump failed: ${String(e.stderr || e.message || '').slice(0, 200)}`);
  }
  const raw = fs.readFileSync(dumpFile, 'utf8');
  fs.rmSync(dumpFile, { force: true });
  // --schema-only writes no rows. Checked rather than assumed.
  if (/^COPY /m.test(raw)) throw new Error('the schema dump contains data rows. Nothing was loaded.');
  // pg_dump 18 writes two lines that only psql understands ("\restrict" and
  // "\unrestrict"). They are removed here: this loads the dump through the pg
  // driver, which speaks SQL only, and for a backslash that is a syntax error.
  const dump = raw
    .split('\n')
    .filter((line) => !/^\\(un)?restrict\b/.test(line))
    .join('\n');
  const count = (re) => (dump.match(re) || []).length;
  console.log(
    `[5] read the structure of ${realName}: ${count(/^CREATE TABLE /gm)} tables, ${count(/^CREATE INDEX /gm)} indexes, ${count(/^CREATE TYPE /gm)} enum types`
  );

  // ── step 6: load it into the scratch database ───────────────────────────────
  client = await connect(SCRATCH);
  try {
    // One transaction, so a half-built schema is never left behind.
    await client.query('BEGIN');
    try {
      await client.query(dump);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
    const t = await client.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`);
    console.log(`[6] loaded the structure into ${SCRATCH}: ${t.rows[0].n} tables`);
  } finally {
    await client.end();
  }

  // ── step 7: seed it ─────────────────────────────────────────────────────────
  // From here on the app's models see ONLY the scratch database.
  const scratchUrl = new URL(real.toString());
  scratchUrl.pathname = `/${SCRATCH}`;
  process.env.DATABASE_URL = scratchUrl.toString();
  process.env.NODE_ENV = 'production';
  const models = require(path.join(__dirname, '..', '..', 'models'));
  const { sequelize, User, Department, Project, Task, TaskAssignee, ManagerEmployeeAccess } = models;
  sequelize.options.logging = false;

  // Stop before writing a single row if the models are not on scratch.
  const [{ name: connected }] = await sequelize.query('SELECT current_database() AS name', { type: 'SELECT' });
  if (connected !== SCRATCH) {
    await sequelize.close();
    throw new Error(`the models are connected to "${connected}", not "${SCRATCH}". Nothing was seeded.`);
  }
  console.log('[7] seeding', connected);

  const bcrypt = require('bcryptjs');
  const hash = await bcrypt.hash(SEED_PASSWORD, 10);

  await sequelize.transaction(async (t) => {
    const depts = {};
    for (const name of ['Engineering', 'Accounts', 'Design']) {
      depts[name] = await Department.create({ name, description: `${name} department` }, { transaction: t });
    }

    const people = {};
    const add = (key, first_name, last_name, role, dept, is_active = true) =>
      User.create(
        {
          first_name,
          last_name,
          email: `${key}@scratch.local`,
          password_hash: hash,
          role,
          department_id: dept ? depts[dept].id : null,
          is_active,
        },
        { transaction: t }
      ).then((u) => {
        people[key] = u;
      });

    await add('admin', 'Asha', 'Admin', 'ADMIN', 'Engineering');
    await add('meera', 'Meera', 'Menon', 'MANAGER', 'Engineering');
    await add('rahul', 'Rahul', 'Rao', 'MANAGER', 'Accounts');
    await add('vijay', 'Vijay', 'Kumar', 'EMPLOYEE', 'Engineering');
    await add('priya', 'Priya', 'Nair', 'EMPLOYEE', 'Engineering');
    await add('arjun', 'Arjun', 'Das', 'EMPLOYEE', 'Engineering');
    await add('lakshmi', 'Lakshmi', 'Pillai', 'EMPLOYEE', 'Accounts');
    await add('suresh', 'Suresh', 'Babu', 'EMPLOYEE', 'Accounts');
    await add('divya', 'Divya', 'Thomas', 'EMPLOYEE', 'Design'); // no manager
    await add('kiran', 'Kiran', 'Gone', 'EMPLOYEE', 'Engineering', false); // deactivated

    // Meera leads Engineering, Rahul leads Accounts. Divya and Kiran have nobody.
    const link = (manager, employee) =>
      ManagerEmployeeAccess.create({ manager_id: people[manager].id, employee_id: people[employee].id }, { transaction: t });
    await link('meera', 'vijay');
    await link('meera', 'priya');
    await link('meera', 'arjun');
    await link('rahul', 'lakshmi');
    await link('rahul', 'suresh');

    const proj = await Project.create(
      { name: 'Scratch Project', description: 'For tests', status: 'ACTIVE', created_by: people.admin.id },
      { transaction: t }
    );
    const today = new Date().toISOString().slice(0, 10);
    const task = async (title, by, ...assignees) => {
      const created = await Task.create(
        {
          title,
          description: `${title} description`,
          priority: 'MEDIUM',
          project_id: proj.id,
          created_by: people[by].id,
          is_archived: false,
          task_type: 'ONE_OFF',
          auto_generated: false,
          time_edited: false,
          task_date: today,
        },
        { transaction: t }
      );
      for (const a of assignees) {
        await TaskAssignee.create(
          { task_id: created.id, employee_id: people[a].id, assigned_by: people[by].id, status: 'TODO' },
          { transaction: t }
        );
      }
    };
    // Each manager gives work to their own team.
    await task('Build the login page', 'meera', 'vijay');
    await task('Write API tests', 'meera', 'priya');
    await task('Reconcile the ledger', 'rahul', 'lakshmi');
    // The admin gives work across teams, for the "outside the team" tests.
    await task('Company-wide audit', 'admin', 'vijay', 'lakshmi', 'divya');
  });

  const counts = {};
  for (const [table, model] of Object.entries({ users: User, departments: Department, tasks: Task, links: ManagerEmployeeAccess })) {
    counts[table] = await model.count();
  }
  await sequelize.close();
  console.log(`[8] seeded: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);

  console.log(`\nEvery account has the password: ${SEED_PASSWORD}`);
  const roster = [
    ['admin', 'ADMIN', ''],
    ['meera', 'MANAGER', 'leads Vijay, Priya, Arjun'],
    ['rahul', 'MANAGER', 'leads Lakshmi, Suresh'],
    ['vijay', 'EMPLOYEE', 'under Meera'],
    ['priya', 'EMPLOYEE', 'under Meera'],
    ['arjun', 'EMPLOYEE', 'under Meera'],
    ['lakshmi', 'EMPLOYEE', 'under Rahul'],
    ['suresh', 'EMPLOYEE', 'under Rahul'],
    ['divya', 'EMPLOYEE', 'NO MANAGER'],
    ['kiran', 'EMPLOYEE', 'deactivated'],
  ];
  for (const [key, role, note] of roster) {
    console.log(`  ${(key + '@scratch.local').padEnd(26)} ${role.padEnd(9)} ${note}`);
  }
  console.log(`\nTo point the app at it: set the database name in DATABASE_URL to ${SCRATCH}`);
  console.log('To throw it away: node db/scratch/drop.js --drop');
  console.log('[done]');
}

main().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
