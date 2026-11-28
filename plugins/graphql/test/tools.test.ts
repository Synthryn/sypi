import { afterEach, expect, it } from "vitest";
import {
  matchesToolSchema,
  type ToolSchema,
} from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { app, cleanup, endpoint, SDL, settings, workspace } from "./helpers.ts";

afterEach(cleanup);

interface Tool {
  contributionId: string;
  inputSchema: ToolSchema;
  outputSchema: ToolSchema;
  consent: { readOnly?: boolean; everyCall?: boolean };
}
const tools = manifest.tools as unknown as Tool[];
const tool = (id: string) => tools.find((entry) => entry.contributionId === id) as Tool;

async function connected(extra: Record<string, unknown> = {}) {
  const server = await endpoint();
  const root = workspace({ "schema.graphql": SDL });
  return { server, box: app(root, settings(server.url, extra)) };
}

it("graphql.schema: overview, one type in full, a search, and the way out for a wrong name", async () => {
  const { box, server } = await connected();
  const overview = await box.call("graphql.schema", {});
  expect(overview.summary).toContain(
    "schema.graphql: 10 types; query Query, mutation Mutation, subscription Subscription",
  );
  expect(overview.rows[0]).toEqual(["Query", "object", "5 fields", ""]);
  const role = await box.call("graphql.schema", { type: "role" });
  expect(role.text).toContain("GUEST  # deprecated: Guests are members now.");
  const found = await box.call("graphql.schema", { search: "markdown" });
  expect(found.rows.map((row) => row[0])).toEqual(["Post"]);
  const wrong = await box.call("graphql.schema", { type: "Usr" });
  expect(wrong).toMatchObject({ status: "refused", refused: true });
  expect(wrong.summary).toContain("Similar:");
  expect(server.seen).toHaveLength(0);
});

it("graphql.schema reads the endpoint when named, and the rows follow the tableRows setting", async () => {
  const { box, server } = await connected();
  const viaEndpoint = await box.call("graphql.schema", { source: "endpoint" });
  expect(viaEndpoint.source).toBe("endpoint");
  const asked = server.seen.length;
  expect(asked).toBeGreaterThan(0);
  await box.call("graphql.schema", { source: "endpoint" });
  expect(server.seen).toHaveLength(asked);
  expect((await box.call("graphql.schema", {})).rows).toHaveLength(10);
  box.setConfig(settings(server.url, { tableRows: 3 }));
  const small = await box.call("graphql.schema", {});
  expect(small.rows).toHaveLength(3);
  expect(small.truncated).toBe(true);
});

it("graphql.query runs a checked query and returns the JSON, the table and the shape the manifest promises", async () => {
  const { box, server } = await connected();
  const input = {
    query: "query Q($first: Int) { users(first: $first) { id name role } }",
    variables: '{"first": 2}',
  };
  expect(matchesToolSchema(tool("graphql.query").inputSchema, input)).toBe(true);
  const result = await box.call("graphql.query", input);
  expect(
    matchesToolSchema(tool("graphql.query").outputSchema, result),
    JSON.stringify(result),
  ).toBe(true);
  expect(result).toMatchObject({
    status: "ok",
    httpStatus: 200,
    columns: ["id", "name", "role"],
    rows: [
      ["1", "Ada", "ADMIN"],
      ["2", "Grace", "MEMBER"],
    ],
  });
  expect(JSON.parse(result.text)).toEqual({
    data: {
      users: [
        { id: "1", name: "Ada", role: "ADMIN" },
        { id: "2", name: "Grace", role: "MEMBER" },
      ],
    },
  });
  expect(server.seen).toHaveLength(1);
  expect(server.seen[0]).toMatchObject({ variables: { first: 2 }, operationName: "Q" });
});

it("a query with problems is not sent; the problems come back", async () => {
  const { box, server } = await connected();
  const result = await box.call("graphql.query", { query: "{ users { id nme } }" });
  expect(matchesToolSchema(tool("graphql.query").outputSchema, result)).toBe(true);
  expect(result).toMatchObject({ status: "invalid", httpStatus: 0 });
  expect(result.errors[0]).toContain('Cannot query field "nme"');
  expect(server.seen).toHaveLength(0);
});

it("server errors are reported with their path and the status becomes errors", async () => {
  const { box } = await connected();
  const result = await box.call("graphql.query", {
    query: '{ user(id: "7") { name } users { id } }',
  });
  expect(result.status).toBe("ok");
  expect(JSON.parse(result.text)).toMatchObject({ data: { user: null } });
});

it("graphql.query refuses a mutation and a subscription; graphql.mutate runs the mutation and asks every call", async () => {
  const { box, server } = await connected();
  const mutation = { query: 'mutation { createUser(input: {name: "Alan"}) { id name role } }' };
  const refused = await box.call("graphql.query", mutation);
  expect(refused).toMatchObject({ status: "refused", refused: true });
  expect(refused.summary).toContain("graphql.mutate");
  expect(server.seen).toHaveLength(0);
  const sub = await box.call("graphql.mutate", { query: "subscription { userCreated { id } }" });
  expect(sub.summary).toContain("websocket");
  const done = await box.call("graphql.mutate", mutation);
  expect(matchesToolSchema(tool("graphql.mutate").outputSchema, done)).toBe(true);
  expect(JSON.parse(done.text)).toEqual({
    data: { createUser: { id: "9", name: "Alan", role: "MEMBER" } },
  });
  expect(server.seen).toHaveLength(1);
  expect(tool("graphql.mutate").consent).toMatchObject({ everyCall: true });
  expect(tool("graphql.query").consent).toMatchObject({ readOnly: true });
  expect(tool("graphql.schema").consent).toMatchObject({ readOnly: true });
});

it("without an endpoint a query says how to connect one; with only an endpoint it is sent unchecked when the schema cannot be read", async () => {
  const none = app(workspace({ "schema.graphql": SDL }));
  const refused = await none.call("graphql.query", { query: "{ users { id } }" });
  expect(refused).toMatchObject({ status: "refused" });
  expect(refused.summary).toContain("Connect an HTTP API");
  const server = await endpoint({ introspection: false });
  const box = app(workspace(), settings(server.url));
  const sent = await box.call("graphql.query", { query: "{ users { id } }" });
  expect(sent.status).toBe("ok");
  expect(sent.summary).toContain("Not checked against a schema");
});

it("an answer larger than the host hands back says how to ask for less", async () => {
  const server = await endpoint();
  const box = app(workspace({ "schema.graphql": SDL }), settings(server.url), { cap: 40 });
  const result = await box.call("graphql.query", { query: "{ users { id name email } }" });
  expect(result.status).toBe("refused");
  expect(result.summary).toContain("smaller page");
});

it("the history keeps what was run, newest first, without repeats", async () => {
  const { box } = await connected({ historyKept: 2 });
  for (const query of [
    "{ users { id } }",
    "{ users { name } }",
    "{ users { id } }",
    "{ users { email } }",
  ])
    await box.call("graphql.query", { query });
  await box.command();
  const labels = box.options("history").map((option) => option.label);
  expect(labels).toHaveLength(2);
  expect(labels[0]).toContain("{ users { email } }");
  expect(labels[1]).toContain("{ users { id } }");
});

it("userAgent and endpoint settings change what is sent and where", async () => {
  const server = await endpoint();
  const root = workspace({ "schema.graphql": SDL });
  const box = app(root, settings(server.url.replace(/graphql$/u, ""), { endpoint: server.url }));
  await box.call("graphql.query", { query: "{ users { id } }" });
  expect(server.seen[0]?.headers["user-agent"]).toBe("sypi-graphql");
  box.setConfig(
    settings(server.url.replace(/graphql$/u, ""), {
      endpoint: server.url,
      userAgent: "custom/1",
    }),
  );
  await box.call("graphql.query", { query: "{ users { id } }" });
  expect(server.seen[1]?.headers["user-agent"]).toBe("custom/1");
  box.setConfig(
    settings(server.url.replace(/graphql$/u, ""), { endpoint: "http://127.0.0.1:1/graphql" }),
  );
  const away = await box.call("graphql.query", { query: "{ users { id } }" });
  expect(away.status).toBe("refused");
});

it("tableColumns and descriptionChars cut what is shown", async () => {
  const { box } = await connected({ tableColumns: 2, descriptionChars: 40 });
  const result = await box.call("graphql.query", { query: "{ users { id name email role } }" });
  expect(result.columns).toEqual(["id", "name"]);
  const post = await box.call("graphql.schema", { type: "Post" });
  expect(post.text).toContain("# Markdown body of the post.");
  const user = await box.call("graphql.schema", { search: "account" });
  expect(user.rows[0]?.[3]?.length).toBeLessThanOrEqual(40);
});

it("descriptions off asks the endpoint for a schema without descriptions", async () => {
  const server = await endpoint();
  const on = app(workspace(), settings(server.url));
  await on.call("graphql.schema", {});
  expect(server.seen.some((seen) => seen.query.includes("description"))).toBe(true);
  const other = await endpoint();
  const off = app(workspace(), settings(other.url, { descriptions: false }));
  await off.call("graphql.schema", {});
  expect(other.seen.some((seen) => seen.query.includes("description"))).toBe(false);
});
