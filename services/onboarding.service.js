// The first-time welcome guide: what a new user has to do every day, in the
// order they have to do it. The text lives here, on the server, so the one-time
// guide and the "How it works" page can never disagree.
//
// No clock times appear in the guide, by request: not the attendance deadline,
// not the missed-task time. The rules are described by what happens ("in the
// morning", "at the end of the day"), which also means the text cannot go stale
// if a time is ever changed.
// Each step may carry a link to where the thing is done.

const clock = require('../utils/clock');

// Employees and managers: the three things that happen every working day.
// Marking attendance comes first, because it is the only one with a deadline
// in the morning and the only one that cannot be fixed without an admin.
const dailySteps = () => [
  {
    key: 'attendance',
    title: 'Mark yourself present',
    icon: 'CalendarCheck',
    text: 'Use the button at the top of the screen on every working day. Do it when you start work, in the morning.',
    note: 'Later in the day the button locks and you are recorded as Absent. Only an admin can change that afterwards.',
    link: null,
  },
  {
    key: 'tasks',
    title: 'Keep your tasks up to date',
    icon: 'CheckSquare',
    text: 'Your tasks for the day are on the Today tab with their times. As you work, change each task to In progress, then to Completed when it is done.',
    note: 'A task still not completed at the end of the day is recorded as Missed. It does not move to the next day.',
    link: { label: 'Open Today', to: '/employee/today' },
  },
  {
    key: 'worklog',
    title: 'Fill in your daily worklog',
    icon: 'FileText',
    text: 'Add what you worked on and for how long, then submit the report before you leave. Your manager cannot see it until you submit.',
    note: null,
    link: { label: 'Open Daily Worklog', to: null }, // filled in per role below
  },
];

const forEmployee = () => ({
  heading: 'Welcome to Worklog Pro',
  subheading: 'Three things to do every working day.',
  steps: dailySteps().map((s) =>
    s.key === 'worklog' ? { ...s, link: { label: 'Open Daily Worklog', to: '/employee/worklog' } } : s
  ),
});

// A manager does the employee's day too: they mark attendance, update their own
// tasks and submit their own worklog, and also look after a team.
const forManager = () => ({
  heading: 'Welcome to Worklog Pro',
  subheading: 'What to do each day, as a manager.',
  steps: [
    ...dailySteps().map((s) =>
      s.key === 'worklog' ? { ...s, link: { label: 'Open My Daily Worklog', to: '/manager/worklog' } } : s
    ),
    {
      key: 'team',
      title: "Assign and track your team's tasks",
      icon: 'LayoutDashboard',
      text: 'Create tasks with a date and time slot and assign them to people in your team. The Team Dashboard shows who has submitted today and who has not.',
      note: "You can see a team member's worklog only after they submit it, never their draft.",
      link: { label: 'Open Assign & Track Tasks', to: '/manager/tasks' },
    },
  ],
});

const forAdmin = () => ({
  heading: 'Welcome to Worklog Pro',
  subheading: 'A short guide to running the system.',
  steps: [
    {
      key: 'users',
      title: 'Add your people',
      icon: 'Users',
      text: 'Create an account for each person with their role and department. Give them their email and starting password; they change it after signing in.',
      note: 'Then set each manager\'s team with Configure Scope, or they cannot assign tasks to anyone.',
      link: { label: 'Open Users', to: '/admin/users' },
    },
    {
      key: 'attendance',
      title: 'Check attendance',
      icon: 'CalendarCheck',
      text: 'People mark themselves present every day, in the morning. Anyone who has not by the middle of the day is recorded as Absent, and only an admin can change it.',
      note: 'Add company off days on the same page. Nobody marks attendance on an off day.',
      link: { label: 'Open Attendance', to: '/admin/attendance' },
    },
    {
      key: 'reports',
      title: 'Review worklogs',
      icon: 'FileText',
      text: 'Submitted daily reports are in All Submitted Reports. A submitted report is locked; a correction is recorded in the audit log and needs a reason.',
      note: 'The Submission Timeline shows, for each day, who submitted and who was absent or on leave.',
      link: { label: 'Open Submission Timeline', to: '/admin/submission-timeline' },
    },
  ],
});

const GUIDE_FOR_ROLE = { EMPLOYEE: forEmployee, MANAGER: forManager, ADMIN: forAdmin };

// Everything the guide needs, for one signed-in user. No clock times are sent:
// the guide does not show them, so it is not given any.
const getGuide = (user) => ({
  role: user.role,
  ...(GUIDE_FOR_ROLE[user.role] || forEmployee)(),
  today: clock.companyToday(),
  // null until this person has finished the guide once.
  completed_at: user.onboarding_completed_at || null,
});

// Marks the guide as finished. Idempotent: finishing twice keeps the first time.
const complete = async (user) => {
  if (user.onboarding_completed_at) {
    return { completed_at: user.onboarding_completed_at };
  }
  const row = await user.update({ onboarding_completed_at: new Date() });
  return { completed_at: row.onboarding_completed_at };
};

module.exports = { getGuide, complete };
