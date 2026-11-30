// Fake OSV.dev API and CISA known-exploited feed built from the plugin's test data: POST /v1/querybatch (minimist
// pages over two calls), GET /v1/vulns/<id> and GET /feeds/known_exploited_vulnerabilities.json. Every request
// (method, path, body) goes to QUALIFY_OSV_LOG. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import { KEV_FEED, osvAnswer } from "../../plugins/dep-updates/test/osv-data.ts";

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      appendFileSync(
        process.env.QUALIFY_OSV_LOG,
        `${new Date().toISOString().slice(11, 23)} ${req.method} ${req.url} body=${body}\n`,
      );
      const route = req.url.startsWith("/v1/") ? req.url.slice(4) : "";
      const reply =
        req.url === "/feeds/known_exploited_vulnerabilities.json"
          ? { statusCode: 200, body: KEV_FEED }
          : route === ""
            ? { statusCode: 404, body: "{}" }
            : osvAnswer(route, body === "" ? {} : JSON.parse(body));
      res.writeHead(reply.statusCode, { "Content-Type": "application/json" }).end(reply.body);
    });
  })
  .listen(Number(process.env.QUALIFY_OSV_PORT), "127.0.0.1", () => console.error("fake osv up"));
