// The first-time welcome guide and the "How it works" reference.
//
// Two things come from here:
//   guide  - a short list of steps shown once, by itself, to someone who has
//            never finished it. It covers only what that role must do first.
//   topics - the full reference, grouped by theme, covering every page the
//            role can open. Opened any time from "How it works" in the sidebar.
//
// The text lives on the server so every copy of the app shows the same words.
//
// No clock times appear in any of it, by request. Rules are described by what
// happens ("in the morning", "at the end of the day"), which also means the
// text cannot go stale if a time is ever changed.
//
// Every step and topic may carry a link to where the thing is done. The link
// must be a page that role is allowed to open; a test checks this.

const clock = require('../utils/clock');

// ── Step shape ────────────────────────────────────────────────────────────────
//   key     unique, used by the page to key lists
//   title   short name
//   icon    one of the names the page knows how to draw
//   text    what it is and what to do
//   note    optional: the rule that catches people out
//   link    optional: { label, to }

// ── Employee and manager: the daily routine ───────────────────────────────────
// Punching in comes first, because it is the only one with a deadline in the
// morning and the only one that cannot be fixed without an admin.
const dailySteps = ({ worklogLink }) => [
  {
    key: 'attendance',
    title: 'Punch in',
    icon: 'CalendarCheck',
    text: 'Use the Punch In button at the top of the screen on every working day. Do it when you start work, in the morning, and a timer starts.',
    note: 'Punch out before you leave, and your time at the office for the day is recorded. Later in the day the button locks and you are recorded as Absent. Only an admin can change that afterwards.',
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
    link: worklogLink,
  },
];

// ── Employee: every page ──────────────────────────────────────────────────────
const employeeTopics = () => [
  {
    group: 'Every day',
    items: [
      {
        key: 'today',
        title: 'Today',
        icon: 'Sun',
        text: 'Your schedule for the day in time order, in two tabs: tasks that repeat, and tasks assigned to you. The progress bar shows how many are done.',
        note: 'Change a task\'s status from its row, or open the task to add a comment or move its time.',
        link: { label: 'Open Today', to: '/employee/today' },
      },
      {
        key: 'my-tasks',
        title: 'My Tasks',
        icon: 'CheckSquare',
        text: 'Everything assigned to you, not only today\'s. Switch between Open, Completed and All, and search or sort the list.',
        note: 'A task with a due date in the past shows as overdue. Open the task to update your progress.',
        link: { label: 'Open My Tasks', to: '/employee/tasks' },
      },
      {
        key: 'worklog',
        title: 'Daily Worklog',
        icon: 'Clock',
        text: 'Add an entry for each thing you worked on: pick a category, describe it, and set the time in steps of 30 minutes. You can attach an entry to one of your tasks or log it as general work.',
        note: 'Tasks you completed today are offered as entries, so you do not have to type them again. Submit the report at the end of the day: a submitted report is locked and only an admin can correct it.',
        link: { label: 'Open Daily Worklog', to: '/employee/worklog' },
      },
      {
        key: 'history',
        title: 'Submitted Reports',
        icon: 'Calendar',
        text: 'Your past daily reports by date, with the time logged on each. Open one to see its entries.',
        note: null,
        link: { label: 'Open Submitted Reports', to: '/employee/history' },
      },
      {
        key: 'move-task',
        title: 'Moving a task to another time',
        icon: 'Clock',
        text: 'If a task\'s time does not fit your day, open the task and change its scheduled time. The new time must be inside working hours.',
        note: 'For a task that repeats, the change applies to that day only. Your manager and the admins are told about the change.',
        link: null,
      },
      {
        key: 'my-attendance',
        title: 'My Attendance',
        icon: 'CalendarCheck',
        text: 'Your punch in and punch out times for each day, a month at a time, with the time you spent at the office. Breaks are included.',
        note: 'A day marked Miss-punch means you punched in but did not punch out, so no time was recorded for it.',
        link: { label: 'Open My Attendance', to: '/employee/attendance' },
      },
    ],
  },
  {
    group: 'Staying informed',
    items: [
      {
        key: 'notifications',
        title: 'Notifications',
        icon: 'Bell',
        text: 'The bell at the top of the screen lists when a task is assigned to you, when someone comments on your task, and reminders to punch in.',
        note: null,
        link: null,
      },
      {
        key: 'account',
        title: 'Your account',
        icon: 'KeyRound',
        text: 'Change your password at any time from the bottom of the menu.',
        note: 'You are signed out after a long time with no activity, as a safety measure.',
        link: { label: 'Open Change Password', to: '/change-password' },
      },
    ],
  },
];

// ── Manager: every page ───────────────────────────────────────────────────────
const managerTopics = () => [
  {
    group: 'Your own day',
    items: [
      {
        key: 'today',
        title: 'Today',
        icon: 'Sun',
        text: 'Your own tasks for the day in time order. Change a task\'s status from its row, or open it to comment or move its time.',
        note: null,
        link: { label: 'Open Today', to: '/manager/today' },
      },
      {
        key: 'my-worklog',
        title: 'My Daily Worklog',
        icon: 'Clock',
        text: 'Your own daily report, separate from your team\'s. Add entries in steps of 30 minutes and submit before you leave.',
        note: 'A submitted report is locked. Only an admin can correct it.',
        link: { label: 'Open My Daily Worklog', to: '/manager/worklog' },
      },
      {
        key: 'my-attendance',
        title: 'My Attendance',
        icon: 'CalendarCheck',
        text: 'Your own punch in and punch out times for each day, a month at a time, with the time you spent at the office. Breaks are included.',
        note: 'A day marked Miss-punch means you punched in but did not punch out, so no time was recorded for it.',
        link: { label: 'Open My Attendance', to: '/employee/attendance' },
      },
    ],
  },
  {
    group: 'Your team',
    items: [
      {
        key: 'team-dashboard',
        title: 'Team Dashboard',
        icon: 'LayoutDashboard',
        text: 'One view of your team: how many people, tasks in progress, overdue tasks, and who has submitted a report today. Punch Times Today shows who has punched in, who is still working, and who has punched out.',
        note: 'The people listed are those an admin has added to your team. Time at office includes breaks.',
        link: { label: 'Open Team Dashboard', to: '/manager/dashboard' },
      },
      {
        key: 'assign-tasks',
        title: 'Assign & Track Tasks',
        icon: 'CheckSquare',
        text: 'Create a task with a title, instructions, priority and optional date, then choose who it is for. Open a task to see each person\'s progress and to comment.',
        note: 'You can assign only to people in your team. Each person has their own status on a task, so one person finishing does not finish it for everyone.',
        link: { label: 'Open Assign & Track Tasks', to: '/manager/tasks' },
      },
      {
        key: 'followups',
        title: 'Follow-ups',
        icon: 'BellRing',
        text: 'In a task, under the comments, set a Follow up date with an optional note. On that day you get one notification to come back to the task. Use the "Follow-ups due" filter to see them all at once.',
        note: 'A follow-up is your own reminder. The people assigned are not told about it. It ends when you mark it done, or when everyone on the task has completed. If the date is an off day, the reminder comes on the next working day.',
        link: { label: 'Open Assign & Track Tasks', to: '/manager/tasks' },
      },
      {
        key: 'team-worklogs',
        title: 'Team Worklogs',
        icon: 'FileText',
        text: 'The submitted daily reports from your team. Filter by person and open a report to read its entries.',
        note: 'You can see a report only after it is submitted. A draft stays private to its owner.',
        link: { label: 'Open Team Worklogs', to: '/manager/worklogs' },
      },
    ],
  },
  {
    group: 'Staying informed',
    items: [
      {
        key: 'notifications',
        title: 'Notifications',
        icon: 'Bell',
        text: 'The bell at the top of the screen tells you when someone in your team changes a task\'s status or time, or comments on a task.',
        note: null,
        link: null,
      },
      {
        key: 'account',
        title: 'Your account',
        icon: 'KeyRound',
        text: 'Change your password at any time from the bottom of the menu.',
        note: 'You are signed out after a long time with no activity, as a safety measure.',
        link: { label: 'Open Change Password', to: '/change-password' },
      },
    ],
  },
];

// ── Admin: every page ─────────────────────────────────────────────────────────
const adminTopics = () => [
  {
    group: 'Set up once',
    items: [
      {
        key: 'users',
        title: 'Users & Team Scope',
        icon: 'Users',
        text: 'Create an account for each person with their role and department. From the same list you can reset a password, open a person\'s full record, change a role, or deactivate an account.',
        note: 'The Manager column shows who each person reports to. Tick "Without a manager" to find people no manager can assign work to, then use Configure Scope next to a manager to add them.',
        link: { label: 'Open Users & Team Scope', to: '/admin/users' },
      },
      {
        key: 'team-scope',
        title: 'Setting a manager\'s team',
        icon: 'Network',
        text: 'Configure Scope lists the active employees a manager does not yet lead. Tick as many as you need, add a whole department at once, or search, then save once. Each person can have only one manager.',
        note: 'Ticking someone who is already under another manager moves them. You are told who will move before you save. Deactivating a manager, or changing their role, leaves their people with no manager, and you are told who.',
        link: { label: 'Open Users & Team Scope', to: '/admin/users' },
      },
      {
        key: 'departments',
        title: 'Departments & Projects',
        icon: 'Building2',
        text: 'Departments group people; each person belongs to one. Projects group tasks and worklog entries, and a project can be Active, On Hold or Completed.',
        note: 'A recurring task can be given to a whole department, so set up departments first.',
        link: { label: 'Open Departments & Projects', to: '/admin/departments' },
      },
      {
        key: 'categories',
        title: 'Worklog Categories',
        icon: 'Tags',
        text: 'The types of work people choose when they log time, such as Development or Meeting.',
        note: 'A deactivated category stays on old entries but cannot be picked for new ones.',
        link: { label: 'Open Worklog Categories', to: '/admin/categories' },
      },
      {
        key: 'work-schedule',
        title: 'Work Schedule',
        icon: 'Clock',
        text: 'The working hours and breaks for the company, found on the Attendance page under Work Schedule. Task end times are calculated from it, skipping breaks.',
        note: 'Changing it affects task times from then on.',
        link: { label: 'Open Attendance & Off Days', to: '/admin/attendance' },
      },
    ],
  },
  {
    group: 'Work',
    items: [
      {
        key: 'tasks',
        title: 'Tasks & Assignments',
        icon: 'CheckSquare',
        text: 'Create tasks and assign them to anyone in the company. The list shows every task with each person\'s progress, and opens for details and comments.',
        note: 'To reuse a task you assign often, pick it from the task library at the top of the form.',
        link: { label: 'Open Tasks & Assignments', to: '/admin/tasks' },
      },
      {
        key: 'recurring',
        title: 'Recurring Tasks',
        icon: 'Repeat',
        text: 'A template creates the same task automatically on the days you choose: every day, on set weekdays, or on a day of the month. Give it a time and duration, and choose a department or named people.',
        note: 'Tasks are created overnight and again at each person\'s sign-in. Company off days are skipped, and so are people on leave. Stopping a template keeps the tasks it already made.',
        link: { label: 'Open Recurring Tasks', to: '/admin/recurring' },
      },
      {
        key: 'missed',
        title: 'Missed Tasks',
        icon: 'AlertTriangle',
        text: 'At the end of each day, tasks dated that day and still not completed are recorded as Missed. This page lists them by person, for any date.',
        note: 'Reassign makes a new task for someone. The missed one stays on record.',
        link: { label: 'Open Missed Tasks', to: '/admin/missed' },
      },
    ],
  },
  {
    group: 'Attendance',
    items: [
      {
        key: 'attendance-board',
        title: "Today's Attendance",
        icon: 'CalendarCheck',
        text: 'Everyone on one board, under Present, Not yet marked or Absent. Change any person\'s status with the menu beside their name; the change is recorded in the audit log.',
        note: 'People mark themselves present in the morning. Anyone not marked later in the day is recorded as Absent, and only an admin can change it.',
        link: { label: 'Open Attendance & Off Days', to: '/admin/attendance' },
      },
      {
        key: 'off-days',
        title: 'Company Off Days',
        icon: 'Sun',
        text: 'Weekly offs and holidays for the whole company. Mark All Sundays adds them for a month at once.',
        note: 'On an off day nobody marks attendance, no recurring tasks are created, and nobody is recorded as absent or missed.',
        link: { label: 'Open Attendance & Off Days', to: '/admin/attendance' },
      },
      {
        key: 'absences',
        title: 'Individual Absences',
        icon: 'UserX',
        text: 'Record leave, a half day or an absence for one person on one date.',
        note: 'Someone on leave is not given recurring tasks that day, and their unfinished tasks are not recorded as Missed.',
        link: { label: 'Open Attendance & Off Days', to: '/admin/attendance' },
      },
      {
        key: 'attendance-history',
        title: 'Attendance History',
        icon: 'CalendarCheck',
        text: 'Punch in and punch out times for the whole company, a month at a time. Start with everyone, then choose a person to see their days. Filter by department.',
        note: 'A Miss-punch means the person punched in but did not punch out, so no time was recorded for that day. Time at office includes breaks, and a punch cannot be changed from this page.',
        link: { label: 'Open Attendance History', to: '/admin/attendance/history' },
      },
    ],
  },
  {
    group: 'Reports',
    items: [
      {
        key: 'overview',
        title: 'Overview & Metrics',
        icon: 'LayoutDashboard',
        text: 'The company at a glance for a chosen date: attendance today, who has and has not submitted a report, task completion by department, and hours by project and department.',
        note: 'The numbers update on their own while the page is open.',
        link: { label: 'Open Overview & Metrics', to: '/admin/dashboard' },
      },
      {
        key: 'submission-timeline',
        title: 'Submission Timeline',
        icon: 'CalendarDays',
        text: 'A grid of people and days. Each cell shows whether a report was submitted, is missing, or the day was an off day, an absence, leave or a half day.',
        note: 'The rate counts only working days, so off days and absences do not count against anyone. Click a person\'s name to open their full record.',
        link: { label: 'Open Submission Timeline', to: '/admin/submission-timeline' },
      },
      {
        key: 'worklogs',
        title: 'All Submitted Reports',
        icon: 'FileText',
        text: 'Every submitted daily report in the company. Filter by person, department, date and status.',
        note: 'A submitted report is locked. Audited Correction changes the entries and requires a reason, which is kept with the report.',
        link: { label: 'Open All Submitted Reports', to: '/admin/worklogs' },
      },
      {
        key: 'audit-logs',
        title: 'Audit Logs',
        icon: 'ShieldAlert',
        text: 'A record of important actions: sign-ins, changes to users and tasks, attendance changes, corrections to reports and the night-time jobs. Each line shows who did it and when.',
        note: 'Lines cannot be changed or removed.',
        link: { label: 'Open Audit Logs', to: '/admin/audit-logs' },
      },
    ],
  },
  {
    group: 'Your account',
    items: [
      {
        key: 'account',
        title: 'Change Password',
        icon: 'KeyRound',
        text: 'Change your own password at any time from the bottom of the menu.',
        note: 'You are signed out after a long time with no activity, as a safety measure.',
        link: { label: 'Open Change Password', to: '/change-password' },
      },
    ],
  },
];

// ── The one-time guide for each role ──────────────────────────────────────────
// A guide step and a reference topic may describe the same page, so the step
// keys are prefixed to keep every key unique across both lists.
const guideStep = (s) => ({ ...s, key: `guide-${s.key}` });

const forEmployee = () => ({
  heading: 'Welcome to Worklog Pro',
  subheading: 'Three things to do every working day.',
  steps: dailySteps({ worklogLink: { label: 'Open Daily Worklog', to: '/employee/worklog' } }).map(guideStep),
});

// A manager does the employee's day too: they mark attendance, update their own
// tasks and submit their own worklog, and also look after a team.
const forManager = () => ({
  heading: 'Welcome to Worklog Pro',
  subheading: 'What to do each day, as a manager.',
  steps: [
    ...dailySteps({ worklogLink: { label: 'Open My Daily Worklog', to: '/manager/worklog' } }),
    {
      key: 'team',
      title: "Assign and track your team's tasks",
      icon: 'LayoutDashboard',
      text: 'Create tasks with a date and time slot and assign them to people in your team. The Team Dashboard shows who has submitted today and who has not.',
      note: "You can see a team member's worklog only after they submit it, never their draft. To come back to a task later, set a Follow up date inside it and you will be reminded.",
      link: { label: 'Open Assign & Track Tasks', to: '/manager/tasks' },
    },
  ].map(guideStep),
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
      note: 'Then set each manager\'s team with Configure Scope, or they cannot assign tasks to anyone. The dashboard warns you while anyone has no manager.',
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
  ].map(guideStep),
});

const FOR_ROLE = {
  EMPLOYEE: { guide: forEmployee, topics: employeeTopics },
  MANAGER: { guide: forManager, topics: managerTopics },
  ADMIN: { guide: forAdmin, topics: adminTopics },
};

// Everything the page needs, for one signed-in user.
const getGuide = (user) => {
  const role = FOR_ROLE[user.role] ? user.role : 'EMPLOYEE';
  return {
    role: user.role,
    ...FOR_ROLE[role].guide(),
    topics: FOR_ROLE[role].topics(),
    today: clock.companyToday(),
    // null until this person has finished the guide once.
    completed_at: user.onboarding_completed_at || null,
  };
};

// Marks the guide as finished. Idempotent: finishing twice keeps the first time.
const complete = async (user) => {
  if (user.onboarding_completed_at) {
    return { completed_at: user.onboarding_completed_at };
  }
  const row = await user.update({ onboarding_completed_at: new Date() });
  return { completed_at: row.onboarding_completed_at };
};

module.exports = { getGuide, complete };
