/**
 * Answers shaped like Plane's v1 REST API (api/v1/workspaces/{slug}/...), as its reference documents
 * them: paged lists are `{results, next_cursor, next_page_results, ...}`, a work item's relations are
 * objects when `expand` asks for them, project members are a plain list.
 */
export const BASE = "http://plane.test";
export const SPACE = "/api/v1/workspaces/acme";
export const ME = {
  id: "u-me",
  first_name: "Jarod",
  last_name: "K",
  display_name: "jarod",
  email: "jarod@example.org",
};
export const ANA = {
  id: "u-ana",
  first_name: "Ana",
  last_name: "L",
  display_name: "ana",
  email: "ana@example.org",
};

const paged = (results: unknown[], more = false) => ({
  grouped_by: null,
  sub_grouped_by: null,
  total_count: results.length,
  next_cursor: more ? "50:1:0" : "50:0:0",
  prev_cursor: "50:0:1",
  next_page_results: more,
  prev_page_results: false,
  count: results.length,
  total_pages: 1,
  total_results: results.length,
  extra_stats: null,
  results,
});
export { paged };

export const projects = paged([
  { id: "p-web", identifier: "WEB", name: "Website", description: "Marketing site", network: 2 },
  { id: "p-api", identifier: "API", name: "Backend", description: "", network: 2 },
]);
const st = (id: string, name: string, group: string, sequence: number) => ({
  id,
  name,
  group,
  color: "#aaaaaa",
  sequence,
});
export const STATES = {
  backlog: st("s-backlog", "Backlog", "backlog", 10000),
  todo: st("s-todo", "Todo", "unstarted", 20000),
  doing: st("s-doing", "In Progress", "started", 30000),
  done: st("s-done", "Done", "completed", 40000),
  cancelled: st("s-cancelled", "Cancelled", "cancelled", 50000),
};
export const states = paged(Object.values(STATES));
export const labels = paged([
  { id: "l-bug", name: "bug", color: "#ff4444", description: "" },
  { id: "l-ui", name: "ui", color: "#4444ff", description: "" },
]);
export const members = [ME, ANA];

const item = (
  id: string,
  sequence: number,
  name: string,
  state: (typeof STATES)[keyof typeof STATES],
  assignees: unknown[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  name,
  sequence_id: sequence,
  priority: "none",
  state,
  assignees,
  labels: [],
  project: "p-web",
  target_date: null,
  updated_at: "2026-11-20T10:00:00Z",
  ...extra,
});
export const webItems = [
  item("i-1", 1, "Fix the header", STATES.doing, [ME], {
    priority: "high",
    labels: [{ id: "l-bug", name: "bug" }],
  }),
  item("i-2", 2, "Add dark mode", STATES.todo, [ME], { labels: [{ id: "l-ui", name: "ui" }] }),
  item("i-3", 3, "Update the docs", STATES.done, [ME]),
  item("i-4", 4, "Research search", STATES.backlog, [ANA]),
  item("i-5", 5, "Ship the footer", STATES.doing, [ME, ANA]),
];
export const apiItems = [
  { ...item("a-1", 1, "Rate limit the API", STATES.todo, [ME]), project: "p-api" },
];
export const webItemsPage = paged(webItems);
export const apiItemsPage = paged(apiItems);

export const detail = {
  ...item("i-1", 1, "Fix the header", STATES.doing, [ME], {
    priority: "high",
    labels: [{ id: "l-bug", name: "bug" }],
    target_date: "2026-12-01",
  }),
  description_stripped: "The header jumps on scroll.\nSee the screenshot in the ticket.",
  description_html: "<p>The header jumps on scroll.</p>",
};
export const comments = paged([
  {
    id: "c-2",
    comment_html: "<p>Reproduced on Safari.</p>",
    comment_stripped: "Reproduced on Safari.",
    actor_detail: ANA,
    created_at: "2026-11-21T09:30:00Z",
  },
  {
    id: "c-1",
    comment_html: "<p>Looking into it.</p>",
    actor: ME,
    created_at: "2026-11-20T11:00:00Z",
  },
]);
export const cycles = paged([
  {
    id: "cy-1",
    name: "Sprint 12",
    status: "current",
    start_date: "2026-11-17T00:00:00Z",
    end_date: "2026-11-30T00:00:00Z",
  },
]);
export const modules = paged([
  {
    id: "m-1",
    name: "Redesign",
    status: "in_progress",
    start_date: "2026-11-01",
    target_date: "2026-12-31",
  },
]);
export const cycleIssues = paged([
  { id: "ci-1", cycle: "cy-1", issue: "i-2", sub_issues_count: 0 },
]);
export const search = {
  issues: [
    {
      id: "i-1",
      name: "Fix the header",
      sequence_id: 1,
      project__identifier: "WEB",
      project_id: "p-web",
      workspace__slug: "acme",
    },
  ],
};
