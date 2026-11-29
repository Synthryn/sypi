// Fake Discord REST API v10 built from the plugin's fixtures: answers the calls the package makes (guilds,
// channels, active threads, messages, a message post) and appends every request (method, path, masked
// Authorization, User-Agent, JSON body) to QUALIFY_DISCORD_LOG. A request without `Authorization: Bot ...`
// gets 401. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/discord/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_DISCORD_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const routes = {
  "GET /api/v10/users/@me/guilds": () => [f.ACME],
  [`GET /api/v10/guilds/${f.ACME.id}/channels`]: () => f.GUILD_CHANNELS,
  [`GET /api/v10/guilds/${f.ACME.id}/threads/active`]: () => ({ threads: [f.THREAD_CHANNEL] }),
  [`GET /api/v10/channels/${f.GENERAL.id}/messages`]: () => f.HISTORY,
  [`GET /api/v10/channels/${f.THREAD_CHANNEL.id}/messages`]: () => f.IN_THREAD,
  [`POST /api/v10/channels/${f.GENERAL.id}/messages`]: () => f.POSTED,
};
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const path = req.url.split("?")[0];
      const auth = req.headers.authorization ?? "";
      log(
        req.method,
        req.url,
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 8)}...`}`,
        `ua=${req.headers["user-agent"] ?? "-"}`,
        `body=${body === "" ? "-" : body}`,
      );
      res.writeHead(200, { "content-type": "application/json" });
      if (!auth.startsWith("Bot "))
        return res.writeHead(401).end(JSON.stringify({ message: "401: Unauthorized", code: 0 }));
      const answer = routes[`${req.method} ${path}`];
      if (!answer)
        return res.writeHead(404).end(JSON.stringify({ message: "404: Not Found", code: 0 }));
      res.end(JSON.stringify(answer()));
    });
  })
  .listen(Number(process.env.QUALIFY_DISCORD_PORT), "127.0.0.1", () =>
    console.error("fake discord up"),
  );
