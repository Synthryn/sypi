// Fake GitLab REST API v4 built from the plugin's fixtures: answers the calls the package makes (merge
// requests, issues, pipelines, jobs, notes, a comment and a job retry) and appends every request (method,
// path, masked Authorization, User-Agent, JSON body) to QUALIFY_GITLAB_LOG. A request without
// `Authorization: Bearer ...` gets 401. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/gitlab/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_GITLAB_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const P = `/api/v4/projects/${f.ID}`;
const posted = [];
const routes = {
  "GET /api/v4/projects": () => f.PROJECTS,
  [`GET ${P}/merge_requests`]: (query) =>
    query.get("state") === "merged" ? [f.MR_MERGED] : [f.MR, f.MR_DRAFT],
  [`GET ${P}/merge_requests/12`]: () => f.MR,
  [`GET ${P}/merge_requests/12/diffs`]: () => f.DIFFS,
  [`GET ${P}/merge_requests/12/notes`]: () => [...posted, ...f.NOTES],
  [`POST ${P}/merge_requests/12/notes`]: (_, body) => {
    const note = {
      ...f.NOTE_POSTED,
      body: JSON.parse(body).body,
      created_at: "2025-11-22T09:00:00Z",
    };
    posted.unshift(note);
    return note;
  },
  [`GET ${P}/issues`]: (query) => (query.get("state") === "closed" ? [f.ISSUE_CLOSED] : [f.ISSUE]),
  [`GET ${P}/issues/7`]: () => f.ISSUE,
  [`GET ${P}/issues/7/notes`]: () => [f.NOTES[0]],
  [`GET ${P}/pipelines`]: (query) =>
    query.get("status") === "failed" ? [f.PIPELINE] : [f.PIPELINE, f.PASSED],
  [`GET ${P}/pipelines/9001`]: () => f.PIPELINE_DETAIL,
  [`GET ${P}/pipelines/9001/jobs`]: () => f.JOBS,
  [`POST ${P}/jobs/77002/retry`]: () => f.RETRIED,
};
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const [path, query = ""] = req.url.split("?");
      const auth = req.headers.authorization ?? "";
      log(
        req.method,
        req.url,
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 10)}...`}`,
        `ua=${req.headers["user-agent"] ?? "-"}`,
        `body=${body === "" ? "-" : body}`,
      );
      res.setHeader("content-type", "application/json");
      if (!auth.startsWith("Bearer "))
        return res.writeHead(401).end(JSON.stringify({ message: "401 Unauthorized" }));
      const answer = routes[`${req.method} ${path}`];
      if (!answer) return res.writeHead(404).end(JSON.stringify({ message: "404 Not Found" }));
      res
        .writeHead(req.method === "POST" ? 201 : 200)
        .end(JSON.stringify(answer(new URLSearchParams(query), body)));
    });
  })
  .listen(Number(process.env.QUALIFY_GITLAB_PORT), "127.0.0.1", () =>
    console.error("fake gitlab up"),
  );
