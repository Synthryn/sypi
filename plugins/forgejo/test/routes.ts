import {
  DIFF_TWO,
  LOG,
  SHA,
  actionRun,
  changedFiles,
  combinedStatus,
  commentObject,
  issueObject,
  jobs,
  labelObject,
  pullRequest,
  repository,
  reviewComment,
  reviewObject,
} from "./fixtures.ts";
import { json, type Route } from "./server.ts";

export const API = "/api/v1/repos/acme/app";

/** The answers a small Forgejo gives for acme/app: pull request 7, issue 9, run 9. */
export function forgeRoutes(): Record<string, Route> {
  return {
    [`GET ${API}`]: json(repository()),
    [`GET ${API}/pulls?state=open&limit=8&page=1`]: json([
      pullRequest(7, { head: "feature/x" }),
      pullRequest(8, { title: "Draft: rework cache", draft: true, author: "carol" }),
    ]),
    [`GET ${API}/pulls?state=open&limit=50&page=1`]: json([pullRequest(7, { head: "feature/x" })]),
    [`GET ${API}/pulls?state=open&limit=5&page=1`]: json([pullRequest(7, { head: "feature/x" })]),
    [`GET ${API}/pulls/7`]: json(pullRequest(7, { head: "feature/x" })),
    [`GET ${API}/pulls/7/files?limit=30&page=1`]: json(changedFiles),
    [`GET ${API}/pulls/7/files?limit=5&page=1`]: json(changedFiles),
    [`GET ${API}/commits/${SHA}/status`]: json(combinedStatus),
    [`GET ${API}/pulls/7.diff`]: { status: 200, body: DIFF_TWO },
    [`GET ${API}/pulls/7/reviews?limit=10&page=1`]: json([
      reviewObject(11, "bob", "REQUEST_CHANGES", "Please rename it.", 1),
      reviewObject(12, "dave", "APPROVED", "", 0),
    ]),
    [`GET ${API}/pulls/7/reviews/11/comments`]: json([
      reviewComment(31, 11, "bob", "src/feature.ts", 12, "Rename this to featureFlag."),
    ]),
    [`GET ${API}/labels?limit=50`]: json([labelObject(4, "bug"), labelObject(5, "docs")]),
    [`GET ${API}/issues?state=open&type=issues&limit=5&page=1`]: json([issueObject(9)]),
    [`GET ${API}/issues?state=open&type=issues&limit=8&page=1`]: json([issueObject(9)]),
    [`GET ${API}/issues/9`]: json(issueObject(9)),
    [`GET ${API}/issues/9/comments?limit=10&page=1`]: json([
      commentObject(1, "alice", "Reproduced on main."),
    ]),
    [`GET ${API}/actions/runs?limit=8&page=1`]: json({
      workflow_runs: [actionRun(9), actionRun(8, "success")],
      total_count: 2,
    }),
    [`GET ${API}/actions/runs/9`]: json(actionRun(9)),
    [`GET ${API}/actions/runs/9/jobs`]: json(jobs),
    [`GET ${API}/actions/jobs/502/logs?format=text`]: { status: 200, body: LOG },
    [`GET ${API}/actions/jobs/501/logs?format=text`]: { status: 200, body: "compiled ok\n" },
    [`POST ${API}/pulls/7/merge`]: { status: 200, body: "" },
    [`POST ${API}/actions/runs/9/rerun`]: { status: 201, body: "" },
    [`POST ${API}/issues`]: json(
      { number: 12, html_url: "http://forge.test/acme/app/issues/12" },
      201,
    ),
    [`POST ${API}/issues/9/comments`]: json(
      { html_url: "http://forge.test/acme/app/issues/9#c5" },
      201,
    ),
    [`POST ${API}/issues/7/comments`]: json(
      { html_url: "http://forge.test/acme/app/pulls/7#c6" },
      201,
    ),
  };
}

/** A checkout on branch feature/x whose HEAD is the commit the fixtures report checks for. */
export const CHECKOUT = {
  config: '[remote "origin"]\n\turl = git@127.0.0.1:acme/app.git\n',
  head: "ref: refs/heads/feature/x\n",
  refs: { "refs/heads/feature/x": SHA },
};
