// Checks that the TaskFollowup model matches the task_followups table as it
// really is, on the SCRATCH database. Reads schema metadata only. Writes nothing.
//
//   node db/scratch/check-model.js
require('dotenv').config();
const path = require('path');

const SCRATCH = 'task_management_scratch';
const real = new URL(process.env.DATABASE_URL);
if (!['localhost', '127.0.0.1'].includes(real.hostname)) {
  console.error(`REFUSED: the configured database is on ${real.hostname}, not localhost.`);
  process.exit(3);
}
const scratchUrl = new URL(real.toString());
scratchUrl.pathname = `/${SCRATCH}`;
process.env.DATABASE_URL = scratchUrl.toString();
process.env.NODE_ENV = 'production';

(async () => {
  const { sequelize, TaskFollowup, Task } = require(path.join(__dirname, '..', '..', 'models'));
  const q = (sql) => sequelize.query(sql, { type: 'SELECT' });

  const [{ name }] = await q('SELECT current_database() AS name');
  console.log(`database: ${name}`);
  if (name !== SCRATCH) {
    console.error('REFUSED: not the scratch database.');
    process.exit(4);
  }

  // What the table really has.
  const columns = await q(
    `SELECT column_name, data_type, udt_name, is_nullable, column_default
       FROM information_schema.columns WHERE table_name = 'task_followups' ORDER BY ordinal_position`
  );
  console.log('\ntable columns:');
  columns.forEach((c) => console.log(`   ${c.column_name.padEnd(14)} ${String(c.udt_name).padEnd(28)} ${c.is_nullable === 'YES' ? 'null     ' : 'NOT NULL '} ${c.column_default || ''}`));

  const indexes = await q(
    `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'task_followups' ORDER BY indexname`
  );
  console.log('\nindexes:');
  indexes.forEach((i) => console.log(`   ${i.indexname}\n      ${i.indexdef}`));

  const constraints = await q(
    `SELECT conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'task_followups'::regclass ORDER BY conname`
  );
  console.log('\nconstraints:');
  constraints.forEach((c) => console.log(`   ${c.conname.padEnd(34)} ${c.def}`));

  // What the model says.
  const attrs = TaskFollowup.rawAttributes;
  console.log('\nmodel attributes:');
  for (const [name, a] of Object.entries(attrs)) {
    console.log(`   ${a.field.padEnd(14)} ${String(a.type.toSql()).padEnd(28)} ${a.allowNull ? 'null     ' : 'NOT NULL '}`);
  }

  // Every model column must exist in the table, and the other way round.
  const modelCols = Object.values(attrs).map((a) => a.field);
  const tableCols = columns.map((c) => c.column_name);
  const onlyInModel = modelCols.filter((c) => !tableCols.includes(c));
  const onlyInTable = tableCols.filter((c) => !modelCols.includes(c));
  console.log(`\nin the model but not the table: ${onlyInModel.length ? onlyInModel.join(', ') : 'none'}`);
  console.log(`in the table but not the model: ${onlyInTable.length ? onlyInTable.join(', ') : 'none'}`);

  // The relationship is registered.
  console.log(`\nTask has the 'followup' association: ${Boolean(Task.associations.followup)}`);
  console.log(`TaskFollowup belongs to Task: ${Boolean(TaskFollowup.associations.task)}`);
  console.log(`TaskFollowup belongs to User as 'setter': ${Boolean(TaskFollowup.associations.setter)}`);

  // The enum values the database will accept, next to the model's.
  const enums = await q(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'enum_task_followup_status' ORDER BY e.enumsortorder`);
  console.log(`\nstatus values the database accepts: ${enums.map((e) => e.enumlabel).join(', ')}`);
  console.log(`status values the model accepts:    ${TaskFollowup.rawAttributes.status.validate.isIn[0].join(', ')}`);

  const ok = onlyInModel.length === 0 && onlyInTable.length === 0;
  console.log(`\n${ok ? 'MATCH' : 'MISMATCH'}`);
  await sequelize.close();
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error('ERROR:', e.parent ? e.parent.message : e.message);
  process.exit(1);
});
