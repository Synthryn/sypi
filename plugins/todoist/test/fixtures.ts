/**
 * Answers shaped as Todoist's REST v2 documents them: bare JSON (no envelope), string ids, `priority` 4 = urgent (p1)
 * .. 1 = normal (p4), `due.date` a plain date (`due.datetime` when there is a time) and `due.string` as the person
 * wrote it. Only active tasks are served: a completed task's id answers 404.
 */
export const INBOX = {
  id: "2203306141",
  name: "Inbox",
  color: "grey",
  is_favorite: false,
  is_inbox_project: true,
  comment_count: 0,
};
export const WORK = {
  id: "2203306142",
  name: "Work",
  color: "berry_red",
  is_favorite: true,
  is_inbox_project: false,
  comment_count: 1,
};
export const URGENT = {
  id: "2156154810",
  name: "urgent",
  color: "red",
  order: 1,
  is_favorite: false,
};
export const CALLS = {
  id: "2156154811",
  name: "calls",
  color: "blue",
  order: 2,
  is_favorite: true,
};

/** The fixed clock is 2025-11-21 12:00 UTC: TASK is two days overdue, TODAY is due today at 17:00. */
export const TASK = {
  id: "6001000001",
  project_id: WORK.id,
  content: "Fix the checkout 5xx alert",
  description: "Error rate is above 5% since the 14:02 deploy.\nCheck the dashboards first.",
  is_completed: false,
  labels: ["urgent"],
  priority: 4,
  due: { date: "2025-11-19", string: "Nov 19", is_recurring: false },
  comment_count: 2,
  created_at: "2025-11-18T09:00:00.000000Z",
  url: "https://app.todoist.com/app/task/6001000001",
  parent_id: null,
  order: 1,
};
export const TODAY = {
  ...TASK,
  id: "6001000002",
  content: "Write the launch notes",
  description: "",
  labels: ["calls"],
  priority: 3,
  due: {
    date: "2025-11-21",
    string: "today at 17:00",
    datetime: "2025-11-21T17:00:00",
    is_recurring: false,
  },
  comment_count: 0,
  url: "https://app.todoist.com/app/task/6001000002",
};
export const LATER = {
  ...TASK,
  id: "6001000003",
  project_id: INBOX.id,
  content: "Review the pricing page",
  description: "",
  labels: [],
  priority: 2,
  due: { date: "2025-11-25", string: "every tue", is_recurring: true },
  comment_count: 0,
  url: "https://app.todoist.com/app/task/6001000003",
};
export const NODUE = {
  ...LATER,
  id: "6001000004",
  content: "Tidy the backlog",
  priority: 1,
  due: null,
  url: "https://app.todoist.com/app/task/6001000004",
};
/** A task completed elsewhere: not served by id, but it can be reopened by its id. */
export const DONE_ID = "6001000005";

export const COMMENTS = [
  {
    id: "7001",
    task_id: TASK.id,
    content: "Looking at the dashboards.",
    posted_at: "2025-11-21T09:02:00.000000Z",
  },
  {
    id: "7002",
    task_id: TASK.id,
    content: "Rolling back the 14:02 deploy.",
    posted_at: "2025-11-21T09:05:00.000000Z",
  },
];
