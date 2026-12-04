// Starts a second copy of the API on the SCRATCH database.
//
//   http://localhost:5001/api/v1      database: task_management_scratch
//
// The app's own server (port 5000, real database) is not touched, and neither
// is server/.env: the database URL and the port are overridden in the
// environment of this one process only.
//
// The real database is never opened. DATABASE_URL is switched to the scratch
// database BEFORE the app's code is loaded, and a guard refuses to start unless
// the app's models are connected to the scratch database.
//
//   node db/scratch/serve.js
require('dotenv').config();
const path = require('path');

const SCRATCH = 'task_management_scratch';
const PORT = 5001;

const real = new URL(process.env.DATABASE_URL);
if (!['localhost', '127.0.0.1'].includes(real.hostname)) {
  console.error(`REFUSED: the configured database is on ${real.hostname}, not localhost.`);
  process.exit(3);
}

const scratchUrl = new URL(real.toString());
scratchUrl.pathname = `/${SCRATCH}`;

// Only this process sees these values.
process.env.DATABASE_URL = scratchUrl.toString();
process.env.PORT = String(PORT);
// Two origins: the app's usual dev port, and a second Vite on 5174 that is
// pointed at this server for browser checks. The real server allows only 5173.
process.env.CORS_ORIGIN = 'http://localhost:5173,http://localhost:5174';
// The scratch database's _migrations table was copied empty. Record every
// migration as applied, so that a stray `npm run migrate` against scratch
// cannot try to re-apply them.
process.env.NODE_ENV = 'production';

// ── record the migrations on scratch (its _migrations table is empty) ─────────
const fs = require('fs');
const { Sequelize } = require('sequelize');
const scratch = new Sequelize(process.env.DATABASE_URL, { logging: false });

(async () => {
  const [{ name }] = await scratch.query('SELECT current_database() AS name', { type: Sequelize.QueryTypes.SELECT });
  if (name !== SCRATCH) {
    console.error(`REFUSED: connected to "${name}", not "${SCRATCH}".`);
    process.exit(4);
  }

  const files = fs
    .readdirSync(path.join(__dirname, '..', '..', 'migrations'))
    .filter((f) => f.endsWith('.js'))
    .sort();
  const names = files.map((f) => require(path.join(__dirname, '..', '..', 'migrations', f)).name);
  const have = new Set((await scratch.query('SELECT name FROM _migrations', { type: Sequelize.QueryTypes.SELECT })).map((r) => r.name));
  const missing = names.filter((n) => !have.has(n));
  for (const n of missing) {
    await scratch.query('INSERT INTO _migrations (name) VALUES (:n)', { replacements: { n } });
  }
  console.log(`scratch database "${name}": ${have.size} migrations were recorded, ${missing.length} recorded now`);
  await scratch.close();

  // ── start the app, on the scratch database ─────────────────────────────────
  // The app reads DATABASE_URL and PORT from the environment, which now name
  // scratch and port 5001.
  console.log(`starting the API on port ${PORT} against ${SCRATCH}`);
  require(path.join(__dirname, '..', '..', 'server.js'));
})().catch((e) => {
  console.error('failed:', e.message);
  process.exit(1);
});
