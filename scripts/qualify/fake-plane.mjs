// Fake Plane API (v1 shapes) built from the plugin's fixtures; appends every request (method, path,
// masked X-API-Key, body) to QUALIFY_PLANE_LOG. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/plane/test/fixtures.ts";
const log = (...a) =>
  appendFileSync(
    process.env.QUALIFY_PLANE_LOG,
    `${new Date().toISOString().slice(11, 23)} ${a.join(" ")}\n`,
  );
const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const NOT_FOUND = { error: "not found" };
const answers = {
  "GET /api/v1/users/me/": f.ME,
  [`GET ${f.SPACE}/projects/`]: f.projects,
  [`GET ${f.SPACE}/projects/p-web/states/`]: f.states,
  [`GET ${f.SPACE}/projects/p-api/states/`]: f.states,
  [`GET ${f.SPACE}/projects/p-web/labels/`]: f.labels,
  [`GET ${f.SPACE}/projects/p-web/project-members/`]: f.members,
  [`GET ${f.SPACE}/projects/p-web/work-items/`]: f.webItemsPage,
  [`GET ${f.SPACE}/projects/p-api/work-items/`]: f.apiItemsPage,
  [`GET ${f.SPACE}/projects/p-web/work-items/i-1/comments/`]: f.comments,
  [`GET ${f.SPACE}/work-items/WEB-1/`]: f.detail,
  [`GET ${f.SPACE}/projects/p-web/cycles/`]: f.cycles,
  [`GET ${f.SPACE}/projects/p-web/modules/`]: f.modules,
  [`PATCH ${f.SPACE}/projects/p-web/work-items/i-1/`]: { id: "i-1" },
};
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const key = req.headers["x-api-key"] ?? "-";
      log(
        req.method,
        url.pathname + url.search,
        `key=${key === "-" ? "-" : `${String(key).slice(0, 10)}...`}`,
        "authorization=" + (req.headers.authorization === undefined ? "-" : "present"),
        body,
      );
      const answer = answers[`${req.method} ${url.pathname}`];
      send(res, answer === undefined ? 404 : 200, answer ?? NOT_FOUND);
    });
  })
  .listen(Number(process.env.QUALIFY_PLANE_PORT), "127.0.0.1", () =>
    console.error("fake plane up"),
  );
