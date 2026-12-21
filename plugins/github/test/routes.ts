import {
  DIFF,
  LOG,
  SHA,
  actionRun,
  changedFiles,
  checkRuns,
  codeSearch,
  combinedStatus,
  commentObject,
  issueObject,
  jobs,
  pullRequest,
  releaseObject,
  repository,
  reviewCommentObject,
} from "./fixtures.ts";

export const json = (value: unknown, status = 200) => ({ status, body: JSON.stringify(value) });
const R = "/repos/acme/app";
const HEAD = "head=acme%3Afeature%2Fcache";

/** Answers for `METHOD path?query`, as the CLI and the network destinations see them. */
export const routes = {
  [`GET ${R}`]: json(repository()),
  [`GET ${R}/pulls?state=open&per_page=10&page=1`]: json([
    pullRequest(7),
    pullRequest(8, { draft: true, author: "carol", title: "Rework the cache" }),
    pullRequest(5, { state: "closed", merged: true, title: "Fix login redirect" }),
  ]),
  [`GET ${R}/pulls?state=open&per_page=5&page=1`]: json([pullRequest(7)]),
  [`GET ${R}/pulls?state=open&per_page=1&page=1&${HEAD}`]: json([pullRequest(7)]),
  [`GET /search/issues?q=repo%3Aacme%2Fapp+is%3Apr+is%3Aopen+author%3Acarol&per_page=10&page=1`]:
    json({
      total_count: 1,
      items: [pullRequest(8, { draft: true, author: "carol", title: "Rework the cache" })],
    }),
  [`GET /search/issues?q=repo%3Aacme%2Fapp+is%3Apr+is%3Aclosed+label%3A%22bug%22&per_page=10&page=1`]:
    json({
      total_count: 1,
      items: [pullRequest(5, { state: "closed", merged: true, title: "Fix login redirect" })],
    }),
  [`GET ${R}/issues?state=open&per_page=10&page=1&labels=bug&creator=dave`]: json([issueObject(9)]),
  [`GET ${R}/pulls/7`]: json(pullRequest(7)),
  [`GET ${R}/pulls/7 diff`]: { status: 200, body: DIFF },
  [`GET ${R}/pulls/7/files?per_page=30&page=1`]: json(changedFiles),
  [`GET ${R}/pulls/7/files?per_page=10&page=1`]: json(changedFiles),
  [`GET ${R}/commits/${SHA}/check-runs?per_page=50`]: json(checkRuns),
  [`GET ${R}/commits/${SHA}/status`]: json(combinedStatus),
  [`GET ${R}/pulls/7/comments?per_page=5&page=1`]: json([
    reviewCommentObject(31, "alice", "This misses the TTL."),
    reviewCommentObject(32, "bob", "Good catch, fixed.", 31),
  ]),
  [`GET ${R}/pulls/7/comments?per_page=2&page=1`]: json([
    reviewCommentObject(31, "alice", "This misses the TTL."),
  ]),
  [`GET ${R}/pulls/7/comments?per_page=10&page=1`]: json([
    reviewCommentObject(31, "alice", "This misses the TTL."),
    reviewCommentObject(32, "bob", "Good catch, fixed.", 31),
  ]),
  [`GET ${R}/issues?state=open&per_page=10&page=1`]: json([
    issueObject(9),
    issueObject(10, "open", true),
  ]),
  [`GET /search/issues?q=repo%3Aacme%2Fapp+is%3Aissue+is%3Aopen+redirect&per_page=10&page=1`]: json(
    {
      total_count: 1,
      items: [issueObject(9)],
    },
  ),
  [`GET ${R}/issues/9`]: json(issueObject(9)),
  [`GET ${R}/issues/9/comments?per_page=10&page=1`]: json([
    commentObject(1, "carol", "Same here on Safari."),
  ]),
  [`GET ${R}/actions/runs?per_page=10&page=1`]: json({
    total_count: 3,
    workflow_runs: [
      actionRun(9),
      actionRun(8, "completed", "success"),
      actionRun(7, "in_progress", null),
    ],
  }),
  [`GET ${R}/actions/runs?per_page=8&page=1`]: json({
    total_count: 1,
    workflow_runs: [actionRun(9)],
  }),
  [`GET ${R}/actions/runs/9`]: json(actionRun(9)),
  [`GET ${R}/actions/runs/9/jobs?per_page=30`]: json(jobs),
  [`GET ${R}/actions/jobs/502/logs`]: { status: 200, body: LOG },
  [`GET /search/code?q=Cache+repo%3Aacme%2Fapp&per_page=10&page=1`]: json(codeSearch),
  [`GET ${R}/releases?per_page=10&page=1`]: json([
    releaseObject("v1.1.0-rc1", { prerelease: true }),
    releaseObject("v1.0.0"),
  ]),
  [`GET ${R}/releases/latest`]: json(releaseObject("v1.0.0")),
  [`GET ${R}/releases/tags/v1.0.0`]: json(releaseObject("v1.0.0")),
  [`POST ${R}/issues/9/comments`]: json(
    { html_url: "https://github.com/acme/app/issues/9#issuecomment-5" },
    201,
  ),
  [`POST ${R}/issues/7/comments`]: json(
    { html_url: "https://github.com/acme/app/pull/7#issuecomment-6" },
    201,
  ),
  [`POST ${R}/issues`]: json({ html_url: "https://github.com/acme/app/issues/11" }, 201),
  [`PATCH ${R}/pulls/7`]: json({ html_url: "https://github.com/acme/app/pull/7" }),
  [`PUT ${R}/pulls/7/merge`]: json({ merged: true, message: "Pull Request successfully merged" }),
  [`POST ${R}/pulls/7/requested_reviewers`]: json(
    { html_url: "https://github.com/acme/app/pull/7" },
    201,
  ),
  [`POST ${R}/issues/7/labels`]: json([{ name: "bug" }]),
  [`POST ${R}/pulls`]: json({ html_url: "https://github.com/acme/app/pull/12" }, 201),
  [`POST ${R}/pulls/7/reviews`]: json(
    { html_url: "https://github.com/acme/app/pull/7#pullrequestreview-4" },
    200,
  ),
};

export const ORIGIN =
  '[remote "origin"]\n\turl = git@github.com:acme/app.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';
export const BRANCH = { config: ORIGIN, head: "ref: refs/heads/feature/cache\n" };
