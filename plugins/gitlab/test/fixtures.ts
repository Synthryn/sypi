/**
 * Answers shaped as GitLab's REST API v4 documents them: `iid` is the number a project shows, `state` is
 * opened/closed/merged, `changes_count` is a string, a merge request carries its `head_pipeline`, notes
 * flag GitLab's own entries with `system`, and diffs are unified text per file.
 */
export const PROJECT = "acme/web";
/** The id GitLab gives acme/web; the package uses it in every request path, since the host refuses an encoded slash. */
export const ID = 4242;
/** What a project search for acme/web answers: similar paths first, the exact one among them. */
export const PROJECTS = [
  { id: 4241, path_with_namespace: "acme/web-docs" },
  { id: 4240, path_with_namespace: "other/acme/web" },
  { id: 4242, path_with_namespace: "acme/web" },
];

const ana = { id: 1, username: "ana", name: "Ana L" };
const jarod = { id: 2, username: "jarod", name: "Jarod" };

export const PIPELINE = {
  id: 9001,
  iid: 31,
  status: "failed",
  ref: "feature/login",
  sha: "0123456789abcdef0123456789abcdef01234567",
  web_url: "https://gitlab.test/acme/web/-/pipelines/9001",
  created_at: "2025-11-20T10:30:00.123Z",
  source: "merge_request_event",
};
export const PASSED = {
  ...PIPELINE,
  id: 9000,
  status: "success",
  ref: "main",
  created_at: "2025-11-19T08:00:00Z",
};
export const PIPELINE_DETAIL = { ...PIPELINE, duration: 312, user: ana };

export const MR = {
  id: 501,
  iid: 12,
  title: "Add the login page",
  state: "opened",
  draft: false,
  author: ana,
  updated_at: "2025-11-21T09:00:00Z",
  web_url: "https://gitlab.test/acme/web/-/merge_requests/12",
  labels: ["frontend", "needs-review"],
  description: "Adds /login.\n\n- form\n- validation",
  source_branch: "feature/login",
  target_branch: "main",
  changes_count: "3",
  has_conflicts: false,
  head_pipeline: PIPELINE,
  user_notes_count: 3,
};
export const MR_DRAFT = {
  ...MR,
  id: 502,
  iid: 13,
  title: "Draft: rework the header",
  draft: true,
  head_pipeline: null,
  user_notes_count: 0,
  updated_at: "2025-11-18T09:00:00Z",
};
export const MR_MERGED = {
  ...MR,
  id: 503,
  iid: 9,
  title: "Fix the build",
  state: "merged",
  head_pipeline: PASSED,
};

export const ISSUE = {
  id: 701,
  iid: 7,
  title: "Login fails on Safari",
  state: "opened",
  author: jarod,
  updated_at: "2025-11-20T12:00:00Z",
  web_url: "https://gitlab.test/acme/web/-/issues/7",
  labels: ["bug"],
  description: "Safari 17 shows a blank page.",
  user_notes_count: 1,
};
export const ISSUE_CLOSED = {
  ...ISSUE,
  id: 702,
  iid: 6,
  title: "Old typo",
  state: "closed",
  labels: [],
};

const diff = (path: string, added: string[], removed: string[]) => ({
  old_path: path,
  new_path: path,
  new_file: false,
  deleted_file: false,
  diff: `@@ -1,${removed.length} +1,${added.length} @@\n${removed.map((line) => `-${line}`).join("\n")}\n${added.map((line) => `+${line}`).join("\n")}\n`,
});
export const DIFFS = [
  diff("src/login.ts", ["a", "b", "c"], ["x"]),
  diff("src/form.ts", ["d"], []),
  diff("README.md", ["e", "f"], ["y", "z"]),
];

export const NOTES = [
  {
    id: 3,
    body: "Looks good to me",
    author: jarod,
    created_at: "2025-11-21T08:00:00Z",
    system: false,
  },
  { id: 2, body: "added 1 commit", author: ana, created_at: "2025-11-20T11:00:00Z", system: true },
  {
    id: 1,
    body: "Please add a test",
    author: jarod,
    created_at: "2025-11-20T10:00:00Z",
    system: false,
  },
];

export const JOBS = [
  {
    id: 77001,
    name: "lint",
    stage: "test",
    status: "success",
    allow_failure: false,
    web_url: "https://gitlab.test/acme/web/-/jobs/77001",
  },
  {
    id: 77002,
    name: "rspec",
    stage: "test",
    status: "failed",
    allow_failure: false,
    web_url: "https://gitlab.test/acme/web/-/jobs/77002",
  },
  {
    id: 77003,
    name: "slow-e2e",
    stage: "test",
    status: "failed",
    allow_failure: true,
    web_url: "https://gitlab.test/acme/web/-/jobs/77003",
  },
  {
    id: 77004,
    name: "deploy",
    stage: "deploy",
    status: "manual",
    allow_failure: true,
    web_url: "https://gitlab.test/acme/web/-/jobs/77004",
  },
];
export const NOTE_POSTED = { id: 4444, body: "x", author: jarod, system: false };
export const RETRIED = { ...JOBS[1], id: 77010, status: "pending" };
