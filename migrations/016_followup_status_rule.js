// Corrects the follow-up status rule added by migration 015.
//
// The rule in 015 said that only a NOTIFIED follow-up may carry the time it was
// sent. That was wrong: a follow-up is OPEN, then NOTIFIED, then DONE, and when
// it is DONE it still has the time it was sent. So no DONE row could be written
// with both times, which is what every finished follow-up looks like.
//
// The rule is replaced with the one that matches the lifecycle:
//
//   OPEN      waiting for its date.        not sent,  not finished.
//   NOTIFIED  sent, not yet finished.      sent,      not finished.
//   DONE      finished by hand or because
//             the task was completed.      finished. May or may not have been
//                                           sent first: a follow-up done before
//                                           its date was never sent.
//
// So:  OPEN  -> notified_at IS NULL     AND completed_at IS NULL
//      NOTIFIED -> notified_at IS NOT NULL AND completed_at IS NULL
//      DONE  -> completed_at IS NOT NULL    (notified_at either)
//
// Safe to run twice.

const name = '016_followup_status_rule';

const up = async (queryInterface) => {
  const sql = queryInterface.sequelize;
  const Q = { type: sql.QueryTypes.SELECT };

  const hasOld = await sql.query(`SELECT 1 FROM pg_constraint WHERE conname = 'task_followups_status_consistent'`, Q);
  const hasNew = await sql.query(`SELECT 1 FROM pg_constraint WHERE conname = 'task_followups_status_rule'`, Q);

  if (hasOld.length === 0 && hasNew.length === 0) {
    throw new Error('neither the old nor the new follow-up status rule exists; migration 015 has not run');
  }
  if (hasOld.length === 0) {
    console.log('  task_followups_status_rule already in place');
    return;
  }

  // A DONE row that already carries both times would break the old rule, so
  // under it there cannot be any. Anything that breaks the NEW rule is refused
  // here rather than silently left behind.
  const bad = await sql.query(
    `SELECT id, status, notified_at, completed_at FROM task_followups
      WHERE (status = 'OPEN' AND (notified_at IS NOT NULL OR completed_at IS NOT NULL))
         OR (status = 'NOTIFIED' AND (notified_at IS NULL OR completed_at IS NOT NULL))
         OR (status = 'DONE' AND completed_at IS NULL)`,
    Q
  );
  if (bad.length > 0) {
    console.error('  follow-ups that contradict their status:', bad);
    throw new Error(`${bad.length} follow-up row(s) contradict their status; refusing to continue`);
  }

  await sql.query(`ALTER TABLE task_followups DROP CONSTRAINT task_followups_status_consistent`);
  await sql.query(`
    ALTER TABLE task_followups ADD CONSTRAINT task_followups_status_rule CHECK (
      status IN ('OPEN', 'NOTIFIED', 'DONE')
      -- OPEN: nothing has happened yet
      AND (status <> 'OPEN' OR (notified_at IS NULL AND completed_at IS NULL))
      -- NOTIFIED: sent, and waiting to be finished
      AND (status <> 'NOTIFIED' OR (notified_at IS NOT NULL AND completed_at IS NULL))
      -- DONE: finished, whenever or whether it was sent
      AND (status <> 'DONE' OR completed_at IS NOT NULL)
      -- the finish cannot come before the send
      AND (notified_at IS NULL OR completed_at IS NULL OR completed_at >= notified_at)
    )`);
  console.log('  replaced task_followups_status_consistent with task_followups_status_rule');
};

module.exports = { name, up };
