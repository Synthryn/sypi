import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { buildSchema, introspectionFromSchema } from "graphql";
import { afterEach, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { Library } from "../src/library.ts";
import { app, cleanup, endpoint, SDL, settings, workspace } from "./helpers.ts";

afterEach(cleanup);
const never = () => Promise.reject(new Error("no network"));
const introspection = JSON.stringify({ data: introspectionFromSchema(buildSchema(SDL)) });

it("lists schema files of the workspace, skipping dependencies and JSON that is no introspection", () => {
  const root = workspace({
    "schema.graphql": SDL,
    "api/schema.json": introspection,
    "config/schema.json": '{"type":"object"}',
    "node_modules/pkg/schema.graphql": SDL,
    "src/types.graphqls": SDL,
    "src/readme.md": "x",
  });
  const library = new Library(root, join(root, ".data"));
  expect(
    library
      .list(configuration(null), [])
      .map((source) => source.name)
      .toSorted(),
  ).toEqual(["api/schema.json", "schema.graphql", "src/types.graphqls"]);
});

it("the configured file comes first, then files found, and the endpoint last", () => {
  const root = workspace({ "schema.graphql": SDL, "other/schema.graphql": SDL });
  const library = new Library(root, join(root, ".data"));
  const config = configuration(
    settings("https://api.example.org/graphql", { schemaFile: "other/schema.graphql" }),
  );
  expect(library.list(config, []).map((source) => source.name)).toEqual([
    "other/schema.graphql",
    "schema.graphql",
    "endpoint",
  ]);
});

it("reads SDL, an introspection answer and a folder of SDL files into the same types", async () => {
  const [one, two] = SDL.split("type Query {");
  const root = workspace({
    "schema.graphql": SDL,
    "i.json": introspection,
    "parts/a.graphql": one ?? "",
    "parts/b.graphql": `type Query {${two ?? ""}`,
  });
  const library = new Library(root, join(root, ".data"));
  const names = async (name: string) => {
    const loaded = await library.load({ name, kind: "file" }, configuration(null), never);
    return Object.keys(loaded.schema.getTypeMap()).includes("SearchResult")
      ? Object.keys(loaded.schema.getTypeMap())
          .filter((type) => !type.startsWith("__"))
          .toSorted()
      : [];
  };
  const reference = await names("schema.graphql");
  expect(reference).toContain("CreateUserInput");
  expect(await names("i.json")).toEqual(reference);
  expect(await names("parts")).toEqual(reference);
});

it("refuses a path outside the workspace, a missing file and text that is no schema", async () => {
  const root = workspace({ "bad.graphql": "type {", "plain.json": "{}" });
  const outside = workspace({ "secret.graphql": SDL });
  symlinkSync(join(outside, "secret.graphql"), join(root, "link.graphql"));
  const library = new Library(root, join(root, ".data"));
  const load = (name: string) => library.load({ name, kind: "file" }, configuration(null), never);
  await expect(load("link.graphql")).rejects.toThrow("inside the workspace");
  await expect(load("missing.graphql")).rejects.toThrow("No file or folder");
  await expect(load("bad.graphql")).rejects.toThrow("not a GraphQL schema");
  await expect(load("plain.json")).rejects.toThrow("without an introspection result");
});

/** A library wired to the live fake endpoint through the real host code path. */
async function live(cap: number, extra: Record<string, unknown> = {}) {
  const server = await endpoint();
  const root = workspace();
  const box = app(root, settings(server.url, extra), { cap });
  mkdirSync(join(root, ".data"), { recursive: true });
  return { server, box, root };
}

it("introspects the endpoint, then reuses the saved copy until the person asks again", async () => {
  const { server, box } = await live(1 << 20);
  const first = await box.call("graphql.schema", {});
  expect(first.summary).toContain("endpoint: ");
  expect(server.seen).toHaveLength(1);
  const second = await box.call("graphql.schema", { type: "Role" });
  expect(second.text).toContain("GUEST");
  expect(server.seen).toHaveLength(1);
  await box.command();
  await box.press("reload");
  expect(server.seen).toHaveLength(2);
});

it("cacheMinutes 0 introspects every time", async () => {
  const { server, box } = await live(1 << 20, { cacheMinutes: 0 });
  await box.call("graphql.schema", {});
  await box.call("graphql.schema", {});
  expect(server.seen).toHaveLength(2);
});

it("an answer larger than the host's cap is fetched type by type and builds the same schema", async () => {
  const { server, box } = await live(3000);
  const overview = await box.call("graphql.schema", { limit: 64 });
  expect(overview.status).toBe("ok");
  expect(server.seen.length).toBeGreaterThan(3);
  expect(overview.rows.map((row) => row[0])).toContain("SearchResult");
  const user = await box.call("graphql.schema", { type: "User" });
  expect(user.text).toContain("posts(first: Int = 10): [Post!]!");
  expect(user.text).toContain("deprecated: Use name.");
});

it("a server that switches introspection off is reported with the way out", async () => {
  const server = await endpoint({ introspection: false });
  const box = app(workspace(), settings(server.url));
  const result = await box.call("graphql.schema", {});
  expect(result).toMatchObject({ status: "refused", refused: true });
  expect(result.summary).toContain("introspection is disabled");
  expect(result.summary).toContain("schemaFile");
});

it("fetching type by type gives the same descriptions and deprecations as one answer", async () => {
  const whole = (await live(1 << 20)).box;
  const staged = (await live(3000)).box;
  for (const type of [
    "Query",
    "User",
    "Role",
    "CreateUserInput",
    "SearchResult",
    "Node",
    "DateTime",
  ])
    expect((await staged.call("graphql.schema", { type })).text).toBe(
      (await whole.call("graphql.schema", { type })).text,
    );
});
