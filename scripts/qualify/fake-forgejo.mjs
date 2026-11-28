// Fake Forgejo API built from the plugin's swagger-shaped fixtures; appends every request (method, path,
// masked Authorization, body) to QUALIFY_FORGEJO_LOG. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/forgejo/test/fixtures.ts";
const log = (...a) =>
  appendFileSync(
    process.env.QUALIFY_FORGEJO_LOG,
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
        body,
      );
      const p = url.pathname.replace(/^\/api\/v1\/repos\/acme\/app/, "");
      if (req.method === "POST") {
        if (p.endsWith("/comments"))
          return send(res, 201, { ...f.commentObject(77, "me", JSON.parse(body).body) });
        if (p.endsWith("/merge")) return send(res, 200, "", "text/plain");
        if (p.endsWith("/rerun")) return send(res, 201, "", "text/plain");
        if (p === "/issues") return send(res, 201, f.issueObject(12));
        return send(res, 201, f.pullRequest(9, { title: JSON.parse(body).title }));
      }
      if (p === "") return send(res, 200, f.repository());
      if (p === "/pulls")
        return send(
          res,
          200,
          [
            f.pullRequest(7, { head: "feature/x" }),
            f.pullRequest(8, { title: "Draft: rework cache", draft: true, author: "carol" }),
            f.pullRequest(5, { state: "closed", merged: true, title: "Fix login redirect" }),
          ].filter((x) => url.searchParams.get("state") !== "open" || x.state === "open"),
        );
      if (/^\/pulls\/\d+\.diff$/.test(p)) return send(res, 200, f.DIFF_TWO, "text/plain");
      if (/^\/pulls\/\d+\/files$/.test(p)) return send(res, 200, f.changedFiles);
      if (/^\/pulls\/\d+\/reviews$/.test(p))
        return send(res, 200, [
          f.reviewObject(11, "bob", "REQUEST_CHANGES", "Please rename it.", 1),
          f.reviewObject(12, "dave", "APPROVED", ""),
        ]);
      if (/^\/pulls\/\d+\/reviews\/11\/comments$/.test(p))
        return send(res, 200, [
          f.reviewComment(31, 11, "bob", "src/feature.ts", 12, "Rename this to featureFlag."),
        ]);
      let m;
      if ((m = p.match(/^\/pulls\/(\d+)$/)))
        return send(res, 200, f.pullRequest(Number(m[1]), { head: "feature/x" }));
      if (p.startsWith("/commits/") && p.endsWith("/status"))
        return send(res, 200, f.combinedStatus);
      if (p === "/labels") return send(res, 200, [f.labelObject(4, "bug")]);
      if (p === "/issues") return send(res, 200, [f.issueObject(9), f.issueObject(10, "closed")]);
      if ((m = p.match(/^\/issues\/(\d+)$/))) return send(res, 200, f.issueObject(Number(m[1])));
      if (/^\/issues\/\d+\/comments$/.test(p))
        return send(res, 200, [f.commentObject(1, "alice", "Reproduced on main.")]);
      if (p === "/actions/runs")
        return send(res, 200, {
          workflow_runs: [f.actionRun(9), f.actionRun(8, "success"), f.actionRun(7, "running")],
          total_count: 3,
        });
      if ((m = p.match(/^\/actions\/runs\/(\d+)$/)))
        return send(res, 200, f.actionRun(Number(m[1])));
      if (/^\/actions\/runs\/\d+\/jobs$/.test(p)) return send(res, 200, f.jobs);
      if (/^\/actions\/jobs\/\d+\/logs$/.test(p)) return send(res, 200, f.LOG, "text/plain");
      send(res, 404, { message: "not found", url: req.url });
    });
  })
  .listen(Number(process.env.QUALIFY_FORGEJO_PORT), "127.0.0.1", () =>
    console.error("fake forgejo up"),
  );
