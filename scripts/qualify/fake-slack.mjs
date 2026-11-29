// Fake Slack Web API built from the plugin's fixtures: POST /api/<method> with a form body answers by method;
// appends every request (Authorization header, token field masked, the other fields) to QUALIFY_SLACK_LOG.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/slack/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_SLACK_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const channels = [f.GENERAL, f.SECRET, f.RANDOM];
const answers = {
  "users.conversations": () => ({ channels, response_metadata: { next_cursor: "" } }),
  "conversations.list": () => ({ channels: [...channels, f.OTHER] }),
  "conversations.info": (p) => ({
    channel: channels.find((c) => c.id === p.get("channel")) ?? f.GENERAL,
  }),
  "conversations.history": () => ({ messages: f.HISTORY, has_more: false }),
  "conversations.replies": () => ({ messages: f.THREAD, has_more: false }),
  "search.messages": () => ({ messages: { total: 2, matches: f.MATCHES } }),
  "chat.postMessage": () => ({
    channel: f.POSTED.channel,
    ts: f.POSTED.ts,
    message: f.POSTED.message,
  }),
};
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const form = new URLSearchParams(body);
      const token = form.get("token");
      form.delete("token");
      const method = req.url.replace(/^\/api\//u, "");
      log(
        req.method,
        req.url,
        `authorization=${req.headers.authorization ?? "-"}`,
        `token=${token === null ? "-" : `${token.slice(0, 9)}...`}`,
        `fields=${JSON.stringify(Object.fromEntries(form))}`,
      );
      res.writeHead(200, { "content-type": "application/json" });
      if (token === null) return res.end(JSON.stringify({ ok: false, error: "not_authed" }));
      if (method === "users.info")
        return res.end(JSON.stringify(f.userInfo(form.get("user") ?? "")));
      const answer = answers[method];
      res.end(
        JSON.stringify(
          answer ? { ok: true, ...answer(form) } : { ok: false, error: "unknown_method" },
        ),
      );
    });
  })
  .listen(Number(process.env.QUALIFY_SLACK_PORT), "127.0.0.1", () =>
    console.error("fake slack up"),
  );
