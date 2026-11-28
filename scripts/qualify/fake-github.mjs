// Fake GitHub API built from the plugin's fixtures; appends every request (method, path, masked
// Authorization, User-Agent, body) to QUALIFY_GITHUB_LOG. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/github/test/fixtures.ts";
const log = (...a) =>
  appendFileSync(
    process.env.QUALIFY_GITHUB_LOG,
    `${new Date().toISOString().slice(11, 23)} ${a.join(" ")}\n`,
  );
const send = (res, status, body, type = "application/json") => {
  res.writeHead(status, { "content-type": type });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const auth = req.headers.authorization ?? "-";
      log(
        req.method,
        url.pathname + url.search,
        "auth=" + (auth === "-" ? "-" : auth.slice(0, 12) + "..."),
        "ua=" + (req.headers["user-agent"] ?? "-"),
        body,
      );
      const p = url.pathname.replace(/^\/repos\/acme\/app/, "");
      if (req.method === "POST") {
        if (p.endsWith("/comments"))
          return send(res, 201, { ...f.commentObject(77, "me", JSON.parse(body).body) });
        return send(res, 201, f.pullRequest(9, { title: JSON.parse(body).title }));
      }
      if (p === "") return send(res, 200, f.repository());
      if (p === "/pulls")
        return send(
          res,
          200,
          [
            f.pullRequest(7),
            f.pullRequest(8, { draft: true, author: "carol", title: "Rework the cache" }),
            f.pullRequest(5, { state: "closed", merged: true, title: "Fix login redirect" }),
          ].filter((x) => url.searchParams.get("state") !== "open" || x.state === "open"),
        );
      let m;
      if ((m = p.match(/^\/pulls\/(\d+)$/)))
        return String(req.headers.accept).includes("diff")
          ? send(res, 200, f.DIFF, "text/plain")
          : send(res, 200, f.pullRequest(Number(m[1])));
      if (/^\/pulls\/\d+\/files$/.test(p)) return send(res, 200, f.changedFiles);
      if (/^\/pulls\/\d+\/comments$/.test(p))
        return send(res, 200, [f.reviewCommentObject(31, "alice", "This misses the TTL.")]);
      if (p.startsWith("/commits/") && p.endsWith("/check-runs"))
        return send(res, 200, f.checkRuns);
      if (p.startsWith("/commits/") && p.endsWith("/status"))
        return send(res, 200, f.combinedStatus);
      if (p === "/issues") return send(res, 200, [f.issueObject(9), f.issueObject(10, "closed")]);
      if ((m = p.match(/^\/issues\/(\d+)$/))) return send(res, 200, f.issueObject(Number(m[1])));
      if (/^\/issues\/\d+\/comments$/.test(p))
        return send(res, 200, [f.commentObject(1, "alice", "Reproduced on main.")]);
      if (p === "/actions/runs")
        return send(res, 200, {
          workflow_runs: [f.actionRun(9), f.actionRun(8, "completed", "success")],
          total_count: 2,
        });
      if ((m = p.match(/^\/actions\/runs\/(\d+)$/)))
        return send(res, 200, f.actionRun(Number(m[1])));
      if (/^\/actions\/runs\/\d+\/jobs$/.test(p)) return send(res, 200, f.jobs);
      send(res, 404, { message: "Not Found", url: req.url });
    });
  })
  .listen(Number(process.env.QUALIFY_GITHUB_PORT), "127.0.0.1", () =>
    console.error("fake github up"),
  );
