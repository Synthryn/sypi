// Fake OTLP/HTTP collector: accepts JSON traces and metrics on /v1/traces and /v1/metrics and appends every
// request (method, path, masked Authorization, User-Agent, Content-Type, JSON body) to QUALIFY_OTLP_LOG. A
// request without `Authorization: Bearer ...` gets 401. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_OTLP_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const auth = req.headers.authorization ?? "";
      log(
        req.method,
        req.url,
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 10)}...`}`,
        `ua=${req.headers["user-agent"] ?? "-"}`,
        `ct=${req.headers["content-type"] ?? "-"}`,
        `body=${body === "" ? "-" : body}`,
      );
      res.setHeader("content-type", "application/json");
      if (!auth.startsWith("Bearer ")) return res.writeHead(401).end("{}");
      if (req.method !== "POST" || !["/v1/traces", "/v1/metrics"].includes(req.url))
        return res.writeHead(404).end("{}");
      res.writeHead(200).end("{}");
    });
  })
  .listen(Number(process.env.QUALIFY_OTLP_PORT), "127.0.0.1", () => console.error("fake otlp up"));
