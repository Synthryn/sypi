// Fake error tracker (Sentry-compatible REST shapes) built from the plugin's fixtures: answers the
// organization-scoped issue, event, project and short id routes, keeps an issue's status and assignee
// after a PUT, and appends every request (method, path and query, masked Authorization, body) to
// QUALIFY_ERRORS_LOG. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/error-tracker/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_ERRORS_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const issues = f.ISSUES.map((entry) => ({ ...entry }));
const ORG = "/api/0/organizations/acme";
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const auth = req.headers.authorization;
      log(
        req.method,
        url.pathname + url.search,
        `authorization=${auth === undefined ? "-" : `${auth.slice(0, 13)}...`}`,
        body,
      );
      const path = url.pathname;
      const found = issues.find((entry) => path.startsWith(`${ORG}/issues/${entry.id}/`));
      if (req.method === "GET" && path === "/api/0/organizations/")
        return send(res, 200, f.ORGANIZATIONS);
      if (req.method === "GET" && path === `${ORG}/projects/`) return send(res, 200, f.PROJECTS);
      if (req.method === "GET" && path === `${ORG}/shortids/WEB-1A/`)
        return send(res, 200, { groupId: "1001" });
      if (req.method === "GET" && path === `${ORG}/issues/`) {
        const wanted = url.searchParams.getAll("project");
        const open = issues.filter((entry) => entry.status === "unresolved");
        return send(
          res,
          200,
          open.filter((entry) => wanted.length === 0 || wanted.includes(entry.project.id)),
        );
      }
      if (req.method === "GET" && found && path.endsWith("/events/latest/"))
        return send(res, 200, f.LATEST);
      if (req.method === "GET" && found && path.endsWith("/events/"))
        return send(res, 200, f.EVENTS);
      if (req.method === "GET" && found && path === `${ORG}/issues/${found.id}/`)
        return send(res, 200, found);
      if (req.method === "PUT" && found) {
        const change = JSON.parse(body || "{}");
        if (change.status) found.status = change.status;
        if (change.assignedTo !== undefined)
          found.assignedTo = change.assignedTo ? { name: change.assignedTo } : null;
        return send(res, 200, found);
      }
      send(res, 404, { detail: "not found" });
    });
  })
  .listen(Number(process.env.QUALIFY_ERRORS_PORT), "127.0.0.1", () =>
    console.error("fake error tracker up"),
  );
