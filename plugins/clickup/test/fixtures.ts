/**
 * Answers shaped as ClickUp's REST v2 documents them: ids are text (a task's is short alphanumerics), dates are
 * epoch milliseconds in text, a task carries `status {status, color, type}`, `priority {priority}` or null and
 * a list's `last_page` flag closes a page. The fixed clock is 2025-11-21 12:00 UTC and the account's zone is
 * America/Chicago: a due date is that day's midnight there (06:00 UTC in November).
 */
const at = (day: string) => String(Date.parse(`${day}T06:00:00Z`));
export const JAROD = { id: 183, username: "Jarod", email: "jarod@example.test" };
export const ANA = { id: 184, username: "Ana L", email: "ana@example.test" };
export const ME = { user: { ...JAROD, timezone: "America/Chicago" } };

export const TEAM = { id: "9001", name: "Acme" };
export const TEAM2 = { id: "9002", name: "Side" };
export const SPACE = { id: "4001", name: "Engineering" };
export const SPACE2 = { id: "4002", name: "Marketing" };
export const SPRINT = { id: "9011000001", name: "Sprint 12", task_count: 4 };
export const BACKLOG = { id: "9011000002", name: "Backlog", task_count: 17 };
export const LAUNCH = { id: "9011000003", name: "Launch plan", task_count: 2 };
export const FOLDER = { id: "5001", name: "Platform", lists: [SPRINT, BACKLOG] };

const status = (name: string, color: string, type: string) => ({ status: name, color, type });
export const OPEN = status("to do", "#d3d3d3", "open");
export const PROGRESS = status("in progress", "#4194f6", "custom");
export const REVIEW = status("in review", "#f9d900", "custom");
export const BLOCKED = status("blocked", "#f50000", "custom");
export const COMPLETE = status("complete", "#6bc950", "closed");
export const STATUSES = [OPEN, PROGRESS, REVIEW, BLOCKED, COMPLETE];

export const TASK = {
  id: "86a1b2c3d",
  name: "Fix the checkout 5xx alert",
  text_content: "Error rate is above 5% since the 14:02 deploy.\nCheck the dashboards first.",
  description: "Error rate is above 5% since the 14:02 deploy.\nCheck the dashboards first.",
  status: PROGRESS,
  date_created: String(Date.parse("2025-11-18T09:00:00Z")),
  due_date: at("2025-11-19"),
  priority: { id: "1", priority: "urgent", color: "#f50000" },
  assignees: [JAROD],
  list: { id: SPRINT.id, name: SPRINT.name },
  parent: null,
  url: "https://app.clickup.com/t/86a1b2c3d",
  subtasks: [
    {
      id: "86a1b2c11",
      name: "Roll back the deploy",
      status: COMPLETE,
      due_date: null,
      parent: "86a1b2c3d",
      list: { id: SPRINT.id },
      assignees: [JAROD],
    },
    {
      id: "86a1b2c12",
      name: "Write the postmortem",
      status: OPEN,
      due_date: at("2025-11-22"),
      parent: "86a1b2c3d",
      list: { id: SPRINT.id },
      assignees: [],
    },
  ],
  checklists: [
    {
      id: "cl1",
      name: "Rollout",
      items: [
        { id: "i1", name: "Roll back", resolved: true },
        { id: "i2", name: "Verify the graphs", resolved: false },
      ],
    },
  ],
};
export const TODAY = {
  ...TASK,
  id: "86a1b2c4e",
  name: "Write the launch notes",
  text_content: "",
  description: "",
  status: REVIEW,
  due_date: at("2025-11-21"),
  priority: { id: "2", priority: "high", color: "#ffcc00" },
  list: { id: LAUNCH.id, name: LAUNCH.name },
  subtasks: [],
  checklists: [],
};
export const LATER = {
  ...TODAY,
  id: "86a1b2c5f",
  name: "Review the pricing page",
  status: OPEN,
  due_date: at("2025-11-25"),
  priority: { id: "3", priority: "normal", color: "#6fddff" },
};
export const NODUE = {
  ...TODAY,
  id: "86a1b2c6g",
  name: "Tidy the backlog",
  status: BLOCKED,
  due_date: null,
  priority: null,
  list: { id: BACKLOG.id, name: BACKLOG.name },
};
export const DONE = {
  ...TODAY,
  id: "86a1b2c7h",
  name: "Ship the beta",
  status: COMPLETE,
  due_date: at("2025-11-20"),
};

export const COMMENTS = [
  {
    id: "458100",
    comment_text: "Rolling back the 14:02 deploy.",
    user: ANA,
    date: String(Date.parse("2025-11-21T09:05:00Z")),
  },
  {
    id: "458099",
    comment_text: "Looking at the dashboards.",
    user: JAROD,
    date: String(Date.parse("2025-11-21T09:02:00Z")),
  },
];
