/**
 * Answers shaped as Bitbucket Cloud's REST API 2.0 documents them: pages are `{values, next, size}`, `next` is a
 * full URL, a pull request's `state` is OPEN/MERGED/DECLINED, reviewers are `participants` with role REVIEWER,
 * builds are commit statuses (SUCCESSFUL/FAILED/INPROGRESS), a pipeline is `{uuid, build_number, state: {name,
 * result?}}` and an error is `{type: "error", error: {message}}`.
 */
export const REPO = "acme/web";
export const API = "https://bitbucket.test/2.0";

const ana = { nickname: "ana", display_name: "Ana L" };
const ben = { nickname: "ben", display_name: "Ben K" };
const cy = { nickname: "cy", display_name: "Cy M" };

/** A page of values; `next` is given as a path below the API root, as the tests' servers see it. */
export const page = (values: unknown[], next?: string, size = values.length) => ({
  pagelen: values.length,
  size,
  page: 1,
  values,
  ...(next === undefined ? {} : { next: `${API}${next}` }),
});

export const REPOS = [
  {
    slug: "web",
    full_name: "acme/web",
    is_private: true,
    language: "typescript",
    mainbranch: { name: "main" },
    updated_on: "2025-11-21T09:00:00.123456+00:00",
    links: { html: { href: "https://bitbucket.test/acme/web" } },
  },
  {
    slug: "docs",
    full_name: "acme/docs",
    is_private: false,
    language: "",
    mainbranch: { name: "master" },
    updated_on: "2025-11-10T09:00:00+00:00",
    links: { html: { href: "https://bitbucket.test/acme/docs" } },
  },
];

const participants = [
  { role: "PARTICIPANT", approved: false, state: null, user: ana },
  { role: "REVIEWER", approved: true, state: "approved", user: ben },
  { role: "REVIEWER", approved: false, state: null, user: cy },
];
export const PR = {
  id: 12,
  title: "Add the login page",
  state: "OPEN",
  draft: false,
  author: ana,
  source: { branch: { name: "feature/login" } },
  destination: { branch: { name: "main" } },
  updated_on: "2025-11-21T09:00:00.123456+00:00",
  comment_count: 3,
  task_count: 1,
  close_source_branch: true,
  description: "Adds /login.\n\n- form\n- validation",
  links: { html: { href: "https://bitbucket.test/acme/web/pull-requests/12" } },
  participants,
};
export const PR_DRAFT = {
  ...PR,
  id: 13,
  title: "Rework the header",
  draft: true,
  comment_count: 0,
  participants: [{ role: "PARTICIPANT", approved: false, state: null, user: ana }],
  updated_on: "2025-11-18T09:00:00+00:00",
};
export const PR_MERGED = { ...PR, id: 9, title: "Fix the build", state: "MERGED" };
export const PR_DECLINED = { ...PR, id: 8, title: "Try a rewrite", state: "DECLINED" };

export const STATUSES = [
  { key: "lint", name: "Lint", state: "SUCCESSFUL" },
  { key: "unit", name: "Unit tests", state: "FAILED" },
  { key: "e2e", name: "E2E", state: "INPROGRESS" },
];
export const PASSED = [{ key: "lint", name: "Lint", state: "SUCCESSFUL" }];

const stat = (path: string, added: number, removed: number, status = "modified") => ({
  status,
  lines_added: added,
  lines_removed: removed,
  new: { path },
  old: { path },
});
export const DIFFSTAT = [
  stat("src/login.ts", 3, 1),
  stat("src/form.ts", 1, 0, "added"),
  stat("README.md", 2, 2),
];

const note = (id: number, raw: string, user: unknown, created: string, deleted = false) => ({
  id,
  content: { raw },
  user,
  created_on: created,
  deleted,
});
/** Newest first, as the `sort=-created_on` the plugin asks for returns them. */
export const COMMENTS = [
  note(3, "Looks good to me", ben, "2025-11-21T08:00:00+00:00"),
  note(2, "removed", cy, "2025-11-20T11:00:00+00:00", true),
  note(1, "Please add a test", ben, "2025-11-20T10:00:00+00:00"),
];

const pipe = (n: number, state: unknown, ref: string, created: string) => ({
  uuid: `{0000000${n}-aaaa-bbbb-cccc-000000000000}`,
  build_number: n,
  state,
  target: {
    type: "pipeline_ref_target",
    ref_type: "branch",
    ref_name: ref,
    commit: { hash: "0123456789abcdef0123456789abcdef01234567" },
  },
  created_on: created,
  duration_in_seconds: n === 31 ? 312 : 90,
  creator: ana,
});
export const FAILED = pipe(
  31,
  { name: "COMPLETED", result: { name: "FAILED" } },
  "feature/login",
  "2025-11-20T10:30:00.123Z",
);
export const GREEN = pipe(
  30,
  { name: "COMPLETED", result: { name: "SUCCESSFUL" } },
  "main",
  "2025-11-19T08:00:00Z",
);
export const RUNNING = pipe(32, { name: "IN_PROGRESS" }, "main", "2025-11-21T08:00:00Z");
export const PIPELINES = [RUNNING, FAILED, GREEN];
export const UUID = FAILED.uuid;
export const ENCODED = encodeURIComponent(UUID);

const step = (name: string, state: unknown, seconds: number) => ({
  uuid: `{s-${name}}`,
  name,
  state,
  duration_in_seconds: seconds,
});
export const STEPS = [
  step("Install", { name: "COMPLETED", result: { name: "SUCCESSFUL" } }, 40),
  step("Test", { name: "COMPLETED", result: { name: "FAILED" } }, 200),
  step("Deploy", { name: "PENDING" }, 0),
  step("Docs", { name: "COMPLETED", result: { name: "STOPPED" } }, 0),
];

export const COMMENT_POSTED = { id: 4444, content: { raw: "x" }, user: ben };
export const RERUN = pipe(33, { name: "PENDING" }, "feature/login", "2025-11-22T08:00:00Z");
export const MERGED = { ...PR, state: "MERGED" };
