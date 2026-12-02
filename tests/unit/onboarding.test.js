// Pure unit tests for the welcome-guide content. No database needed: every
// service it touches reads env at require time and nothing else.
// Run: node tests/unit/onboarding.test.js

const assert = require('assert');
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

const asOf = (role) => ({ role, onboarding_completed_at: null });
const textOf = (step) => `${step.title} ${step.text} ${step.note || ''}`;
const everyStep = (guide) => guide.steps;
// A clock time written anywhere in a sentence: "11:55", "23:00", "9:30".
const CLOCK_TIME = /\b\d{1,2}:\d{2}\b/;

// ── every role gets a usable guide ────────────────────────────────────────────
for (const role of ['EMPLOYEE', 'MANAGER', 'ADMIN']) {
  test(`${role}: has steps, and every step has the fields the page renders`, () => {
    const guide = getGuide(asOf(role));
    assert.ok(guide.steps.length >= 3, 'expected at least three steps');
    for (const s of guide.steps) {
      assert.ok(s.key && s.title && s.text, `step is missing key, title or text: ${JSON.stringify(s)}`);
      assert.ok(typeof s.text === 'string' && s.text.length > 0);
      // A link must be complete: a label with nowhere to go renders a dead button.
      if (s.link) {
        assert.ok(s.link.label && typeof s.link.to === 'string' && s.link.to.startsWith('/'),
          `link for "${s.title}" is incomplete: ${JSON.stringify(s.link)}`);
      }
    }
  });

  test(`${role}: step keys are unique (React lists key on them)`, () => {
    const keys = everyStep(getGuide(asOf(role))).map((s) => s.key);
    assert.strictEqual(new Set(keys).size, keys.length, `duplicate keys: ${keys.join(', ')}`);
  });

  test(`${role}: guide is not marked complete until the person finishes it`, () => {
    assert.strictEqual(getGuide(asOf(role)).completed_at, null);
  });

  test(`${role}: an unknown role falls back to a guide rather than none`, () => {
    const guide = getGuide({ role: 'SOMETHING_ELSE' });
    assert.ok(guide.steps.length >= 3);
  });
}

// ── no clock times anywhere in the guide ──────────────────────────────────────
for (const role of ['EMPLOYEE', 'MANAGER', 'ADMIN']) {
  test(`${role}: no step shows a clock time`, () => {
    for (const s of everyStep(getGuide(asOf(role)))) {
      assert.ok(!CLOCK_TIME.test(textOf(s)), `"${s.title}" shows a clock time: ${textOf(s)}`);
    }
  });
}

test('no clock time is sent to the page at all, in any field', () => {
  const json = JSON.stringify(['EMPLOYEE', 'MANAGER', 'ADMIN'].map((r) => getGuide(asOf(r))));
  // The only time-like value allowed is today's date (2026-12-02), which is not a clock time.
  const withoutDates = json.replace(/\d{4}-\d{2}-\d{2}/g, 'DATE');
  const found = withoutDates.match(CLOCK_TIME);
  assert.ok(found === null, `a clock time is still being sent: ${found && found[0]}`);
});

test('the attendance deadline is described without a time, and still says it is final', () => {
  const step = getGuide(asOf('EMPLOYEE')).steps.find((s) => s.key === 'attendance');
  assert.ok(/morning/i.test(step.text), 'does not say when to mark: ' + step.text);
  assert.ok(/Absent/.test(step.note), 'does not say what happens if they do not');
  assert.ok(/admin/i.test(step.note), 'does not say who can change it');
});

test('attendance is the first step, because it is the one with a morning deadline', () => {
  assert.strictEqual(getGuide(asOf('EMPLOYEE')).steps[0].key, 'attendance');
  assert.strictEqual(getGuide(asOf('MANAGER')).steps[0].key, 'attendance');
});

test('the missed-task rule is described without a time', () => {
  const step = getGuide(asOf('EMPLOYEE')).steps.find((s) => s.key === 'tasks');
  assert.ok(/end of the day/i.test(step.note), 'does not say when a task is missed: ' + step.note);
  assert.ok(/Missed/.test(step.note), 'does not say what happens');
});

// ── nothing in the guide is wrong about who can do what ──────────────────────
test('admin guide never tells an admin to mark attendance', () => {
  const steps = everyStep(getGuide(asOf('ADMIN')));
  assert.ok(!steps.some((s) => s.key === 'attendance' && /yourself/i.test(textOf(s))),
    'admin step reads as if the admin marks themselves present');
});

test('employee and manager links only go to pages their role can open', () => {
  const allowedPrefix = { EMPLOYEE: ['/employee/'], MANAGER: ['/employee/', '/manager/'] };
  for (const [role, prefixes] of Object.entries(allowedPrefix)) {
    for (const s of everyStep(getGuide(asOf(role)))) {
      if (!s.link) continue;
      assert.ok(prefixes.some((p) => s.link.to.startsWith(p)),
        `${role} link "${s.link.label}" goes to ${s.link.to}, which that role cannot open`);
    }
  }
});

test('admin links only go to admin pages', () => {
  for (const s of everyStep(getGuide(asOf('ADMIN')))) {
    if (s.link) assert.ok(s.link.to.startsWith('/admin/'), `admin link goes to ${s.link.to}`);
  }
});

test('manager guide covers the team duties on top of the daily ones', () => {
  const keys = everyStep(getGuide(asOf('MANAGER'))).map((s) => s.key);
  for (const k of ['attendance', 'tasks', 'worklog']) {
    assert.ok(keys.includes(k), `manager guide is missing the daily step "${k}"`);
  }
  assert.ok(keys.includes('team'), 'manager guide is missing the team step');
});

// ── the "finished" flag ───────────────────────────────────────────────────────
test('a person who finished once is reported with the time they finished', () => {
  const at = new Date('2026-12-02T10:00:00Z');
  assert.strictEqual(getGuide({ role: 'EMPLOYEE', onboarding_completed_at: at }).completed_at.getTime(), at.getTime());
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
