// Fake Confluence Cloud built from the plugin's fixtures: answers the v2 pages/spaces and v1 search calls the
// package makes (a page written by PUT or POST stays written) and appends every request (method, path, the
// masked Authorization header, JSON body) to QUALIFY_CONFLUENCE_LOG. Requests without Basic credentials get 401.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import { createServer } from "../../plugins/confluence/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_CONFLUENCE_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const { serve } = createServer(`http://127.0.0.1:${process.env.QUALIFY_CONFLUENCE_PORT}`);

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (part) => (raw += part));
    req.on("end", () => {
      let body = {};
      try {
        body = raw === "" ? {} : JSON.parse(raw);
      } catch {
        // logged below with an empty body
      }
      const auth = req.headers.authorization;
      const basic = /^Basic ([A-Za-z0-9+/=]+)$/u.exec(auth ?? "");
      // The email is logged; the token never is.
      const user = basic ? Buffer.from(basic[1], "base64").toString().split(":")[0] : "-";
      log(
        req.method,
        req.url,
        `authorization=${auth === undefined ? "-" : `${auth.slice(0, 5)}...`}`,
        `user=${user}`,
        JSON.stringify(body),
      );
      const [status, reply] = basic
        ? serve(req.method ?? "GET", req.url ?? "/", body)
        : [401, { errors: [{ status: 401, title: "Unauthorized" }] }];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  })
  .listen(Number(process.env.QUALIFY_CONFLUENCE_PORT), "127.0.0.1", () =>
    console.error("fake confluence up"),
  );
