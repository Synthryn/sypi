// Fake ClickUp API v2 built from the plugin's fixtures: answers the calls the package makes (the account, workspaces,
// spaces, a space's folders and lists, a list, my tasks, a list's tasks, one task with comments, a status or due date
// change, a comment, a new task) under /api/v2 and appends every request (method, path, masked Authorization, JSON
// body) to QUALIFY_CLICKUP_LOG. A request whose `Authorization` is not exactly QUALIFY_CLICKUP_KEY (the token bare,
// no scheme word) gets 401. Task lists answer `last_page: true`. Due dates are set relative to today (UTC midnight, and
// the account's zone is UTC) so overdue and due-today show whenever it runs. Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/clickup/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_CLICKUP_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const midnight = (offset) =>
  offset === null ? null : String(Date.parse(`${day(offset)}T00:00:00Z`));
const tasks = new Map(
  [
    [f.TASK, -2],
    [f.TODAY, 0],
    [f.LATER, 4],
    [f.NODUE, null],
    [f.DONE, -1],
  ].map(([entry, offset]) => [entry.id, { ...entry, due_date: midnight(offset) }]),
);
const lists = [f.SPRINT, f.BACKLOG, f.LAUNCH];
const comments = [...f.COMMENTS];
const known = (id) => tasks.get(id);
const open = () => [...tasks.values()].filter((entry) => entry.status.type !== "closed");
const inList = (id) => open().filter((entry) => entry.list.id === id);

const routes = [
  [/^GET \/user$/u, () => ({ user: { ...f.ME.user, timezone: "UTC" } })],
  [/^GET \/team$/u, () => ({ teams: [f.TEAM, f.TEAM2] })],
  [/^GET \/team\/(\d+)\/space$/u, () => ({ spaces: [f.SPACE, f.SPACE2] })],
  [/^GET \/team\/(\d+)\/task$/u, () => ({ tasks: open(), last_page: true })],
  [/^GET \/space\/(\d+)\/list$/u, ([id]) => id === f.SPACE.id && { lists: [f.LAUNCH] }],
  [/^GET \/space\/(\d+)\/folder$/u, ([id]) => id === f.SPACE.id && { folders: [f.FOLDER] }],
  [
    /^GET \/list\/(\d+)$/u,
    ([id]) => {
      const found = lists.find((entry) => entry.id === id);
      return found && { ...found, statuses: f.STATUSES };
    },
  ],
  [/^GET \/list\/(\d+)\/task$/u, ([id]) => ({ tasks: inList(id), last_page: true })],
  [/^GET \/task\/([\w-]+)$/u, ([id]) => known(id)],
  [
    /^GET \/task\/([\w-]+)\/comment$/u,
    ([id]) => known(id) && { comments: id === f.TASK.id ? comments : [] },
  ],
  [
    /^PUT \/task\/([\w-]+)$/u,
    ([id], body) => {
      const found = known(id);
      const change = JSON.parse(body);
      if (found && change.status)
        found.status = f.STATUSES.find((entry) => entry.status === change.status) ?? found.status;
      if (found && "due_date" in change)
        found.due_date = change.due_date === null ? null : String(change.due_date);
      return found;
    },
  ],
  [
    /^POST \/task\/([\w-]+)\/comment$/u,
    ([id], body) => {
      if (!known(id)) return undefined;
      const made = {
        id: `4582${comments.length}`,
        comment_text: JSON.parse(body).comment_text,
        user: f.JAROD,
        date: String(Date.now()),
      };
      comments.unshift(made);
      return { id: Number(made.id), hist_id: "1", date: Number(made.date) };
    },
  ],
  [
    /^POST \/list\/(\d+)\/task$/u,
    ([id], body) => {
      const list = lists.find((entry) => entry.id === id);
      if (!list) return undefined;
      const made = JSON.parse(body);
      const entry = {
        ...f.NODUE,
        id: `86new${tasks.size}`,
        name: made.name,
        status: f.OPEN,
        due_date: made.due_date === undefined ? null : String(made.due_date),
        list: { id: list.id, name: list.name },
      };
      tasks.set(entry.id, entry);
      return entry;
    },
  ],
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
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 7)}...`}`,
        `body=${body === "" ? "-" : body}`,
      );
      res.setHeader("content-type", "application/json");
      if (auth !== process.env.QUALIFY_CLICKUP_KEY)
        return res.writeHead(401).end(JSON.stringify({ err: "Token invalid", ECODE: "OAUTH_025" }));
      const local = path.replace(/^\/api\/v2/u, "");
      for (const [pattern, answer] of routes) {
        const hit = pattern.exec(`${req.method} ${local}`);
        const made = hit && answer(hit.slice(1), body);
        if (hit && made) return res.writeHead(200).end(JSON.stringify(made));
      }
      res.writeHead(404).end(JSON.stringify({ err: "Not found", ECODE: "ITEM_015" }));
    });
  })
  .listen(Number(process.env.QUALIFY_CLICKUP_PORT), "127.0.0.1", () =>
    console.error("fake clickup up"),
  );
