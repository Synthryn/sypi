// Fake PagerDuty REST API v2 built from the plugin's fixtures: answers the calls the package makes (incident
// lists by status, one incident with its log entries and notes, on-calls, acknowledge/resolve and a note) and
// appends every request (method, path, masked Authorization, Accept, From, JSON body) to
// QUALIFY_PAGERDUTY_LOG. A request without `Authorization: Token token=...` gets 401. An acknowledged or
// resolved incident answers its new status afterwards. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/incidents/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_PAGERDUTY_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const incidents = new Map(
  [f.INCIDENT, f.ACKED, f.RESOLVED].map((entry) => [entry.id, { ...entry }]),
);
const notes = [...f.NOTES];
const byStatus = (statuses) =>
  [...incidents.values()].filter((entry) => statuses.includes(entry.status));
const known = (id) => incidents.get(id);
const sorted = (rows) =>
  rows.toSorted((a, b) => (a.urgency === b.urgency ? 0 : a.urgency === "high" ? -1 : 1));

const routes = [
  [
    /^GET \/incidents$/u,
    (_, query) => ({
      incidents: sorted(byStatus(query.getAll("statuses[]"))),
      more: false,
    }),
  ],
  [/^GET \/incidents\/([A-Z0-9]+)$/u, ([id]) => known(id) && { incident: known(id) }],
  [
    /^GET \/incidents\/([A-Z0-9]+)\/log_entries$/u,
    ([id]) => known(id) && { log_entries: id === f.INCIDENT.id ? f.ENTRIES : [], more: false },
  ],
  [
    /^GET \/incidents\/([A-Z0-9]+)\/notes$/u,
    ([id]) => known(id) && { notes: id === f.INCIDENT.id ? notes : [] },
  ],
  [/^GET \/oncalls$/u, () => ({ oncalls: f.ONCALLS, more: false })],
  [
    /^PUT \/incidents\/([A-Z0-9]+)$/u,
    ([id], _, body) => {
      const found = known(id);
      if (found) found.status = JSON.parse(body).incident.status;
      return found && { incident: found };
    },
  ],
  [
    /^POST \/incidents\/([A-Z0-9]+)\/notes$/u,
    ([id], _, body) => {
      if (!known(id)) return undefined;
      const note = {
        id: `N${notes.length + 3}`,
        content: JSON.parse(body).note.content,
        created_at: "2025-11-21T09:30:00Z",
        user: f.JAROD,
      };
      notes.unshift(note);
      return { note };
    },
  ],
];
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const [path, query = ""] = req.url.split("?");
      const auth = req.headers.authorization ?? "";
      log(
        req.method,
        req.url,
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 12)}...`}`,
        `accept=${req.headers.accept ?? "-"}`,
        `from=${req.headers.from ?? "-"}`,
        `body=${body === "" ? "-" : body}`,
      );
      res.setHeader("content-type", "application/json");
      if (!auth.startsWith("Token token="))
        return res
          .writeHead(401)
          .end(JSON.stringify({ error: { message: "Unauthorized", code: 2006 } }));
      for (const [pattern, answer] of routes) {
        const hit = pattern.exec(`${req.method} ${path}`);
        const made = hit && answer(hit.slice(1), new URLSearchParams(query), body);
        if (hit && made)
          return res.writeHead(req.method === "GET" ? 200 : 201).end(JSON.stringify(made));
      }
      res.writeHead(404).end(JSON.stringify({ error: { message: "Not Found", code: 2100 } }));
    });
  })
  .listen(Number(process.env.QUALIFY_PAGERDUTY_PORT), "127.0.0.1", () =>
    console.error("fake pagerduty up"),
  );
