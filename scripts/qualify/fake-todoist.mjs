// Fake Todoist REST API v2 built from the plugin's fixtures: answers the calls the package makes (tasks by filter,
// project or label, one task, projects, labels, comments, create, edit, close, reopen, comment) under /rest/v2 and
// appends every request (method, path, masked Authorization, JSON body) to QUALIFY_TODOIST_LOG. A request without
// `Authorization: Bearer ...` gets 401 with a plain-text body, as Todoist answers. Only active tasks are served, as
// Todoist's REST API does: a closed task's id answers 404 until it is reopened. Due dates are set relative to today
// so overdue and due-today show whenever it runs; a due_string becomes a date by a few words.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/todoist/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_TODOIST_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const active = new Map(
  [
    [f.TASK, -2],
    [f.TODAY, 0],
    [f.LATER, 4],
    [f.NODUE, null],
  ].map(([entry, offset]) => [
    entry.id,
    {
      ...entry,
      due:
        offset === null
          ? null
          : {
              ...entry.due,
              date: day(offset),
              datetime: entry.due?.datetime && `${day(offset)}T17:00:00`,
            },
    },
  ]),
);
const closed = new Map();
const comments = [...f.COMMENTS];
const projects = [f.INBOX, f.WORK];
const labels = [f.URGENT, f.CALLS];
let made = 0;

/** A due object for Todoist's own words: a few are understood, anything else lands in five days. */
function dueOf(words) {
  if (/^no date$/iu.test(words)) return null;
  const offset = /today/iu.test(words) ? 0 : /tomorrow/iu.test(words) ? 1 : 5;
  const time = /(\d{1,2})(?::(\d\d))?\s*(am|pm)/iu.exec(words);
  const hour = time ? (Number(time[1]) % 12) + (/pm/iu.test(time[3]) ? 12 : 0) : undefined;
  return {
    date: day(offset),
    string: words,
    is_recurring: /every/iu.test(words),
    ...(hour === undefined
      ? {}
      : { datetime: `${day(offset)}T${String(hour).padStart(2, "0")}:${time[2] ?? "00"}:00` }),
  };
}
const byFilter = (query) => {
  const filter = query.get("filter");
  const all = [...active.values()];
  if (filter === "today | overdue") return all.filter((one) => one.due && one.due.date <= day(0));
  const ahead = /^next (\d+) days$/u.exec(filter ?? "");
  if (ahead)
    return all.filter(
      (one) => one.due && one.due.date > day(0) && one.due.date <= day(Number(ahead[1])),
    );
  if (query.get("project_id"))
    return all.filter((one) => one.project_id === query.get("project_id"));
  if (query.get("label")) return all.filter((one) => one.labels.includes(query.get("label")));
  return all;
};
const json = (value, status = 200) => ({ status, body: JSON.stringify(value) });
const none = { status: 204, body: "" };

const routes = [
  [/^GET \/tasks$/u, (_, query) => json(byFilter(query))],
  [/^GET \/tasks\/(\w+)$/u, ([id]) => active.has(id) && json(active.get(id))],
  [/^GET \/projects$/u, () => json(projects)],
  [
    /^GET \/projects\/(\w+)$/u,
    ([id]) => projects.some((one) => one.id === id) && json(projects.find((one) => one.id === id)),
  ],
  [/^GET \/labels$/u, () => json(labels)],
  [
    /^GET \/comments$/u,
    (_, query) => json(comments.filter((one) => one.task_id === query.get("task_id"))),
  ],
  [
    /^POST \/tasks\/(\w+)\/close$/u,
    ([id]) => {
      const found = active.get(id);
      if (!found) return undefined;
      active.delete(id);
      closed.set(id, { ...found, is_completed: true });
      return none;
    },
  ],
  [
    /^POST \/tasks\/(\w+)\/reopen$/u,
    ([id]) => {
      const found = closed.get(id);
      if (!found) return undefined;
      closed.delete(id);
      active.set(id, { ...found, is_completed: false });
      return none;
    },
  ],
  [
    /^POST \/tasks\/(\w+)$/u,
    ([id], _, body) => {
      const found = active.get(id);
      if (!found) return undefined;
      const { due_string: words, ...rest } = JSON.parse(body);
      Object.assign(found, rest, words === undefined ? {} : { due: dueOf(words) });
      return json(found);
    },
  ],
  [
    /^POST \/comments$/u,
    (_, __, body) => {
      const { task_id, content } = JSON.parse(body);
      if (!active.has(task_id)) return undefined;
      const added = { id: `70${++made}`, task_id, content, posted_at: new Date().toISOString() };
      comments.push(added);
      return json(added);
    },
  ],
  [
    /^POST \/tasks$/u,
    (_, __, body) => {
      const { due_string: words, project_id, ...rest } = JSON.parse(body);
      const id = `60019${++made}`;
      const entry = {
        ...f.NODUE,
        description: "",
        labels: [],
        priority: 1,
        ...rest,
        id,
        project_id: project_id ?? f.INBOX.id,
        due: words === undefined ? null : dueOf(words),
        is_completed: false,
        comment_count: 0,
        created_at: new Date().toISOString(),
      };
      active.set(id, entry);
      return json(entry);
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
        `authorization=${auth === "" ? "-" : `${auth.slice(0, 7)}...`}`,
        `body=${body === "" ? "-" : body}`,
      );
      if (!auth.startsWith("Bearer ")) return res.writeHead(401).end("Unauthorized");
      const local = path.replace(/^\/rest\/v2/u, "");
      for (const [pattern, answer] of routes) {
        const hit = pattern.exec(`${req.method} ${local}`);
        const answered = hit && answer(hit.slice(1), new URLSearchParams(query), body);
        if (hit && answered) {
          res.setHeader("content-type", "application/json");
          return res.writeHead(answered.status).end(answered.body);
        }
      }
      res.writeHead(404).end("Task not found");
    });
  })
  .listen(Number(process.env.QUALIFY_TODOIST_PORT), "127.0.0.1", () =>
    console.error("fake todoist up"),
  );
