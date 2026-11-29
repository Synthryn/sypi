// Fake pet store for the openapi scenario: GET /v1/pets, GET /v1/pets/<id> and POST /v1/pets answer like
// the fixture spec says, and every request (method, path, masked Authorization, User-Agent, body) is
// appended to QUALIFY_OPENAPI_LOG. A request without `Authorization: Bearer ...` gets 401.
import http from "node:http";
import { appendFileSync } from "node:fs";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_OPENAPI_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const PETS = [
  { id: 1, name: "Rex", tag: "dog" },
  { id: 2, name: "Tom", tag: "cat" },
];
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const [path] = req.url.split("?");
      const auth = req.headers.authorization ?? "";
      log(
        req.method,
        req.url,
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 10)}...`}`,
        `ua=${req.headers["user-agent"] ?? "-"}`,
        `body=${body === "" ? "-" : body}`,
      );
      res.setHeader("content-type", "application/json");
      res.setHeader("x-request-id", "qualify-1");
      if (!auth.startsWith("Bearer "))
        return res.writeHead(401).end(JSON.stringify({ code: 401, message: "Unauthorized" }));
      if (req.method === "GET" && path === "/v1/ping") return res.writeHead(200).end('{"ok":true}');
      if (req.method === "GET" && path === "/v1/pets")
        return res.writeHead(200).end(JSON.stringify(PETS));
      const one = /^\/v1\/pets\/(\d+)$/u.exec(path)?.[1];
      const found = PETS.find((pet) => String(pet.id) === one);
      if (req.method === "GET" && one)
        return found
          ? res.writeHead(200).end(JSON.stringify(found))
          : res.writeHead(404).end(JSON.stringify({ code: 404, message: "No such pet" }));
      if (req.method === "POST" && path === "/v1/pets")
        return res.writeHead(201).end(JSON.stringify({ id: 7, ...JSON.parse(body || "{}") }));
      res.writeHead(404).end(JSON.stringify({ code: 404, message: "Not Found" }));
    });
  })
  .listen(Number(process.env.QUALIFY_OPENAPI_PORT), "127.0.0.1", () =>
    console.error("fake openapi up"),
  );
