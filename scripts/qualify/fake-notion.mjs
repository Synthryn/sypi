// Fake Notion REST API built from the plugin's fixtures: answers the calls the package makes and appends
// every request (method, path, masked Authorization, Notion-Version, JSON body) to QUALIFY_NOTION_LOG.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/notion/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_NOTION_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const list = (results, next = null) => ({
  object: "list",
  results,
  has_more: next !== null,
  next_cursor: next,
});
const error = (status, code, message) => [status, { object: "error", status, code, message }];
const NEW = "a1b2c3d4-0000-4000-8000-0000000000f1";

function answer(method, url, body) {
  const [path, query = ""] = url.split("?");
  const params = new URLSearchParams(query);
  const id = path.split("/")[3];
  if (method === "POST" && path === "/v1/search") {
    const kind = body.filter?.value;
    const words = String(body.query ?? "").toLowerCase();
    return [
      200,
      list(
        f.HITS.filter((hit) => !kind || hit.object === kind).filter(
          (hit) =>
            words === "" ||
            JSON.stringify(hit.object === "page" ? hit.properties : hit.title)
              .toLowerCase()
              .includes(words),
        ),
      ),
    ];
  }
  if (method === "GET" && path.startsWith("/v1/pages/")) {
    if (id === f.PAGE) return [200, f.PAGE_OBJECT];
    if (id === f.SUB) return [200, f.page(f.SUB, "Sub page")];
    if (id === f.DB)
      return error(400, "validation_error", "Provided ID is a database, not a page.");
    return error(404, "object_not_found", "Could not find page");
  }
  if (method === "GET" && path === `/v1/databases/${f.DB}`) return [200, f.DB_SCHEMA];
  if (method === "GET" && path.endsWith("/children")) {
    const all = id === f.PAGE ? f.BLOCKS : (f.NESTED[id] ?? []);
    const from = Number(params.get("start_cursor") ?? 0);
    const end = Math.min(all.length, from + Number(params.get("page_size") ?? 100));
    return [200, list(all.slice(from, end), end < all.length ? String(end) : null)];
  }
  if (method === "POST" && path === `/v1/databases/${f.DB}/query`)
    return [200, list(body.filter ? [f.ROWS[0]] : f.ROWS)];
  if (method === "PATCH" && path.endsWith("/children"))
    return [200, list([{ object: "block", id: "new-block" }])];
  if (method === "POST" && path === "/v1/pages")
    return [
      200,
      { object: "page", id: NEW, url: `https://www.notion.so/${NEW.replaceAll("-", "")}` },
    ];
  return error(404, "object_not_found", "no such route");
}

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
      log(
        req.method,
        req.url,
        `authorization=${auth === undefined ? "-" : `${auth.slice(0, 11)}...`}`,
        `version=${String(req.headers["notion-version"] ?? "-")}`,
        JSON.stringify(body),
      );
      const [status, reply] = answer(req.method ?? "GET", req.url ?? "/", body);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  })
  .listen(Number(process.env.QUALIFY_NOTION_PORT), "127.0.0.1", () =>
    console.error("fake notion up"),
  );
