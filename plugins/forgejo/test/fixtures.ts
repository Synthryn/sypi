/**
 * Response bodies written by hand from the shapes in Forgejo's swagger (/api/swagger): the same
 * field names and nesting, with the large nested user/repository objects that make real responses
 * bigger than the host's 4 KB GET cap.
 */
export const BASE = "https://git.example.org";
export const SHA = "0123456789abcdef0123456789abcdef01234567";

export const user = (login: string) => ({
  id: 7,
  login,
  login_name: "",
  source_id: 0,
  full_name: login.toUpperCase(),
  email: `${login}@noreply.git.example.org`,
  avatar_url: `${BASE}/avatars/${login}`,
  html_url: `${BASE}/${login}`,
  language: "",
  is_admin: false,
  last_login: "2026-01-01T00:00:00Z",
  created: "2025-01-01T00:00:00Z",
  restricted: false,
  active: true,
  prohibit_login: false,
  location: "",
  website: "",
  description: "",
  visibility: "public",
  followers_count: 0,
  following_count: 0,
  starred_repos_count: 0,
  username: login,
});

export const repository = (fullName = "acme/app") => ({
  id: 3,
  owner: user(fullName.split("/")[0] ?? ""),
  name: fullName.split("/")[1],
  full_name: fullName,
  description: "The Acme application",
  empty: false,
  private: true,
  fork: false,
  template: false,
  mirror: false,
  size: 1024,
  language: "TypeScript",
  html_url: `${BASE}/${fullName}`,
  url: `${BASE}/api/v1/repos/${fullName}`,
  ssh_url: `git@git.example.org:${fullName}.git`,
  clone_url: `${BASE}/${fullName}.git`,
  website: "",
  stars_count: 12,
  forks_count: 2,
  watchers_count: 3,
  open_issues_count: 5,
  open_pr_counter: 2,
  release_counter: 1,
  default_branch: "main",
  archived: false,
});

export const pullRequest = (
  number: number,
  options: {
    title?: string;
    state?: string;
    merged?: boolean;
    draft?: boolean;
    head?: string;
    base?: string;
    body?: string;
    author?: string;
  } = {},
) => ({
  id: 100 + number,
  url: `${BASE}/acme/app/pulls/${number}`,
  number,
  user: user(options.author ?? "alice"),
  title: options.title ?? `Add feature ${number}`,
  body: options.body ?? "Adds the feature.",
  labels: [{ id: 1, name: "enhancement", color: "00aabb" }],
  milestone: null,
  assignee: null,
  assignees: null,
  state: options.state ?? "open",
  draft: options.draft ?? false,
  is_locked: false,
  comments: 3,
  additions: 40,
  deletions: 6,
  changed_files: 2,
  html_url: `${BASE}/acme/app/pulls/${number}`,
  diff_url: `${BASE}/acme/app/pulls/${number}.diff`,
  patch_url: `${BASE}/acme/app/pulls/${number}.patch`,
  mergeable: true,
  merged: options.merged ?? false,
  merged_at: null,
  base: {
    label: options.base ?? "main",
    ref: options.base ?? "main",
    sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    repo_id: 3,
    repo: repository(),
  },
  head: {
    label: options.head ?? "feature",
    ref: options.head ?? "feature",
    sha: SHA,
    repo_id: 3,
    repo: repository(),
  },
  created_at: "2026-01-02T00:00:00Z",
  updated_at: "2026-01-03T00:00:00Z",
  closed_at: null,
});

export const changedFiles = [
  {
    filename: "src/feature.ts",
    status: "added",
    additions: 38,
    deletions: 0,
    changes: 38,
    html_url: `${BASE}/acme/app/src/commit/${SHA}/src/feature.ts`,
    contents_url: `${BASE}/api/v1/repos/acme/app/contents/src/feature.ts?ref=${SHA}`,
    raw_url: `${BASE}/acme/app/raw/commit/${SHA}/src/feature.ts`,
  },
  {
    filename: "README.md",
    status: "modified",
    additions: 2,
    deletions: 6,
    changes: 8,
    html_url: `${BASE}/acme/app/src/commit/${SHA}/README.md`,
    contents_url: `${BASE}/api/v1/repos/acme/app/contents/README.md?ref=${SHA}`,
    raw_url: `${BASE}/acme/app/raw/commit/${SHA}/README.md`,
  },
];

export const combinedStatus = {
  state: "failure",
  sha: SHA,
  total_count: 3,
  statuses: [
    { id: 1, status: "success", context: "ci / build (push)", description: "Successful" },
    { id: 2, status: "failure", context: "ci / test (push)", description: "Failing after 41s" },
    { id: 3, status: "pending", context: "ci / lint (push)", description: "Has started running" },
  ],
  commit_url: `${BASE}/api/v1/repos/acme/app/git/commits/${SHA}`,
  url: `${BASE}/api/v1/repos/acme/app/commits/${SHA}/status`,
};

export const issueObject = (number: number, state = "open") => ({
  id: 200 + number,
  url: `${BASE}/api/v1/repos/acme/app/issues/${number}`,
  html_url: `${BASE}/acme/app/issues/${number}`,
  number,
  user: user("bob"),
  title: `Crash when saving (${number})`,
  body: "Steps to reproduce:\n1. Save",
  labels: [{ id: 2, name: "bug", color: "ee0000" }],
  state,
  comments: 1,
  created_at: "2026-01-02T00:00:00Z",
  updated_at: "2026-01-03T00:00:00Z",
});

export const commentObject = (id: number, login: string, body: string) => ({
  id,
  html_url: `${BASE}/acme/app/issues/9#issuecomment-${id}`,
  user: user(login),
  body,
  created_at: "2026-01-04T00:00:00Z",
  updated_at: "2026-01-04T00:00:00Z",
});

export const actionRun = (id: number, status = "failure") => ({
  id,
  title: "Fix the thing",
  repository: repository(),
  workflow_id: "ci.yml",
  index_in_repo: 40 + id,
  status,
  event: "push",
  trigger_event: "push",
  prettyref: "main",
  commit_sha: SHA,
  trigger_user: user("alice"),
  html_url: `${BASE}/acme/app/actions/runs/${id}`,
  created: "2026-01-05T00:00:00Z",
  started: "2026-01-05T00:00:01Z",
  stopped: "2026-01-05T00:01:00Z",
});

export const jobs = [
  {
    id: 501,
    name: "build",
    status: "success",
    attempt: 1,
    run_id: 9,
    steps: [
      { number: 1, name: "checkout", status: "success" },
      { number: 2, name: "compile", status: "success" },
    ],
  },
  {
    id: 502,
    name: "test",
    status: "failure",
    attempt: 1,
    run_id: 9,
    steps: [
      { number: 1, name: "checkout", status: "success" },
      { number: 2, name: "run tests", status: "failure" },
    ],
  },
];

export const DIFF = `diff --git a/README.md b/README.md
index 1111111..2222222 100644
--- a/README.md
+++ b/README.md
@@ -1,3 +1,2 @@
-old
+new
`;

export const LOG = "##[group]run tests\nFAIL src/feature.test.ts\n  expected 1 to equal 2\n";

export const reviewObject = (
  id: number,
  login: string,
  state: string,
  body: string,
  comments = 0,
) => ({
  id,
  user: user(login),
  team: null,
  state,
  body,
  commit_id: SHA,
  stale: false,
  official: true,
  dismissed: false,
  comments_count: comments,
  submitted_at: "2026-01-04T00:00:00Z",
  updated_at: "2026-01-04T00:00:00Z",
  html_url: `${BASE}/acme/app/pulls/7#issuecomment-${id}`,
  pull_request_url: `${BASE}/acme/app/pulls/7`,
});

export const reviewComment = (
  id: number,
  reviewId: number,
  login: string,
  path: string,
  line: number,
  body: string,
) => ({
  id,
  body,
  user: user(login),
  pull_request_review_id: reviewId,
  resolver: null,
  created_at: "2026-01-04T00:00:00Z",
  updated_at: "2026-01-04T00:00:00Z",
  path,
  commit_id: SHA,
  original_commit_id: SHA,
  diff_hunk: "@@ -1,3 +1,2 @@",
  position: line,
  original_position: line,
  html_url: `${BASE}/acme/app/pulls/7#issuecomment-${id}`,
  pull_request_url: `${BASE}/acme/app/pulls/7`,
});

export const labelObject = (id: number, name: string) => ({
  id,
  name,
  exclusive: false,
  is_archived: false,
  color: "00aabb",
  description: "",
  url: `${BASE}/api/v1/repos/acme/app/labels/${id}`,
});

/** Two files, so the card draws one diff node each. */
export const DIFF_TWO = `diff --git a/README.md b/README.md
index 1111111..2222222 100644
--- a/README.md
+++ b/README.md
@@ -1,3 +1,2 @@
-old
+new
diff --git a/src/feature.ts b/src/feature.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/feature.ts
@@ -0,0 +1,2 @@
+export const feature = 1;
+export const other = 2;
`;
