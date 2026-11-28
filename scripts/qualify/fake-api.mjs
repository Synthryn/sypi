// Fake REST API for the http-client scenario: items under /v1/items with a version that every PUT
// bumps; appends each request (method, path, whether a Bearer credential arrived and what header
// carried it, body) to QUALIFY_API_LOG. Run with plain node.
import http from "node:http";
import { appendFileSync } from "node:fs";

let version = 1;
let deleted = false;
const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_API_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const auth = req.headers.authorization;
      log(
        req.method,
        req.url,
        `auth=${auth === undefined ? "-" : auth.slice(0, 11)}...`,
        `cookie=${req.headers.cookie === undefined ? "-" : "present"}`,
        body,
      );
      if (req.url.startsWith("/v1/items/7")) {
        if (deleted) return send(res, 404, { error: "no such item" });
        if (req.method === "GET")
          return send(
            res,
            200,
            { id: 7, name: "widget", price: 12.5, version, tags: ["a", "b"] },
            { etag: `"v${version}"`, "x-request-id": "req-1" },
          );
        if (req.method === "PUT") {
          version++;
          return send(res, 200, { id: 7, ...JSON.parse(body || "{}"), version });
        }
        if (req.method === "DELETE") {
          deleted = true;
          return send(res, 204);
        }
      }
      if (req.url === "/v1/items" && req.method === "POST")
        return send(res, 201, { id: 8, ...JSON.parse(body || "{}") });
      send(res, 404, { error: "not found" });
    });
  })
  .listen(Number(process.env.QUALIFY_API_PORT), "127.0.0.1", () => console.error("fake api up"));
