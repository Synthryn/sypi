// Fake Linear GraphQL API built from the plugin's fixtures: POST /graphql answers by the document it
// receives; appends every request (masked Authorization, operation, variables) to QUALIFY_LINEAR_LOG.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/linear/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_LINEAR_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const detail = (id) => (id === "ENG-1" ? f.DETAIL : null);
const ok = (name, success) => ({ [name]: { success: true, ...success } });
/** The first document fragment found wins, most specific first. */
const answers = [
  ["{ viewer", () => ({ viewer: f.ME })],
  ["teams(first", () => ({ teams: f.TEAMS })],
  ["states(first", () => ({ team: { states: f.STATE_LIST } })],
  ["members(first", () => ({ team: { members: f.MEMBERS } })],
  ["cycles(first", () => ({ team: { cycles: f.CYCLES } })],
  ["issueLabels(", () => ({ issueLabels: f.LABELS })],
  ["projects(first", () => ({ projects: f.PROJECTS, team: { projects: f.PROJECTS } })],
  ["issue(id:", (v) => ({ issue: detail(v.id) })],
  ["labels(first: 8)", () => ({ issues: f.ISSUE_LIST })],
  ["issues(filter", () => ({ issues: f.ASSIGNED })],
  ["issueUpdate(", () => ok("issueUpdate", { issue: { identifier: "ENG-1", url: f.DETAIL.url } })],
  ["issueCreate(", () => ok("issueCreate", { issue: { identifier: "ENG-9", url: f.DETAIL.url } })],
  ["commentCreate(", () => ok("commentCreate", { comment: { url: f.DETAIL.url } })],
];
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const auth = req.headers.authorization;
      let input = { query: "", variables: {} };
      try {
        input = JSON.parse(body);
      } catch {
        // logged below with an empty document
      }
      const found = answers.find(([needle]) => input.query.includes(needle));
      log(
        req.method,
        req.url,
        `authorization=${auth === undefined ? "-" : `${auth.slice(0, 13)}...`}`,
        `op=${input.query.replaceAll(/\s+/gu, " ").slice(0, 40)}`,
        JSON.stringify(input.variables),
      );
      const ready = req.method === "POST" && req.url === "/graphql" && found;
      res.writeHead(ready ? 200 : 404, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          ready ? { data: found[1](input.variables) } : { errors: [{ message: "not found" }] },
        ),
      );
    });
  })
  .listen(Number(process.env.QUALIFY_LINEAR_PORT), "127.0.0.1", () =>
    console.error("fake linear up"),
  );
