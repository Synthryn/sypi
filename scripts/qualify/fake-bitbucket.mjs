// Fake Bitbucket Cloud REST API 2.0 built from the plugin's fixtures: answers the calls the package makes
// (repositories, pull requests with a second page, diffstat, comments, build statuses, pipelines and steps;
// approve, unapprove, a comment, a merge and a pipeline rerun that stay done) and appends every request (method,
// path, user, masked secret, body) to QUALIFY_BITBUCKET_LOG. A request without Basic credentials gets 401.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/bitbucket/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_BITBUCKET_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const API = `http://127.0.0.1:${process.env.QUALIFY_BITBUCKET_PORT}/2.0`;
const R = "/2.0/repositories/acme/web";
const page = (values, next) => ({
  pagelen: values.length,
  size: values.length,
  page: 1,
  values,
  ...(next ? { next } : {}),
});
const posted = [];
let merged = false;
let approved = false;
const LATER = { ...f.PR, id: 14, title: "Bump the toolchain", updated_on: "2025-11-12T09:00:00Z" };
const pr = () => ({
  ...f.PR,
  state: merged ? "MERGED" : "OPEN",
  participants: f.PR.participants.map((p) =>
    p.role === "REVIEWER" && p.user.nickname === "cy" ? { ...p, approved } : p,
  ),
});
const routes = {
  "GET /2.0/repositories/acme": () => page(f.REPOS),
  [`GET ${R}/pullrequests`]: (query, url) => {
    const state = query.get("state");
    if (state === "MERGED") return page([f.PR_MERGED]);
    if (state === "DECLINED") return page([f.PR_DECLINED]);
    if (query.get("page") === "2") return page([LATER]);
    const next = new URL(url, API);
    next.searchParams.set("page", "2");
    return page([pr(), f.PR_DRAFT], `${API}${next.pathname.slice(4)}${next.search}`);
  },
  [`GET ${R}/pullrequests/12`]: () => pr(),
  [`GET ${R}/pullrequests/13`]: () => f.PR_DRAFT,
  [`GET ${R}/pullrequests/13/diffstat`]: () => page([]),
  [`GET ${R}/pullrequests/13/comments`]: () => page([]),
  [`GET ${R}/pullrequests/12/diffstat`]: () => page(f.DIFFSTAT),
  [`GET ${R}/pullrequests/12/comments`]: () => page([...posted, ...f.COMMENTS]),
  [`GET ${R}/pullrequests/12/statuses`]: () => page(f.STATUSES),
  [`GET ${R}/pullrequests/13/statuses`]: () => page([]),
  [`GET ${R}/pullrequests/14/statuses`]: () => page(f.PASSED),
  [`GET ${R}/pullrequests/9/statuses`]: () => page(f.PASSED),
  [`GET ${R}/pullrequests/8/statuses`]: () => page([]),
  [`POST ${R}/pullrequests/12/approve`]: () => ((approved = true), { approved: true }),
  [`DELETE ${R}/pullrequests/12/approve`]: () => ((approved = false), null),
  [`POST ${R}/pullrequests/12/comments`]: (_, __, body) => {
    const made = {
      ...f.COMMENT_POSTED,
      content: { raw: JSON.parse(body).content.raw },
      created_on: "2025-11-22T09:00:00Z",
    };
    posted.unshift(made);
    return made;
  },
  [`POST ${R}/pullrequests/12/merge`]: () => ((merged = true), pr()),
  [`GET ${R}/pipelines/`]: () => page(f.PIPELINES),
  [`GET ${R}/pipelines/${f.ENCODED}/steps/`]: () => page(f.STEPS),
  [`POST ${R}/pipelines/`]: () => f.RERUN,
};
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const [path, query = ""] = req.url.split("?");
      const auth = req.headers.authorization ?? "";
      const basic = /^Basic ([A-Za-z0-9+/=]+)$/u.exec(auth);
      // The username is logged; the secret never is.
      const user = basic ? Buffer.from(basic[1], "base64").toString().split(":")[0] : "-";
      log(
        req.method,
        req.url,
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 6)}...`}`,
        `user=${user}`,
        `ua=${req.headers["user-agent"] ?? "-"}`,
        `body=${body === "" ? "-" : body}`,
      );
      res.setHeader("content-type", "application/json");
      if (!basic)
        return res
          .writeHead(401)
          .end(JSON.stringify({ type: "error", error: { message: "Unauthorized" } }));
      const answer = routes[`${req.method} ${path}`];
      if (!answer)
        return res
          .writeHead(404)
          .end(JSON.stringify({ type: "error", error: { message: "Not found" } }));
      const reply = answer(new URLSearchParams(query), req.url, body);
      if (reply === null) return res.writeHead(204).end();
      res
        .writeHead(
          req.method === "POST" && !path.endsWith("/approve") && !path.endsWith("/merge")
            ? 201
            : 200,
        )
        .end(JSON.stringify(reply));
    });
  })
  .listen(Number(process.env.QUALIFY_BITBUCKET_PORT), "127.0.0.1", () =>
    console.error("fake bitbucket up"),
  );
