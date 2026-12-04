// Drops the SCRATCH database. Nothing else.
//
//   node db/scratch/drop.js            say whether it exists
//   node db/scratch/drop.js --drop     drop it
//
// It only ever names one database: task_management_scratch. The name is a
// constant in this file and is never read from configuration, so it cannot be
// pointed at the app's database.
require('dotenv').config();

const SCRATCH = 'task_management_scratch';
const drop = process.argv.includes('--drop');

const main = async () => {
  const real = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1'].includes(real.hostname)) {
    console.log(`REFUSED: the configured database is on ${real.hostname}, not localhost.`);
    process.exit(3);
  }
  // The one thing this script will never do.
  if (real.pathname.replace(/^\//, '') === SCRATCH) {
    console.log(`REFUSED: DATABASE_URL itself names ${SCRATCH}. Point the app at its real database first.`);
    process.exit(4);
  }

  const pg = require('pg');
  const client = new pg.Client({
    host: real.hostname,
    port: Number(real.port || 5432),
    user: decodeURIComponent(real.username),
    password: decodeURIComponent(real.password),
    database: 'postgres',
  });
  await client.connect();
  try {
    const found = await client.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [SCRATCH]);
    if (found.rowCount === 0) {
      console.log(`${SCRATCH} does not exist. Nothing to do.`);
      return;
    }
    if (!drop) {
      console.log(`${SCRATCH} exists. Run with --drop to remove it.`);
      return;
    }
    // End anything still connected to it, so the drop cannot hang.
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [SCRATCH]
    );
    await client.query(`DROP DATABASE "${SCRATCH}"`);
    console.log(`dropped ${SCRATCH}`);
  } finally {
    await client.end();
  }
};

main().catch((e) => {
  console.error('failed:', e.message);
  process.exit(1);
});
