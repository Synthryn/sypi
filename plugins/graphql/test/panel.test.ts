import { afterEach, expect, it } from "vitest";
import { app, cleanup, endpoint, SDL, settings, workspace } from "./helpers.ts";

afterEach(cleanup);

async function open(extra: Record<string, unknown> = {}, drawn = true) {
  const server = await endpoint();
  const root = workspace({
    "schema.graphql": SDL,
    "other/schema.graphqls": "type Query { ping: String }",
  });
  const box = app(root, settings(server.url, extra), { drawn });
  await box.command();
  return { server, box };
}
const ids = (options: { id: string }[]) => options.map((option) => option.id);

it("opens on the first schema file with its types and the other sources on offer", async () => {
  const { box, server } = await open();
  expect(ids(box.options("source"))).toEqual(["s0", "s1", "s2"]);
  expect(box.options("source").map((option) => option.label)).toEqual([
    "schema.graphql",
    "other/schema.graphqls",
    `introspect ${server.url}`,
  ]);
  expect(box.selected("source")).toBe("s0");
  expect(ids(box.options("types"))).toEqual(
    expect.arrayContaining(["Query", "Mutation", "Subscription", "User", "Role"]),
  );
  await box.pick("source", "s1");
  expect(ids(box.options("types"))).toEqual(["Query"]);
  expect(server.seen).toHaveLength(0);
});

it("picking a type lists its fields; a field shows arguments and deprecations and leads to its type", async () => {
  const { box } = await open();
  await box.pick("types", "User");
  expect(ids(box.options("field"))).toEqual([
    "id",
    "name",
    "email",
    "role",
    "createdAt",
    "posts",
    "nickname",
  ]);
  expect(box.options("field").find((option) => option.id === "nickname")?.label).toBe(
    "(deprecated) nickname: String",
  );
  await box.pick("field", "posts");
  expect(box.texts().join("\n")).toContain("posts(first: Int = 10): [Post!]!");
  expect(box.texts().join("\n")).toContain("first: Int = 10");
  expect(box.buttons()).toContain("goto");
  expect(box.buttons()).not.toContain("insert");
  await box.press("goto");
  expect(box.selected("types")).toBe("Post");
  await box.pick("types", "User");
  await box.pick("field", "nickname");
  expect(box.texts().join("\n")).toContain("Deprecated: Use name.");
});

it("an enum shows its values and notes, a union its members as links, an interface its implementations", async () => {
  const { box } = await open();
  await box.pick("types", "Role");
  expect(box.tableRows("values")).toEqual([
    ["ADMIN", ""],
    ["MEMBER", ""],
    ["GUEST", "deprecated: Guests are members now."],
  ]);
  await box.pick("types", "SearchResult");
  expect(ids(box.options("refs"))).toEqual(["User", "Post"]);
  await box.pick("refs", "Post");
  expect(box.selected("types")).toBe("Post");
  await box.pick("types", "Node");
  expect(ids(box.options("refs"))).toEqual(["User", "Post"]);
});

it("the search box narrows the types by names, fields and descriptions; /gql takes a type, a file or words", async () => {
  const { box } = await open();
  await box.type("filter", "markdown");
  expect(ids(box.options("types"))).toEqual(["Post"]);
  await box.type("filter", "zebra");
  expect(box.texts()).toContain("No type matches.");
  await box.command("user");
  expect(box.selected("types")).toBe("User");
  await box.command("email");
  expect(ids(box.options("types"))).toEqual(expect.arrayContaining(["User", "CreateUserInput"]));
  await box.command("other/schema.graphqls");
  expect(ids(box.options("types"))).toEqual(["Query"]);
  await box.command("nowhere.graphql");
  expect(box.texts().join("\n")).toContain("No file or folder nowhere.graphql");
});

it("typesShown and fieldsShown set how many rows a list shows, with earlier and more rows around it", async () => {
  const { box, server } = await open({ typesShown: 4, fieldsShown: 4 });
  expect(ids(box.options("types"))).toEqual(["Query", "Mutation", "Subscription", "Post", "next"]);
  await box.pick("types", "next");
  expect(ids(box.options("types"))).toEqual([
    "prev",
    "User",
    "Node",
    "SearchResult",
    "Role",
    "next",
  ]);
  await box.pick("types", "User");
  expect(ids(box.options("field"))).toEqual(["id", "name", "email", "role", "fnext"]);
  await box.pick("field", "fnext");
  expect(ids(box.options("field"))).toEqual(["fprev", "createdAt", "posts", "nickname"]);
  box.setConfig(settings(server.url, { typesShown: 12, fieldsShown: 12 }));
  await box.press("refresh");
  expect(ids(box.options("types"))).not.toContain("next");
  expect(ids(box.options("field"))).not.toContain("fnext");
});

it("a query root field writes a runnable query and its variables into the editor", async () => {
  const { box, server } = await open();
  await box.pick("types", "Query");
  await box.pick("field", "user");
  await box.press("insert");
  expect(box.input("query")).toContain("query User($id: ID!)");
  expect(box.input("variables")).toBe('{"id":""}');
  await box.type("variables", '{"id": "2"}');
  await box.press("run");
  expect(server.seen).toHaveLength(1);
  expect(box.code().at(-1)).toContain('"name": "Grace"');
});

it("the query and variables are text areas that keep their new lines and run", async () => {
  const { box, server } = await open();
  expect(box.rows("query")).toBe(10);
  expect(box.rows("variables")).toBe(4);
  await box.type("query", "{\n  users {\n    id\n  }\n}");
  expect(box.input("query")).toBe("{\n  users {\n    id\n  }\n}");
  await box.press("run");
  expect(server.seen).toHaveLength(1);
});

it("Run shows the JSON as code and a list as a table; resultChars and tableRows change what is drawn", async () => {
  const { box, server } = await open({ tableRows: 2 });
  await box.type("query", "{ users { id name email } }");
  await box.press("run");
  expect(box.tableRows("table")).toEqual([
    ["1", "Ada", "ada@example.org"],
    ["2", "Grace", "null"],
  ]);
  expect(box.texts().join("\n")).toContain("users: 3 rows, first 2");
  expect(box.code().at(-1)).toContain('"name": "Linus"');
  box.setConfig(settings(server.url, { resultChars: 200, tableRows: 3 }));
  await box.press("run");
  expect(box.tableRows("table")).toHaveLength(3);
  expect(box.code().at(-1)?.length).toBeLessThanOrEqual(200);
});

it("without the optional node kinds the result is plain text", async () => {
  const { box } = await open({}, false);
  await box.type("query", "{ users { id name } }");
  await box.press("run");
  expect(box.nodes().filter((node) => ["table", "code", "badges"].includes(node.kind))).toEqual([]);
  expect(box.texts().some((text) => text.includes("Ada"))).toBe(true);
});

it("Check reports problems against the schema and Run does not send a query with problems", async () => {
  const { box, server } = await open();
  await box.type("query", "{ users { id nme } }");
  await box.press("check");
  expect(box.texts().join("\n")).toContain('Cannot query field "nme" on type "User"');
  await box.press("run");
  expect(server.seen).toHaveLength(0);
  await box.type("query", "{ users { id } }");
  await box.press("check");
  expect(box.texts()).toContain("Valid against the schema.");
  expect(server.seen).toHaveLength(0);
});

it("a mutation asks before it is sent; Do not send sends nothing; Send runs it", async () => {
  const { box, server } = await open();
  await box.type("query", 'mutation Make { createUser(input: {name: "Alan"}) { id name } }');
  await box.press("run");
  expect(box.texts().join("\n")).toContain("changes data on the server");
  expect(box.buttons()).toEqual(expect.arrayContaining(["send", "cancel"]));
  expect(box.buttons()).not.toContain("run");
  expect(server.seen).toHaveLength(0);
  await box.press("cancel");
  expect(box.buttons()).toContain("run");
  await box.press("run");
  await box.type("variables", "{}");
  expect(box.buttons()).not.toContain("send");
  await box.press("run");
  await box.press("send");
  expect(server.seen).toHaveLength(1);
  expect(box.code().at(-1)).toContain('"name": "Alan"');
});

it("confirmQueries makes the panel ask before a query too", async () => {
  const { box, server } = await open();
  await box.type("query", "{ users { id } }");
  await box.press("run");
  expect(server.seen).toHaveLength(1);
  box.setConfig(settings(server.url, { confirmQueries: true }));
  await box.press("run");
  expect(server.seen).toHaveLength(1);
  expect(box.texts().join("\n")).toContain("goes to the server");
  await box.press("send");
  expect(server.seen).toHaveLength(2);
});

it("editing the query withdraws a pending confirmation", async () => {
  const { box, server } = await open();
  await box.type("query", 'mutation { createUser(input: {name: "A"}) { id } }');
  await box.press("run");
  await box.type("query", 'mutation { createUser(input: {name: "B"}) { id } }');
  expect(box.buttons()).not.toContain("send");
  await box.press("send");
  expect(server.seen).toHaveLength(0);
});

it("a document with several operations offers the choice of which to run", async () => {
  const { box, server } = await open();
  await box.type("query", "query A { users { id } } query B { users { name } }");
  expect(ids(box.options("operation"))).toEqual(["o0", "o1"]);
  await box.press("run");
  expect(box.texts().join("\n")).toContain("several operations");
  await box.pick("operation", "o1");
  await box.press("run");
  expect(server.seen[0]).toMatchObject({ operationName: "B" });
});

it("history lists the latest runs, loads one into the editor, and clears", async () => {
  const { box } = await open({ historyShown: 2 });
  for (const query of ["{ users { id } }", "{ users { name } }", "{ users { email } }"]) {
    await box.type("query", query);
    await box.press("run");
  }
  const options = box.options("history");
  expect(options).toHaveLength(2);
  expect(options[0]?.label).toContain("{ users { email } }");
  await box.pick("history", options[1]?.id ?? "");
  expect(box.input("query")).toBe("{ users { name } }");
  await box.press("clear-history");
  expect(box.options("history")).toEqual([]);
});

it("an endpoint that cannot be introspected is reported once, not asked again at every redraw", async () => {
  const server = await endpoint({ introspection: false });
  const box = app(workspace(), settings(server.url));
  await box.command();
  expect(box.texts().join("\n")).toContain("introspection is disabled");
  expect(box.buttons()).toContain("reload");
  const asked = server.seen.length;
  await box.type("query", "{ users { id } }");
  await box.type("filter", "x");
  expect(server.seen).toHaveLength(asked);
  await box.press("reload");
  expect(server.seen.length).toBeGreaterThan(asked);
});

it("with no schema and no endpoint the panel says how to get one", async () => {
  const box = app(workspace());
  await box.command();
  expect(box.texts().join("\n")).toContain("Connect an HTTP API");
});
