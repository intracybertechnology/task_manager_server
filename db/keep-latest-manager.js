// Resolves the one case that stops migration 015: people who have more than one
// manager. For each of them it keeps the MOST RECENTLY assigned manager and
// removes the others. Every change is printed.
//
// Only run this if "keep the most recent manager" is the right answer for
// everyone it lists. If any of them need a different manager, fix those by hand
// on the Users page first, then run this for the rest.
//
//   node db/keep-latest-manager.js            show what would change
//   node db/keep-latest-manager.js --apply    change it
//
// Local database only. Refuses to run against anything else.
// Query logging is switched off (the models log every statement when
// NODE_ENV is development), so the output is only what this script says.
process.env.NODE_ENV = 'production';
require('dotenv').config();
const path = require('path');
const { Sequelize } = require('sequelize');
const { sequelize } = require('../models');
sequelize.options.logging = false;

const apply = process.argv.includes('--apply');

const main = async () => {
  if (process.env.DATABASE_URL) {
    const target = new URL(process.env.DATABASE_URL);
    if (!['localhost', '127.0.0.1'].includes(target.hostname)) {
      console.log('REFUSED: this script only runs against localhost. On the live server, decide each person by hand.');
      process.exit(3);
    }
  }

  const people = await sequelize.query(
    `SELECT e.id, e.email, e.first_name, e.last_name,
            array_agg(m.id ORDER BY a."createdAt" DESC) AS manager_ids,
            array_agg(m.email ORDER BY a."createdAt" DESC) AS manager_emails
       FROM manager_employee_access a
       JOIN users e ON e.id = a.employee_id
       JOIN manager_employee_access b ON b.employee_id = a.employee_id AND b.manager_id <> a.manager_id
       JOIN users m ON m.id = a.manager_id
      GROUP BY e.id, e.email, e.first_name, e.last_name
      ORDER BY e.email`,
    { type: Sequelize.QueryTypes.SELECT }
  );

  if (people.length === 0) {
    console.log('Nobody has more than one manager. Migration 015 can run.');
    return;
  }

  console.log(`${people.length} person(s) have more than one manager.\n`);
  for (const p of people) {
    const keep = p.manager_ids[0];
    const drop = p.manager_ids.slice(1);
    console.log(`${p.first_name} ${p.last_name} <${p.email}>`);
    console.log(`    keep (most recent): ${p.manager_emails[0]}`);
    console.log(`    remove:            ${p.manager_emails.slice(1).join(', ')}`);
    if (!apply) continue;
    for (const managerId of drop) {
      await sequelize.query(`DELETE FROM manager_employee_access WHERE employee_id = :e AND manager_id = :m`, {
        replacements: { e: p.id, m: managerId },
      });
    }
    console.log('    done');
  }

  if (!apply) {
    console.log('\nNothing was changed. Run again with --apply to make these changes.');
  } else {
    console.log('\nDone. Run the migration again: npm run migrate');
  }
};

main()
  .catch((err) => {
    console.error('failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => sequelize.close());
