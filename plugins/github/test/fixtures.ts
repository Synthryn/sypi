/**
 * Response bodies written by hand from the shapes in GitHub's REST reference: the same field names
 * and nesting, including the large nested user and repository objects real responses carry.
 */
export const API = "https://api.github.com";
export const SHA = "0123456789abcdef0123456789abcdef01234567";

export const user = (login: string) => ({
  login,
  id: 7,
  node_id: "MDQ6VXNlcjc=",
  avatar_url: `https://avatars.githubusercontent.com/u/7?v=4`,
  gravatar_id: "",
  url: `${API}/users/${login}`,
  html_url: `https://github.com/${login}`,
  type: "User",
  site_admin: false,
});

export const repository = (fullName = "acme/app") => ({
  id: 3,
  node_id: "R_kgDOAAAAAw",
  name: fullName.split("/")[1],
  full_name: fullName,
  private: true,
  owner: user(fullName.split("/")[0] ?? ""),
  html_url: `https://github.com/${fullName}`,
  description: "The Acme application",
  fork: false,
  language: "TypeScript",
  forks_count: 2,
  stargazers_count: 12,
  watchers_count: 12,
  open_issues_count: 5,
  default_branch: "main",
  archived: false,
  visibility: "private",
});

interface PullOptions {
  title?: string;
  state?: string;
  draft?: boolean;
  merged?: boolean;
  head?: string;
  author?: string;
}
export const pullRequest = (number: number, options: PullOptions = {}) => ({
  url: `${API}/repos/acme/app/pulls/${number}`,
  id: 1000 + number,
  html_url: `https://github.com/acme/app/pull/${number}`,
  number,
  state: options.state ?? "open",
  draft: options.draft ?? false,
  merged: options.merged ?? false,
  merged_at: options.merged ? "2026-02-02T10:00:00Z" : null,
  title: options.title ?? `Add the cache layer ${number}`,
  user: user(options.author ?? "bob"),
  body: "Adds a cache in front of the store.\n\nCloses #9.",
  labels: [{ id: 1, name: "enhancement", color: "a2eeef" }],
  created_at: "2026-02-01T10:00:00Z",
  updated_at: "2026-02-03T11:00:00Z",
  head: {
    label: `acme:${options.head ?? "feature/cache"}`,
    ref: options.head ?? "feature/cache",
    sha: SHA,
    user: user("bob"),
    repo: repository(),
  },
  base: {
    label: "acme:main",
    ref: "main",
    sha: "f".repeat(40),
    user: user("acme"),
    repo: repository(),
  },
  comments: 2,
  review_comments: 3,
  additions: 40,
  deletions: 8,
  changed_files: 3,
  mergeable: true,
  mergeable_state: "clean",
});

export const changedFiles = [
  {
    sha: "a1",
    filename: "src/cache.ts",
    status: "added",
    additions: 30,
    deletions: 0,
    changes: 30,
    patch: "@@ -0,0 +1 @@",
  },
  {
    sha: "a2",
    filename: "src/store.ts",
    status: "modified",
    additions: 8,
    deletions: 8,
    changes: 16,
    patch: "@@ -1 +1 @@",
  },
  {
    sha: "a3",
    filename: "README.md",
    status: "modified",
    additions: 2,
    deletions: 0,
    changes: 2,
    patch: "@@ -1 +1 @@",
  },
];

export const checkRuns = {
  total_count: 3,
  check_runs: [
    {
      id: 1,
      name: "build",
      status: "completed",
      conclusion: "success",
      html_url: "https://github.com/acme/app/runs/1",
    },
    {
      id: 2,
      name: "lint",
      status: "completed",
      conclusion: "failure",
      html_url: "https://github.com/acme/app/runs/2",
    },
    {
      id: 3,
      name: "deploy preview",
      status: "in_progress",
      conclusion: null,
      html_url: "https://github.com/acme/app/runs/3",
    },
  ],
};
export const combinedStatus = {
  state: "pending",
  sha: SHA,
  statuses: [
    { id: 9, context: "ci/legacy", state: "success", target_url: "https://ci.example.org/9" },
  ],
};

export const issueObject = (number: number, state = "open", pull = false) => ({
  url: `${API}/repos/acme/app/issues/${number}`,
  html_url: `https://github.com/acme/app/${pull ? "pull" : "issues"}/${number}`,
  number,
  state,
  title: pull ? `Pull ${number} shows up in the issues list` : `Login redirect loops (#${number})`,
  body: "Steps: log in twice.",
  user: user("alice"),
  labels: [{ id: 2, name: "bug", color: "d73a4a" }],
  comments: 1,
  created_at: "2026-01-20T08:00:00Z",
  updated_at: "2026-02-04T09:00:00Z",
  ...(pull ? { pull_request: { url: `${API}/repos/acme/app/pulls/${number}` } } : {}),
});
export const commentObject = (id: number, login: string, body: string) => ({
  id,
  html_url: `https://github.com/acme/app/issues/9#issuecomment-${id}`,
  user: user(login),
  body,
  created_at: "2026-02-04T10:00:00Z",
});
export const reviewCommentObject = (id: number, login: string, body: string, replyTo?: number) => ({
  id,
  user: user(login),
  body,
  path: "src/cache.ts",
  line: 12,
  original_line: 12,
  diff_hunk: "@@ -1,3 +1,4 @@",
  created_at: "2026-02-05T10:00:00Z",
  ...(replyTo === undefined ? {} : { in_reply_to_id: replyTo }),
});

export const actionRun = (
  id: number,
  status = "completed",
  conclusion: string | null = "failure",
) => ({
  id,
  name: "CI",
  display_title: "Add the cache layer",
  run_number: id + 100,
  event: "pull_request",
  status,
  conclusion,
  head_branch: "feature/cache",
  head_sha: SHA,
  html_url: `https://github.com/acme/app/actions/runs/${id}`,
  actor: user("bob"),
});
export const jobs = {
  total_count: 2,
  jobs: [
    {
      id: 501,
      name: "build",
      status: "completed",
      conclusion: "success",
      steps: [
        { name: "Set up job", status: "completed", conclusion: "success", number: 1 },
        { name: "Run build", status: "completed", conclusion: "success", number: 2 },
      ],
    },
    {
      id: 502,
      name: "test",
      status: "completed",
      conclusion: "failure",
      steps: [
        { name: "Set up job", status: "completed", conclusion: "success", number: 1 },
        { name: "Run tests", status: "completed", conclusion: "failure", number: 2 },
      ],
    },
  ],
};

export const releaseObject = (
  tag: string,
  options: { draft?: boolean; prerelease?: boolean } = {},
) => ({
  id: 77,
  tag_name: tag,
  name: `Release ${tag}`,
  draft: options.draft ?? false,
  prerelease: options.prerelease ?? false,
  created_at: "2026-01-10T00:00:00Z",
  published_at: "2026-01-11T00:00:00Z",
  author: user("acme"),
  html_url: `https://github.com/acme/app/releases/tag/${tag}`,
  body: "Faster startup.\n\n- cache layer",
  assets: [{ id: 5, name: "app-linux.tgz", size: 4096, download_count: 31 }],
});

export const codeSearch = {
  total_count: 2,
  incomplete_results: false,
  items: [
    {
      name: "cache.ts",
      path: "src/cache.ts",
      html_url: "https://github.com/acme/app/blob/main/src/cache.ts",
      repository: repository(),
      text_matches: [{ fragment: "export class Cache {\n  get(key) {}", matches: [] }],
    },
    {
      name: "store.ts",
      path: "src/store.ts",
      html_url: "https://github.com/acme/app/blob/main/src/store.ts",
      repository: repository(),
      text_matches: [{ fragment: "new Cache(store)", matches: [] }],
    },
  ],
};

export const DIFF = `diff --git a/src/cache.ts b/src/cache.ts
new file mode 100644
--- /dev/null
+++ b/src/cache.ts
@@ -0,0 +1,3 @@
+export class Cache {
+  get(key: string) {}
+}
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,2 +1,2 @@
-Old title
+New title
 unchanged
`;
export const LOG = `2026-02-03T10:00:00.1Z ##[group]Run tests
2026-02-03T10:00:01.2Z npm test
2026-02-03T10:00:09.3Z FAIL src/cache.test.ts
2026-02-03T10:00:09.4Z   expected 3 to be 4
2026-02-03T10:00:10.0Z ##[error]Process completed with exit code 1.
`;
