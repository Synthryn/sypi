// Fake Asana REST API 1.0 built from the plugin's fixtures: answers the calls the package makes (my tasks, projects,
// a project's tasks, one task with subtasks and stories, complete/reopen, a comment, a new task) under /api/1.0 and
// appends every request (method, path, masked Authorization, JSON body) to QUALIFY_ASANA_LOG. A request without
// `Authorization: Bearer ...` gets 401. Lists page by offset tokens (`o<N>`, two rows at a time when `limit` is
// smaller than the list). Due dates are set relative to today so overdue and due-today show whenever it runs.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/asana/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_ASANA_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const tasks = new Map(
  [
    [f.TASK, -2],
    [f.TODAY, 0],
    [f.LATER, 4],
    [f.NODUE, null],
    [f.DONE, -1],
  ].map(([entry, offset]) => [
    entry.gid,
    { ...entry, due_on: offset === null ? null : day(offset) },
  ]),
);
const projects = [f.PAYMENTS, f.LAUNCH];
const inProject = { [f.PAYMENTS.gid]: [f.TASK.gid], [f.LAUNCH.gid]: [f.TODAY.gid, f.LATER.gid] };
const stories = [...f.STORIES];
const known = (gid) => tasks.get(gid);
const open = () => [...tasks.values()].filter((entry) => !entry.completed);

/** A page of `rows` by the request's limit and offset token. */
function page(rows, query) {
  const limit = Number(query.get("limit") ?? 50);
  const from = Number((query.get("offset") ?? "o0").slice(1));
  const next = from + limit < rows.length ? { offset: `o${from + limit}` } : null;
  return { data: rows.slice(from, from + limit), next_page: next };
}

const routes = [
  [/^GET \/users\/me$/u, () => ({ data: f.ME })],
  [/^GET \/tasks$/u, (_, query) => page(open(), query)],
  [/^GET \/projects$/u, (_, query) => page(projects, query)],
  [
    /^GET \/projects\/(\d+)$/u,
    ([gid]) => {
      const found = projects.find((entry) => entry.gid === gid);
      return found && { data: found };
    },
  ],
  [
    /^GET \/projects\/(\d+)\/tasks$/u,
    ([gid], query) =>
      inProject[gid] &&
      page(
        inProject[gid].map(known).filter((entry) => !entry.completed),
        query,
      ),
  ],
  [/^GET \/tasks\/(\d+)$/u, ([gid]) => known(gid) && { data: known(gid) }],
  [
    /^GET \/tasks\/(\d+)\/subtasks$/u,
    ([gid], query) => known(gid) && page(gid === f.TASK.gid ? f.SUBTASKS : [], query),
  ],
  [
    /^GET \/tasks\/(\d+)\/stories$/u,
    ([gid], query) => known(gid) && page(gid === f.TASK.gid ? stories : [], query),
  ],
  [
    /^PUT \/tasks\/(\d+)$/u,
    ([gid], _, body) => {
      const found = known(gid);
      if (found) found.completed = JSON.parse(body).data.completed;
      return found && { data: found };
    },
  ],
  [
    /^POST \/tasks\/(\d+)\/stories$/u,
    ([gid], _, body) => {
      if (!known(gid)) return undefined;
      const story = {
        gid: `14000000000001${stories.length}`,
        resource_subtype: "comment_added",
        text: JSON.parse(body).data.text,
        created_at: new Date().toISOString(),
        created_by: f.JAROD,
      };
      stories.push(story);
      return { data: story };
    },
  ],
  [
    /^POST \/tasks$/u,
    (_, __, body) => {
      const made = JSON.parse(body).data;
      const gid = `12000000000002${tasks.size}`;
      const entry = {
        gid,
        name: made.name,
        completed: false,
        due_on: made.due_on ?? null,
        assignee: f.JAROD,
        projects: (made.projects ?? []).map((id) => projects.find((one) => one.gid === id)),
        num_subtasks: 0,
        notes: made.notes ?? "",
      };
      tasks.set(gid, entry);
      for (const id of made.projects ?? []) inProject[id]?.push(gid);
      return { data: entry };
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
      res.setHeader("content-type", "application/json");
      if (!auth.startsWith("Bearer "))
        return res.writeHead(401).end(JSON.stringify({ errors: [{ message: "Not Authorized" }] }));
      const local = path.replace(/^\/api\/1\.0/u, "");
      for (const [pattern, answer] of routes) {
        const hit = pattern.exec(`${req.method} ${local}`);
        const made = hit && answer(hit.slice(1), new URLSearchParams(query), body);
        if (hit && made)
          return res.writeHead(req.method === "GET" ? 200 : 201).end(JSON.stringify(made));
      }
      res.writeHead(404).end(JSON.stringify({ errors: [{ message: "Unknown object" }] }));
    });
  })
  .listen(Number(process.env.QUALIFY_ASANA_PORT), "127.0.0.1", () =>
    console.error("fake asana up"),
  );
