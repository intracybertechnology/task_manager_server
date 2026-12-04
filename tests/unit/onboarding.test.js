// Pure unit tests for the welcome guide and the "How it works" reference.
// No database needed. Run: node tests/unit/onboarding.test.js
//
// The last section reads the real sidebar (AppLayout.jsx) and the real route
// table (AppRoutes.jsx) and checks the reference against them, so a page added
// to the app without being documented fails this test.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { getGuide } = require('../../services/onboarding.service');

let passed = 0;
let failed = 0;

const test = (label, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${label}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL ${label}\n       ${err.message}`);
  }
};

const ROLES = ['EMPLOYEE', 'MANAGER', 'ADMIN'];
const asOf = (role) => ({ role, onboarding_completed_at: null });
const textOf = (s) => `${s.title} ${s.text} ${s.note || ''}`;
const everyTopic = (guide) => guide.topics.flatMap((g) => g.items);
const everyLink = (guide) => [
  ...guide.steps.filter((s) => s.link).map((s) => s.link),
  ...everyTopic(guide).filter((t) => t.link).map((t) => t.link),
];
// A clock time written anywhere in a sentence: "11:55", "23:00", "9:30".
const CLOCK_TIME = /\b\d{1,2}:\d{2}\b/;

// ── every role gets a usable guide and reference ──────────────────────────────
for (const role of ROLES) {
  test(`${role}: guide steps have the fields the page renders`, () => {
    const guide = getGuide(asOf(role));
    assert.ok(guide.steps.length >= 3, 'expected at least three steps');
    for (const s of guide.steps) {
      assert.ok(s.key && s.title && s.text, `step is missing key, title or text: ${JSON.stringify(s)}`);
      if (s.link) assert.ok(s.link.label && s.link.to?.startsWith('/'), `incomplete link on "${s.title}"`);
    }
  });

  test(`${role}: reference is grouped, and every topic has the fields the page renders`, () => {
    const { topics } = getGuide(asOf(role));
    assert.ok(topics.length >= 2, 'expected at least two groups');
    for (const g of topics) {
      assert.ok(g.group && Array.isArray(g.items) && g.items.length > 0, `bad group: ${JSON.stringify(g)}`);
      for (const t of g.items) {
        assert.ok(t.key && t.title && t.text, `topic is missing key, title or text: ${JSON.stringify(t)}`);
        if (t.link) {
          assert.ok(
            t.link.label && typeof t.link.to === 'string' && t.link.to.startsWith('/'),
            `link for "${t.title}" is incomplete: ${JSON.stringify(t.link)}`
          );
        }
      }
    }
  });

  test(`${role}: guide step keys and topic keys are unique (React lists key on them)`, () => {
    const guide = getGuide(asOf(role));
    const keys = [...guide.steps.map((s) => s.key), ...everyTopic(guide).map((t) => t.key)];
    assert.strictEqual(new Set(keys).size, keys.length, `duplicate keys: ${keys.join(', ')}`);
  });

  test(`${role}: every icon name is one the page can draw`, () => {
    // The names the guide component imports. Keep in step with its ICONS map
    // (client/src/components/ui/how-it-works.jsx).
    const DRAWABLE = [
      'CalendarCheck', 'CheckSquare', 'FileText', 'Users', 'LayoutDashboard', 'Sun', 'Clock', 'Calendar',
      'Bell', 'KeyRound', 'Building2', 'Tags', 'Repeat', 'AlertTriangle', 'UserX', 'CalendarDays', 'ShieldAlert',
      'BellRing', 'Network',
    ];
    const guide = getGuide(asOf(role));
    for (const s of [...guide.steps, ...everyTopic(guide)]) {
      assert.ok(DRAWABLE.includes(s.icon), `"${s.title}" uses icon "${s.icon}", which the page cannot draw`);
    }
  });

  test(`${role}: no step or topic shows a clock time`, () => {
    const guide = getGuide(asOf(role));
    for (const s of [...guide.steps, ...everyTopic(guide)]) {
      assert.ok(!CLOCK_TIME.test(textOf(s)), `"${s.title}" shows a clock time: ${textOf(s)}`);
    }
  });

  test(`${role}: guide is not marked complete until the person finishes it`, () => {
    assert.strictEqual(getGuide(asOf(role)).completed_at, null);
  });
}

test('an unknown role gets a guide and a reference rather than none', () => {
  const guide = getGuide({ role: 'SOMETHING_ELSE' });
  assert.ok(guide.steps.length >= 3);
  assert.ok(guide.topics.length >= 2);
});

test('no clock time is sent to the page at all, in any text field', () => {
  // Only today's date (2026-12-02) is time-like, and it is not a clock time.
  const json = JSON.stringify(ROLES.map((r) => getGuide(asOf(r)))).replace(/\d{4}-\d{2}-\d{2}/g, 'DATE');
  const found = json.match(CLOCK_TIME);
  assert.ok(found === null, `a clock time is still being sent: ${found && found[0]}`);
});

// ── the one-time guide keeps its shape ────────────────────────────────────────
test('attendance is the first step, because it is the one with a morning deadline', () => {
  assert.strictEqual(getGuide(asOf('EMPLOYEE')).steps[0].key, 'guide-attendance');
  assert.strictEqual(getGuide(asOf('MANAGER')).steps[0].key, 'guide-attendance');
});

test('the attendance deadline is described without a time, and still says it is final', () => {
  const step = getGuide(asOf('EMPLOYEE')).steps.find((s) => s.key === 'guide-attendance');
  assert.ok(/morning/i.test(step.text), 'does not say when to mark: ' + step.text);
  assert.ok(/Absent/.test(step.note), 'does not say what happens if they do not');
  assert.ok(/admin/i.test(step.note), 'does not say who can change it');
});

test('the admin guide stays at three steps and never tells an admin to mark attendance', () => {
  const admin = getGuide(asOf('ADMIN'));
  assert.strictEqual(admin.steps.length, 3, 'the first-run admin guide should stay short');
  assert.ok(
    !admin.steps.some((s) => s.key === 'guide-attendance' && /yourself/i.test(textOf(s))),
    'admin step reads as if the admin marks themselves present'
  );
});

test('the manager guide covers the team duties on top of the daily ones', () => {
  const keys = getGuide(asOf('MANAGER')).steps.map((s) => s.key);
  for (const k of ['guide-attendance', 'guide-tasks', 'guide-worklog', 'guide-team']) {
    assert.ok(keys.includes(k), `missing "${k}"`);
  }
});

// ── links go only to pages the role can open ─────────────────────────────────
{
  const client = path.join(__dirname, '..', '..', '..', 'client', 'src');
  const read = (f) => fs.readFileSync(path.join(client, f), 'utf8');

  // What each role may open, read from the real route table.
  const routesSource = read('routes/AppRoutes.jsx');
  const ROUTE = /path="([^"]+)"[\s\S]*?allowedRoles=\{\[([^\]]*)\]\}/g;
  const allowedFor = { EMPLOYEE: [], MANAGER: [], ADMIN: [] };
  for (const m of routesSource.matchAll(ROUTE)) {
    for (const role of m[2].match(/'[A-Z]+'/g) || []) allowedFor[role.replace(/'/g, '')].push('/' + m[1]);
  }
  // "change-password" and the role's own route have no allowedRoles list.
  for (const role of ROLES) allowedFor[role].push('/change-password');
  allowedFor.EMPLOYEE.push('/employee/tasks');
  allowedFor.MANAGER.push('/manager/dashboard');
  allowedFor.ADMIN.push('/admin/dashboard');

  test('could read the route table (the link checks below depend on it)', () => {
    assert.ok(allowedFor.ADMIN.includes('/admin/audit-logs'), 'admin routes were not read');
    assert.ok(allowedFor.EMPLOYEE.includes('/employee/history'), 'employee routes were not read');
    assert.ok(allowedFor.MANAGER.includes('/manager/worklogs'), 'manager routes were not read');
  });

  for (const role of ROLES) {
    test(`${role}: every link goes to a page this role can open`, () => {
      for (const link of everyLink(getGuide(asOf(role)))) {
        assert.ok(allowedFor[role].includes(link.to), `"${link.label}" goes to ${link.to}, which ${role} cannot open`);
      }
    });
  }

  // The sidebar: every NavLink the role is shown, read from the real layout.
  const layoutSource = read('components/layout/AppLayout.jsx');

  // Each role's block in the layout: the NavLinks between that role's comment
  // and the next one. The admin block ends at the shared footer's comment
  // (Change Password, Sign Out), which follows it.
  const startOf = (role) => layoutSource.indexOf(`/* ${role} Navigation */`);
  const startOfFooter = layoutSource.indexOf('Footer with help and logout');
  const NAV_ROLES = ['Employee', 'Manager', 'Admin'];
  const sidebarFor = {};
  NAV_ROLES.forEach((name, i) => {
    const from = startOf(name);
    assert.ok(from >= 0, `could not find the ${name} section of the sidebar`);
    const to = i + 1 < NAV_ROLES.length ? startOf(NAV_ROLES[i + 1]) : startOfFooter;
    assert.ok(to > from, `could not find the end of the ${name} section of the sidebar`);
    const block = layoutSource.slice(from, to);
    sidebarFor[name.toUpperCase()] = [...block.matchAll(/\bto="([^"]+)"/g)].map((m) => m[1]);
  });
  // The shared footer entry.
  for (const role of ROLES) sidebarFor[role].push('/change-password');

  test('read the sidebar as expected (5 employee, 5 manager, 12 admin pages + password)', () => {
    assert.deepStrictEqual(sidebarFor.EMPLOYEE, [
      '/employee/today', '/employee/tasks', '/employee/worklog', '/employee/history', '/employee/attendance',
      '/change-password',
    ]);
    assert.deepStrictEqual(sidebarFor.MANAGER, [
      '/manager/dashboard', '/manager/tasks', '/manager/worklog', '/manager/worklogs', '/employee/attendance',
      '/change-password',
    ]);
    assert.deepStrictEqual(sidebarFor.ADMIN, [
      '/admin/dashboard', '/admin/tasks', '/admin/users', '/admin/departments', '/admin/categories',
      '/admin/worklogs', '/admin/submission-timeline', '/admin/attendance', '/admin/attendance/history',
      '/admin/recurring', '/admin/missed', '/admin/audit-logs', '/change-password',
    ]);
  });

  for (const role of ROLES) {
    test(`${role}: every sidebar page is in the reference`, () => {
      const documented = new Set(everyLink(getGuide(asOf(role))).map((l) => l.to));
      const missing = sidebarFor[role].filter((to) => !documented.has(to));
      assert.strictEqual(missing.length, 0, `sidebar pages not in the reference: ${missing.join(', ')}`);
    });
  }
}

// ── the "finished" flag ───────────────────────────────────────────────────────
test('a person who finished once is reported with the time they finished', () => {
  const at = new Date('2026-12-02T10:00:00Z');
  assert.strictEqual(getGuide({ role: 'EMPLOYEE', onboarding_completed_at: at }).completed_at.getTime(), at.getTime());
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
