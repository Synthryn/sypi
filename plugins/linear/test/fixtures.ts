/**
 * Answers shaped like Linear's GraphQL API as its reference documents it: every list is a connection
 * `{nodes, pageInfo}`, an issue's relations are objects, priority is an integer (0 none, 1 urgent, 2 high,
 * 3 medium, 4 low) and the workflow state carries a `type`.
 */
export const ME = { id: "u-me", name: "Jarod K", displayName: "jarod", email: "jarod@example.org" };
export const ANA = { id: "u-ana", name: "Ana L", displayName: "ana", email: "ana@example.org" };

const connection = (nodes: unknown[], more = false) => ({
  nodes,
  pageInfo: { hasNextPage: more, endCursor: more ? "cursor-1" : null },
});
export { connection };

export const TEAMS = connection([
  { id: "t-eng", key: "ENG", name: "Engineering", description: "Ships the product" },
  { id: "t-ops", key: "OPS", name: "Operations", description: null },
]);
const st = (id: string, name: string, type: string, position: number) => ({
  id,
  name,
  type,
  position,
  color: "#aaaaaa",
});
export const STATES = {
  backlog: st("s-backlog", "Backlog", "backlog", 0),
  todo: st("s-todo", "Todo", "unstarted", 1),
  doing: st("s-doing", "In Progress", "started", 2),
  done: st("s-done", "Done", "completed", 3),
  canceled: st("s-canceled", "Canceled", "canceled", 4),
};
export const STATE_LIST = connection(Object.values(STATES));
export const LABELS = connection([
  { id: "l-bug", name: "Bug" },
  { id: "l-ui", name: "ui" },
]);
export const MEMBERS = connection([ME, ANA]);

const issue = (
  number: number,
  title: string,
  state: (typeof STATES)[keyof typeof STATES],
  assignee: unknown,
  extra: Record<string, unknown> = {},
) => ({
  id: `i-${number}`,
  identifier: `ENG-${number}`,
  title,
  url: `https://linear.app/acme/issue/ENG-${number}/slug`,
  priority: 0,
  updatedAt: "2026-11-20T10:00:00.000Z",
  dueDate: null,
  state: { id: state.id, name: state.name, type: state.type },
  assignee,
  labels: connection([]),
  team: { id: "t-eng", key: "ENG" },
  project: null,
  cycle: null,
  ...extra,
});
export const ISSUES = [
  issue(1, "Fix the header", STATES.doing, ME, {
    priority: 2,
    labels: connection([{ id: "l-bug", name: "Bug" }]),
    project: { name: "Website" },
    cycle: { number: 12, name: null },
  }),
  issue(2, "Add dark mode", STATES.todo, ME, { labels: connection([{ id: "l-ui", name: "ui" }]) }),
  issue(3, "Update the docs", STATES.done, ME),
  issue(4, "Research search", STATES.backlog, ANA),
  issue(5, "Ship the footer", STATES.doing, ME, { priority: 1 }),
];
/** What the panel's compact query returns: no labels, no assignee. */
export const ASSIGNED = connection(
  ISSUES.filter((entry) => entry.assignee === ME && entry.state.type !== "completed").map(
    ({ id, identifier, title, url, priority, state, team }) => ({
      id,
      identifier,
      title,
      url,
      priority,
      state,
      team,
    }),
  ),
);
export const ISSUE_LIST = connection(ISSUES);

export const DETAIL = {
  ...ISSUES[0],
  description: "The header jumps on scroll.\nSee the screenshot in the ticket.",
  comments: connection([
    {
      body: "Looking into it.",
      createdAt: "2026-11-20T11:00:00.000Z",
      user: ME,
    },
    {
      body: "Reproduced on Safari.",
      createdAt: "2026-11-21T09:30:00.000Z",
      user: ANA,
    },
  ]),
};
export const CYCLES = connection([
  {
    id: "cy-1",
    number: 12,
    name: null,
    startsAt: "2026-11-17T00:00:00.000Z",
    endsAt: "2026-11-30T00:00:00.000Z",
    isActive: true,
  },
]);
export const PROJECTS = connection([
  { id: "pr-web", name: "Website", state: "started", targetDate: "2026-12-31" },
]);
