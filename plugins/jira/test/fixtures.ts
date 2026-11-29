/**
 * Answers shaped like Jira's REST API as its reference documents it: Cloud (v3) sends rich text as
 * Atlassian documents and pages /search/jql by token; Data Center (v2) sends wiki markup strings and
 * pages /search by startAt/total. An issue is `{key, fields}`, a status carries its category.
 */
export const SITE_CLOUD = "https://acme.atlassian.net";
export const SITE_DC = "https://jira.example.org/jira";

export const ME = { accountId: "a-me", displayName: "Jarod K", emailAddress: "jarod@example.org" };
export const ANA = { accountId: "a-ana", displayName: "Ana L", emailAddress: "ana@example.org" };
export const ME_DC = {
  name: "jarod",
  key: "jarod",
  displayName: "Jarod K",
  emailAddress: "jarod@example.org",
};
export const ANA_DC = {
  name: "ana",
  key: "ana",
  displayName: "Ana L",
  emailAddress: "ana@example.org",
};

const cat = (key: string, name: string) => ({ key, name });
export const STATUSES = {
  todo: { name: "To Do", statusCategory: cat("new", "To Do") },
  doing: { name: "In Progress", statusCategory: cat("indeterminate", "In Progress") },
  review: { name: "In Review", statusCategory: cat("indeterminate", "In Progress") },
  done: { name: "Done", statusCategory: cat("done", "Done") },
};

const issue = (
  number: number,
  summary: string,
  status: (typeof STATUSES)[keyof typeof STATUSES],
  assignee: unknown,
  fields: Record<string, unknown> = {},
) => ({
  id: `100${number}`,
  key: `ENG-${number}`,
  self: `https://x/rest/api/3/issue/100${number}`,
  fields: {
    summary,
    status,
    assignee,
    priority: { name: "Medium" },
    issuetype: { name: "Task" },
    labels: [],
    project: { key: "ENG", name: "Engineering" },
    updated: "2026-11-20T10:00:00.000+0000",
    duedate: null,
    ...fields,
  },
});
/** The issues of the tests, for one flavor's people. */
export const issues = (me: unknown, ana: unknown) => [
  issue(1, "Fix the header", STATUSES.doing, me, {
    priority: { name: "High" },
    labels: ["bug"],
    duedate: "2026-12-01",
  }),
  issue(2, "Add dark mode", STATUSES.todo, me, { issuetype: { name: "Story" } }),
  issue(3, "Update the docs", STATUSES.done, me),
  issue(4, "Research search", STATUSES.todo, ana),
  issue(5, "Ship the footer", STATUSES.doing, me, { priority: { name: "Highest" } }),
];

/** What the issue list holds for "my open issues": the unfinished ones of the first person. */
export const open = (all: ReturnType<typeof issues>, me: unknown) =>
  all.filter(
    (entry) => entry.fields.assignee === me && entry.fields.status.statusCategory.key !== "done",
  );

const doc = (...content: unknown[]) => ({ type: "doc", version: 1, content });
const para = (...content: unknown[]) => ({ type: "paragraph", content });
const plain = (value: string, marks?: unknown[]) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
export const ADF_DESCRIPTION = doc(
  { type: "heading", attrs: { level: 2 }, content: [plain("Symptoms")] },
  para(
    plain("The header "),
    plain("jumps", [{ type: "strong" }]),
    plain(" on scroll, see "),
    plain("the ticket", [{ type: "link", attrs: { href: "https://example.org/t" } }]),
    plain("."),
  ),
  {
    type: "bulletList",
    content: [
      { type: "listItem", content: [para(plain("Safari"))] },
      {
        type: "listItem",
        content: [para(plain("Firefox"), { type: "hardBreak" }, plain("only on retina"))],
      },
    ],
  },
  {
    type: "codeBlock",
    attrs: { language: "css" },
    content: [plain("header { position: fixed; }")],
  },
);
export const WIKI_DESCRIPTION =
  "h2. Symptoms\nThe header *jumps* on scroll, see [the ticket|https://example.org/t].\n* Safari\n* Firefox\n# first\n# second\n{code:css}header { position: fixed; }{code}\nUse {{position: sticky}}.";
export const ADF_COMMENTS = {
  comments: [
    {
      author: ME,
      created: "2026-11-20T11:00:00.000+0000",
      body: doc(para(plain("Looking into it."))),
    },
    {
      author: ANA,
      created: "2026-11-21T09:30:00.000+0000",
      body: doc(
        para(
          plain("Reproduced on "),
          plain("Safari", [{ type: "code" }]),
          plain(" with "),
          { type: "mention", attrs: { text: "@Jarod" } },
          plain("."),
        ),
      ),
    },
  ],
  total: 2,
};
export const WIKI_COMMENTS = {
  comments: [
    { author: ME_DC, created: "2026-11-20T11:00:00.000+0000", body: "Looking into it." },
    { author: ANA_DC, created: "2026-11-21T09:30:00.000+0000", body: "Reproduced on {{Safari}}." },
  ],
  total: 2,
};
export const TRANSITIONS = {
  transitions: [
    { id: "11", name: "Start progress", to: STATUSES.doing },
    { id: "31", name: "Done", to: STATUSES.done },
    { id: "41", name: "Send to review", to: STATUSES.review },
  ],
};
