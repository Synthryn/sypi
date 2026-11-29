/**
 * Answers shaped as Asana's REST 1.0 documents them: every answer is `{data: ...}`, a list may carry
 * `next_page: {offset}`, gids are numeric strings, `due_on` is a plain date, and a story is a comment only
 * when its `resource_subtype` is `comment_added` (the rest are system events).
 */
const ref = (gid: string, name: string) => ({ gid, name });
export const JAROD = ref("1100000000000001", "Jarod");
export const ANA = ref("1100000000000002", "Ana L");
export const WORKSPACE = ref("1000000000000001", "Acme");
export const PAYMENTS = {
  gid: "1300000000000001",
  name: "Payments",
  color: "light-green",
  archived: false,
  owner: ANA,
};
export const LAUNCH = {
  gid: "1300000000000002",
  name: "Launch",
  color: "dark-blue",
  archived: false,
  owner: null,
};

/** The fixed clock is 2025-11-21 12:00 UTC: TASK is two days overdue, TODAY is due today. */
export const TASK = {
  gid: "1200000000000001",
  name: "Fix the checkout 5xx alert",
  completed: false,
  due_on: "2025-11-19",
  assignee: JAROD,
  projects: [ref(PAYMENTS.gid, "Payments")],
  num_subtasks: 2,
  notes: "Error rate is above 5% since the 14:02 deploy.\nCheck the dashboards first.",
  permalink_url: "https://app.asana.com/0/1300000000000001/1200000000000001",
  created_at: "2025-11-18T09:00:00.000Z",
  parent: null,
};
export const TODAY = {
  ...TASK,
  gid: "1200000000000002",
  name: "Write the launch notes",
  due_on: "2025-11-21",
  projects: [ref(LAUNCH.gid, "Launch")],
  num_subtasks: 0,
  notes: "",
};
export const LATER = {
  ...TODAY,
  gid: "1200000000000003",
  name: "Review the pricing page",
  due_on: "2025-11-25",
};
export const NODUE = {
  ...TODAY,
  gid: "1200000000000004",
  name: "Tidy the backlog",
  due_on: null,
  projects: [],
};
export const DONE = { ...TODAY, gid: "1200000000000005", name: "Ship the beta", completed: true };

export const SUBTASKS = [
  {
    gid: "1200000000000011",
    name: "Roll back the deploy",
    completed: true,
    due_on: null,
    assignee: JAROD,
  },
  {
    gid: "1200000000000012",
    name: "Write the postmortem",
    completed: false,
    due_on: "2025-11-22",
    assignee: null,
  },
];
export const STORIES = [
  {
    gid: "1400000000000001",
    resource_subtype: "assigned",
    text: "Ana L assigned to Jarod",
    created_at: "2025-11-18T09:00:05.000Z",
    created_by: ANA,
  },
  {
    gid: "1400000000000002",
    resource_subtype: "comment_added",
    text: "Looking at the dashboards.",
    created_at: "2025-11-21T09:02:00.000Z",
    created_by: ANA,
  },
  {
    gid: "1400000000000003",
    resource_subtype: "comment_added",
    text: "Rolling back the 14:02 deploy.",
    created_at: "2025-11-21T09:05:00.000Z",
    created_by: JAROD,
  },
];
/** What `GET /users/me` answers: the account and its workspaces. */
export const ME = {
  gid: JAROD.gid,
  name: "Jarod",
  workspaces: [WORKSPACE, ref("1000000000000002", "Side")],
};
