// Fake Airtable Web API v0 built from the plugin's fixtures: answers the calls the package makes (the bases, a base's
// tables with their fields, a table's records with `fields[]`, `pageSize`, `filterByFormula` and `offset` tokens, one
// record, create, update, delete) under /v0 and appends every request (method, URL, masked Authorization, JSON body)
// to QUALIFY_AIRTABLE_LOG. A request without `Authorization: Bearer ...` gets 401. The Contacts table holds twelve
// more rows than the fixtures so a page of eight has a next page; its offset tokens contain a slash (`itr…/rec…`)
// as Airtable's do. A search formula `FIND("words",LOWER({Field}&""))` matches the words in any field's text.
// Run with --experimental-strip-types.
import http from "node:http";
import { appendFileSync } from "node:fs";
import * as f from "../../plugins/airtable/test/fixtures.ts";

const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_AIRTABLE_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const NAMES = ["Dee Park", "Eli Sato", "Fay Novak", "Gus Mehta", "Hal Brandt", "Ivy Moreau"];
const more = Array.from({ length: 12 }, (_, at) => ({
  id: `recFill${String(at).padStart(10, "0")}`,
  createdTime: "2025-11-21T08:00:00.000Z",
  fields: {
    Name: `${NAMES[at % NAMES.length]} ${at + 1}`,
    Email: `fill${at + 1}@acme.test`,
    Company: ["Northwind", "Contoso", "Fabrikam"][at % 3],
    Status: at % 2 ? "Lead" : "Customer",
    Score: 10 + at * 5,
  },
}));
const rows = new Map([...f.RECORDS, ...more].map((entry) => [entry.id, structuredClone(entry)]));
const tableOf = (id) => f.TABLES.find((one) => one.id === id);
let created = 0;

/** Records of the table, narrowed by the search formula, a page by pageSize and the offset token. */
function page(query) {
  const needle = /FIND\("((?:[^"\\]|\\.)*)"/u.exec(query.get("filterByFormula") ?? "")?.[1];
  const wanted = query.getAll("fields[]");
  const all = [...rows.values()].filter(
    (entry) =>
      needle === undefined ||
      Object.values(entry.fields).some((value) => String(value).toLowerCase().includes(needle)),
  );
  const size = Number(query.get("pageSize") ?? 100);
  const from = Number(/^itr(\d+)\//u.exec(query.get("offset") ?? "")?.[1] ?? 0);
  const next =
    from + size < all.length ? `itr${from + size}/${all[from + size - 1].id}` : undefined;
  const shown = all.slice(from, from + size).map((entry) => ({
    ...entry,
    fields:
      wanted.length === 0
        ? entry.fields
        : Object.fromEntries(
            Object.entries(entry.fields).filter(([name]) => wanted.includes(name)),
          ),
  }));
  return { records: shown, ...(next ? { offset: next } : {}) };
}

const routes = [
  [/^GET \/meta\/bases$/u, () => ({ bases: [f.ACME, f.SIDE] })],
  [/^GET \/meta\/bases\/(app\w+)\/tables$/u, ([id]) => id === f.ACME.id && { tables: f.TABLES }],
  [/^GET \/(app\w+)\/(tbl\w+)$/u, ([, table], query) => tableOf(table) && page(query)],
  [/^GET \/(app\w+)\/(tbl\w+)\/(rec\w+)$/u, ([, , id]) => rows.get(id)],
  [
    /^POST \/(app\w+)\/(tbl\w+)$/u,
    (_, __, body) => {
      const id = `recNew${String(++created).padStart(10, "0")}`;
      const entry = { id, createdTime: new Date().toISOString(), fields: JSON.parse(body).fields };
      rows.set(id, entry);
      return entry;
    },
  ],
  [
    /^PATCH \/(app\w+)\/(tbl\w+)\/(rec\w+)$/u,
    ([, , id], _, body) => {
      const found = rows.get(id);
      if (found) Object.assign(found.fields, JSON.parse(body).fields);
      return found;
    },
  ],
  [
    /^DELETE \/(app\w+)\/(tbl\w+)\/(rec\w+)$/u,
    ([, , id]) => rows.delete(id) && { deleted: true, id },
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
        return res.writeHead(401).end(
          JSON.stringify({
            error: { type: "AUTHENTICATION_REQUIRED", message: "Authentication required" },
          }),
        );
      const local = path.replace(/^\/v0/u, "");
      for (const [pattern, answer] of routes) {
        const hit = pattern.exec(`${req.method} ${local}`);
        const made = hit && answer(hit.slice(1), new URLSearchParams(query), body);
        if (hit && made) return res.writeHead(200).end(JSON.stringify(made));
      }
      res.writeHead(404).end(
        JSON.stringify({
          error: { type: "NOT_FOUND", message: "Could not find what you asked for" },
        }),
      );
    });
  })
  .listen(Number(process.env.QUALIFY_AIRTABLE_PORT), "127.0.0.1", () =>
    console.error("fake airtable up"),
  );
