// Fake GraphQL API for the graphql scenario: executes the plugin's fixture schema for real (graphql-js
// from the plugin's dev dependencies) and appends each request (method, path, whether a Bearer
// credential arrived, the query on one line, the variables) to QUALIFY_GQL_LOG. Run with plain node.
import http from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const plugin = join(dirname(fileURLToPath(import.meta.url)), "../../plugins/graphql");
const { buildSchema, graphql } = await import(join(plugin, "node_modules/graphql/index.mjs"));
const schema = buildSchema(readFileSync(join(plugin, "test/fixtures/schema.graphql"), "utf8"));
const users = [
  { id: "1", name: "Ada", email: "ada@example.org", role: "ADMIN", posts: [] },
  { id: "2", name: "Grace", email: null, role: "MEMBER", posts: [] },
  { id: "3", name: "Linus", email: "linus@example.org", role: "MEMBER", posts: [] },
];
const root = {
  user: ({ id }) => users.find((user) => user.id === id) ?? null,
  users: ({ first, role }) =>
    users.filter((user) => role === undefined || user.role === role).slice(0, first),
  createUser: ({ input }) => {
    const made = { id: String(users.length + 1), email: null, role: "MEMBER", posts: [], ...input };
    users.push(made);
    return made;
  },
};
const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_GQL_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (part) => (raw += part));
    req.on("end", () => void answer(raw, req, res));
  })
  .listen(Number(process.env.QUALIFY_GQL_PORT), "127.0.0.1", () =>
    console.error("fake graphql up"),
  );

/** One request: log it, run it against the fixture schema, answer with the result. */
async function answer(raw, req, res) {
  const body = JSON.parse(raw || "{}");
  const auth = req.headers.authorization;
  const introspecting = /__schema|__type/u.test(body.query ?? "");
  log(
    req.method,
    req.url,
    `auth=${auth === undefined ? "-" : auth.slice(0, 11)}...`,
    introspecting ? "introspection" : body.query.replaceAll(/\s+/gu, " "),
    JSON.stringify(body.variables ?? {}),
  );
  const result = await graphql({
    schema,
    source: body.query,
    rootValue: root,
    variableValues: body.variables,
    operationName: body.operationName ?? null,
  });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(result));
}
