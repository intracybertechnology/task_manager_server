// Mutation check for the status rule. Proves tests/unit/task-access.test.js can
// FAIL: each mutation breaks mayChangeStatus one small way, and the test must go
// red for every one of them.
//
//   node tests/unit/task-access.mutate.js
//
// Nothing in the project is modified, and no database is used. The mutated file
// is written to a temporary folder that is removed afterwards.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const server = path.join(__dirname, '..', '..');
const source = fs.readFileSync(path.join(server, 'services', 'task.service.js'), 'utf8');

// Each mutation: a line of the rule as written (its content, without the
// indentation), and what that line becomes.
// Matched by content so that re-indenting the file does not silently skip them.
const MUTATIONS = [
  ["if (inTeam === true) return { allowed: true };", ''],
  ["if (taskCreatorId === userId) return { allowed: true };", ''],
  ["if (assigneeEmployeeId === userId) return { allowed: true };", ''],
  ['if (inTeam === true) return { allowed: true };', 'if (inTeam) return { allowed: true };'],
  ["if (role === 'ADMIN') return { allowed: true };", ''],
  ["if (role === 'EMPLOYEE') return { allowed: false, reason: 'not_assigned' };", ''],
  ['if (assigneeEmployeeId === userId) return { allowed: true };', 'if (taskCreatorId === userId) return { allowed: true };'],
  ["if (role === 'EMPLOYEE') return { allowed: false, reason: 'not_assigned' };", "if (role === 'EMPLOYEE') return { allowed: false, reason: 'outside_team' };"],
  ['if (inTeam === true) return { allowed: true };', 'if (inTeam !== true) return { allowed: true };'],
  ["return { allowed: false, reason: 'outside_team' };", "return { allowed: role === 'MANAGER', reason: 'outside_team' };"],
];
const LABELS = [
  'the team check is removed',
  'the creator check is removed',
  'the own-assignment check is removed',
  'inTeam is taken as truthy, not strictly true',
  'the admin check is removed',
  'an employee who is not assigned is let through',
  'the own-assignment check compares against the creator, not the assignee',
  'an employee who is not assigned is refused with the wrong reason',
  'the team check is inverted',
  'a manager is let through without being in the team',
];

// Replace ONE line of the rule by its content. Only lines inside
// mayChangeStatus are touched, so the same words elsewhere are left alone.
const mutateLine = (text, find, replace) => {
  const start = text.indexOf('const mayChangeStatus = ');
  if (start < 0) return null;
  const end = text.indexOf('\n};', start);
  const head = text.slice(0, start);
  const body = text.slice(start, end);
  const tail = text.slice(end);
  const lines = body.split('\n');
  const at = lines.findIndex((l) => l.trim() === find);
  if (at < 0) return null;
  const indent = lines[at].slice(0, lines[at].length - lines[at].trimStart().length);
  const was = lines[at];
  lines[at] = replace === '' ? '' : indent + replace;
  const out = head + lines.join('\n') + tail;
  return out === text ? null : { mutated: out, replaced: was };
};

let ran = 0;
let caught = 0;
let skipped = 0;
const survivors = [];

MUTATIONS.forEach(([find, replace], index) => {
  const label = LABELS[index];
  const result = mutateLine(source, find, replace);
  if (!result) {
    skipped++;
    console.log(`  SKIP      ${label}   (line not found inside mayChangeStatus: "${find}"; update this list)`);
    return;
  }
  ran++;

  // A small tree with the same shape as the server's, holding only what the
  // test loads. node_modules is not copied: this sits inside the server folder,
  // so Node finds the real one by walking up.
  const dir = fs.mkdtempSync(path.join(server, '.mutate-'));
  fs.mkdirSync(path.join(dir, 'services'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests', 'unit'), { recursive: true });
  for (const folder of ['models', 'utils', 'config']) {
    fs.cpSync(path.join(server, folder), path.join(dir, folder), { recursive: true });
  }
  for (const name of fs.readdirSync(path.join(server, 'services'))) {
    if (name === 'task.service.js') fs.writeFileSync(path.join(dir, 'services', name), result.mutated);
    else fs.copyFileSync(path.join(server, 'services', name), path.join(dir, 'services', name));
  }
  const testFile = path.join(dir, 'tests', 'unit', 'task-access.test.js');
  fs.copyFileSync(path.join(__dirname, 'task-access.test.js'), testFile);

  try {
    execFileSync(process.execPath, [testFile], { stdio: 'pipe' });
    survivors.push(label);
    console.log(`  SURVIVED  ${label}   (the tests still pass with the rule broken)`);
  } catch (e) {
    caught++;
    console.log(`  caught    ${label}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A mutation that could not be run proves nothing, so it fails the check too:
// a half-run check must not be able to print a clean score.
console.log(`\n${caught} of ${MUTATIONS.length} mutations caught (${ran} run, ${skipped} could not be run)`);
for (const s of survivors) console.log(`  NOT caught: ${s}`);
process.exit(survivors.length === 0 && skipped === 0 ? 0 : 1);
