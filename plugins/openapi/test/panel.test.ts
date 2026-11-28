import { afterEach, expect, it } from "vitest";
import type { Node } from "../src/nodes.ts";
import { app, cleanup, fixture, flat, workspace } from "./helpers.ts";

afterEach(cleanup);

const one = () => workspace({ "openapi.yaml": fixture("petstore.yaml") });
const labels = (options: { label: string }[]) => options.map((option) => option.label);

it("/api shows the spec's title, method chips, and the tags as a tree with the first tag open", async () => {
  const box = app(one());
  await box.command();
  expect(box.badges()).toEqual(
    expect.arrayContaining(["OpenAPI 3.0.3 · v1.2.0", "GET 5", "POST 1", "DELETE 1"]),
  );
  expect(box.texts().join("\n")).toContain("Petstore - A sample pet store");
  expect(labels(box.options("tree"))).toEqual([
    "▾ pets (5)",
    "GET /pets  List all pets",
    "POST /pets  Create a pet",
    "GET /pets/{petId}  Info for a specific pet",
    "⚠ DELETE /pets/{petId}  Remove a pet",
    "GET /ping  Reachability",
    "▸ owners (1)",
    "▸ untagged (1)",
  ]);
});

it("picking a tag opens or closes it; picking an operation shows its parameters, body and responses", async () => {
  const box = app(one());
  await box.command();
  await box.pick("tree", "t1");
  expect(labels(box.options("tree"))).toContain("GET /owners/{ownerId}  Find an owner");
  await box.pick("tree", "t0");
  expect(labels(box.options("tree")).some((label) => label.includes("List all pets"))).toBe(false);
  await box.pick("tree", "t0");
  await box.pick("tree", "t0/o0");
  expect(box.tableRows("params")).toEqual([
    ["limit", "query", "integer (int32)", "no", "How many items to return"],
    ["status", "query", "Status", "no", ""],
    ["X-Trace", "header", "string", "no", ""],
  ]);
  expect(box.texts().join("\n")).toContain("Returns a page of pets, newest first.");
  expect(box.tableRows("reply-table")).toEqual([
    ["200", "A page of pets", "application/json: Pet[]"],
    ["default", "Unexpected error", "application/json: Error"],
  ]);
  expect(box.code("reply-example-0")[0]).toContain('"name": "Rex"');
  expect(box.badges()).toEqual(expect.arrayContaining(["GET", "pets"]));
});

it("an operation with a body shows its schema and an example as code", async () => {
  const box = app(one());
  await box.command();
  await box.pick("tree", "t0/o1");
  expect(box.code("body-schema")[0]).toContain("owner?: Owner {");
  expect(box.code("body-schema")[0]).toContain("pets?: Pet[];");
  expect(JSON.parse(box.code("body-example")[0] ?? "")).toMatchObject({ name: "string" });
  expect(box.texts().join("\n")).toContain("Auth: bearerAuth (token in the Authorization header)");
});

it("typing in the filter narrows the tree to matching operations and opens their tags", async () => {
  const box = app(one());
  await box.command();
  await box.type("filter", "owner");
  expect(labels(box.options("tree"))).toEqual([
    "▾ owners (1)",
    "GET /owners/{ownerId}  Find an owner",
  ]);
  expect(box.input("filter")).toBe("owner");
  await box.type("filter", "zebra");
  expect(box.texts()).toContain("No operation matches the filter.");
  await box.type("filter", "");
  expect(box.options("tree").length).toBeGreaterThan(3);
  await box.command("create");
  expect(labels(box.options("tree"))).toContain("POST /pets  Create a pet");
});

it("Try it builds the request: fields per parameter, the curl command updating as values change", async () => {
  const box = app(one());
  await box.command();
  await box.pick("tree", "t0/o0");
  await box.press("try");
  expect(box.input("arg:0")).toBe("20");
  await box.pick("tree", "t0/o2");
  expect(box.input("arg:0")).toBe("0");
  expect(box.code("curl")[0]).toBe("curl -X GET 'https://petstore.example.com/v1/pets/0'");
  await box.type("arg:0", "42");
  expect(box.code("curl")[0]).toBe("curl -X GET 'https://petstore.example.com/v1/pets/42'");
  await box.pick("server", "1");
  expect(box.code("curl")[0]).toBe("curl -X GET 'http://localhost:4010/v1/pets/42'");
  await box.type("arg:0", "");
  expect(box.texts()).toContain("Still missing: petId");
  await box.press("reset");
  expect(box.input("arg:0")).toBe("0");
});

it("with the HTTP client installed the form offers to hand the request to it; without, it says to copy curl", async () => {
  const box = app(one(), {}, { installed: ["http.request", "http.get"] });
  await box.command();
  await box.pick("tree", "t0/o1");
  await box.press("try");
  expect(box.buttons()).toContain("client:insert:payload:ask");
  expect(box.labels()).toContain("Ask the agent to send it with http.request");
  const prompt = flat(box.latest()).find(
    (node) => node.kind === "text" && node.nodeId === "payload:ask",
  );
  expect(prompt).toMatchObject({
    text: expect.stringContaining('Call http.request with {"method":"POST"'),
  });
  expect(box.buttons()).toContain("client:copy:payload:curl");

  const bare = app(one(), {}, { installed: ["other.tool"] });
  await bare.command();
  await bare.pick("tree", "t0/o1");
  await bare.press("try");
  expect(bare.buttons()).not.toContain("client:insert:payload:ask");
  expect(bare.texts()).toContain(
    "No http.request tool is installed: copy the curl command to send it.",
  );
  expect(bare.buttons()).toContain("client:copy:payload:curl");
});

it("the httpTool setting names the tool looked for and used", async () => {
  const box = app(one(), { httpTool: "rest.send" }, { installed: ["http.request"] });
  await box.command();
  await box.pick("tree", "t0/o2");
  await box.press("try");
  expect(box.texts()).toContain(
    "No rest.send tool is installed: copy the curl command to send it.",
  );
  const other = app(one(), { httpTool: "rest.send" }, { installed: ["rest.send"] });
  await other.command();
  await other.pick("tree", "t0/o2");
  await other.press("try");
  expect(other.labels()).toContain("Ask the agent to send it with rest.send");
});

it("an operation whose method the HTTP client cannot send says why instead of offering the hand-off", async () => {
  const text = JSON.stringify({
    openapi: "3.0.0",
    info: { title: "t", version: "1" },
    paths: {
      "/x": {
        head: { operationId: "probe", tags: ["t"], responses: { "200": { description: "ok" } } },
      },
    },
  });
  const box = app(workspace({ "openapi.json": text }), {}, { installed: ["http.request"] });
  await box.command();
  await box.pick("tree", "t0/o0");
  await box.press("try");
  expect(box.texts()).toContain("http.request sends GET, POST, PUT, PATCH and DELETE, not HEAD.");
  expect(box.buttons()).not.toContain("client:insert:payload:ask");
});

it("Check the spec shows the lint table and counts; the button hides it; lintIgnore thins it", async () => {
  const box = app(one());
  await box.command();
  await box.press("lint");
  expect(box.badges()).toEqual(expect.arrayContaining(["4 errors", "3 warnings"]));
  expect(box.tableRows("issues").map((row) => row[1])).toContain("unused-schema");
  await box.press("lint");
  expect(box.tableRows("issues")).toEqual([]);
  box.setConfig({ lintIgnore: ["missing-operation-id", "unused-schema", "no-responses"] });
  await box.press("lint");
  expect(box.badges()).toEqual(expect.arrayContaining(["3 errors", "0 warnings"]));
});

it("settings change what is drawn: glyphs, panelRows paging, method tones, startOpen", async () => {
  const box = app(one(), { openGlyph: "-", closedGlyph: "+", startOpen: "all", panelRows: 4 });
  await box.command();
  expect(labels(box.options("tree"))).toEqual([
    "- pets (5)",
    "GET /pets  List all pets",
    "POST /pets  Create a pet",
    "GET /pets/{petId}  Info for a specific pet",
    "↓ 6 more",
  ]);
  await box.pick("tree", "next");
  expect(box.options("tree")[0]?.label).toBe("↑ 4 earlier");
  await box.pick("tree", "prev");
  expect(box.options("tree")[0]?.label).toBe("- pets (5)");
  const tones = flat(box.latest()).flatMap((node) => (node.kind === "badges" ? node.items : []));
  expect(tones.find((item) => item.label === "DELETE 1")?.tone).toBe("danger");
  box.setConfig({ closedGlyph: "+", methodTones: { DELETE: "info" }, startOpen: "none" });
  await box.command();
  expect(box.options("tree").map((option) => option.label)).toEqual([
    "+ pets (5)",
    "+ owners (1)",
    "+ untagged (1)",
  ]);
  const retoned = flat(box.latest()).flatMap((node) => (node.kind === "badges" ? node.items : []));
  expect(retoned.find((item) => item.label === "DELETE 1")?.tone).toBe("info");
});

it("several specs are chosen from a list; /api names one by path or opens a file that was not found", async () => {
  const root = workspace({
    "openapi.yaml": fixture("petstore.yaml"),
    "legacy/swagger.json": fixture("legacy.json"),
    "elsewhere/shop.json": fixture("clean.json"),
  });
  const box = app(root);
  await box.command();
  expect(labels(box.options("spec"))).toEqual(["openapi.yaml", "legacy/swagger.json"]);
  await box.pick("spec", "1");
  expect(box.texts().join("\n")).toContain("Legacy shop");
  await box.command("openapi.yaml");
  expect(box.texts().join("\n")).toContain("Petstore");
  await box.command("elsewhere/shop.json");
  expect(box.texts().join("\n")).toContain("Clean");
  expect(labels(box.options("spec"))).toContain("elsewhere/shop.json");
});

it("an absolute path inside the workspace works, one outside is refused with a notice", async () => {
  const root = one();
  const outside = workspace({ "other.yaml": fixture("clean.json") });
  const box = app(root);
  await box.command(`${root}/openapi.yaml`);
  expect(box.texts().join("\n")).toContain("Petstore");
  await box.command(`${outside}/other.yaml`);
  expect(box.texts().join("\n")).toContain("is outside the workspace");
});

it("no spec at all shows how to add one; an unreadable one shows why", async () => {
  const none = app(workspace({ "package.json": "{}" }));
  await none.command();
  expect(none.texts().join("\n")).toContain("No OpenAPI or Swagger spec found in the workspace");
  const broken = app(workspace({ "openapi.yaml": "openapi: [oops" }), { specs: ["openapi.yaml"] });
  await broken.command();
  expect(broken.texts().join("\n")).toContain("not valid JSON or YAML");
});

it("when the client draws no badges, tables or code they become text", async () => {
  const box = app(one(), {}, { drawn: false });
  await box.command();
  await box.pick("tree", "t0/o2");
  const kinds = new Set(flat(box.latest()).map((node) => node.kind));
  expect(kinds.has("badges") || kinds.has("table") || kinds.has("code")).toBe(false);
  expect(box.texts().join("\n")).toContain("Name  ");
});

it("a very large spec still publishes: a tree of at most 32 options, tables under 16 KiB, a frame under 64 KiB", async () => {
  const paths: Record<string, unknown> = {};
  for (let at = 0; at < 60; at++)
    paths[`/resource${at}/{id}`] = {
      get: {
        operationId: `get${at}`,
        tags: ["big"],
        summary: `Get resource ${at} with a long summary that goes on and on`,
        description: "x".repeat(3000),
        parameters: Array.from({ length: 40 }, (_, p) => ({
          name: `param${p}`,
          in: "query",
          description: "d".repeat(400),
          schema: { type: "string" },
        })),
        responses: Object.fromEntries(
          Array.from({ length: 30 }, (_, r) => [
            String(200 + r),
            {
              description: "r".repeat(400),
              content: { "application/json": { schema: { type: "object" } } },
            },
          ]),
        ),
      },
    };
  const text = JSON.stringify({ openapi: "3.0.0", info: { title: "Big", version: "1" }, paths });
  const box = app(workspace({ "openapi.json": text }));
  await box.command();
  expect(box.options("tree").length).toBeLessThanOrEqual(32);
  await box.pick("tree", "t0/o7");
  await box.press("try");
  const children = box.latest();
  expect(Buffer.byteLength(JSON.stringify(children))).toBeLessThan(60000);
  const tables = flat(children).filter(
    (node): node is Extract<Node, { kind: "table" }> => node.kind === "table",
  );
  expect(tables.length).toBeGreaterThan(0);
  for (const table of tables) expect(Buffer.byteLength(JSON.stringify(table))).toBeLessThan(16384);
});

it("the saved transcript text says which spec and operation the panel showed, or the notice", async () => {
  const box = app(one());
  await box.command();
  const fallback = () => box.panels.at(-1)?.fallback;
  expect(fallback()).toBe("Petstore (OpenAPI 3.0.3, 7 operations)");
  await box.pick("tree", "t0/o1");
  expect(fallback()).toBe("Petstore (OpenAPI 3.0.3, 7 operations)\nPOST /pets (createPet)");
  await box.command("nope/missing.yaml");
  expect(fallback()).toContain("was not found in the workspace");
});
