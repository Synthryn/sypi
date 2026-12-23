import { join, sep } from "node:path";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, fixture, workspace } from "./helpers.ts";

afterEach(cleanup);

const files = () => ({
  "openapi.yaml": fixture("petstore.yaml"),
  "legacy/swagger.json": fixture("legacy.json"),
  "package.json": "{}",
});
const ids = (rows: string[][]) => rows.map((row) => row[1]);

it("search ranks operations by how well each word matches and needs every word", async () => {
  const box = app(workspace({ "openapi.yaml": fixture("petstore.yaml") }));
  const found = await box.call("openapi_search", { query: "pet by id" });
  expect(found.status).toBe("ok");
  expect(ids(found.rows)[0]).toBe("showPetById");
  expect(found.summary).toBe('2 operations match for "pet by id".');
  const none = await box.call("openapi_search", { query: "pet zebra" });
  expect(none).toMatchObject({
    matches: 0,
    summary: 'No operations match for "pet zebra".',
    rows: [],
  });
  const everything = await box.call("openapi_search", {});
  expect(everything.matches).toBe(7);
});

it("search filters by tag and method, and limit and the searchLimit setting cut the rows", async () => {
  const box = app(workspace({ "openapi.yaml": fixture("petstore.yaml") }));
  expect(ids((await box.call("openapi_search", { tag: "owners" })).rows)).toEqual(["showPetById"]);
  expect(ids((await box.call("openapi_search", { method: "POST" })).rows)).toEqual(["createPet"]);
  const limited = await box.call("openapi_search", { limit: 2 });
  expect(limited.rows).toHaveLength(2);
  expect(limited).toMatchObject({ truncated: true, matches: 7 });
  box.setConfig({ searchLimit: 3 });
  expect((await box.call("openapi_search", {})).rows).toHaveLength(3);
});

it("with several specs a search covers all and names each row's spec; spec narrows it", async () => {
  const box = app(workspace(files()));
  const all = await box.call("openapi_search", { query: "order" });
  expect(all.rows.map((row) => row[0])).toEqual(["legacy/swagger.json", "legacy/swagger.json"]);
  expect(all.spec).toBe("openapi.yaml, legacy/swagger.json");
  const one = await box.call("openapi_search", { spec: "openapi.yaml", query: "list" });
  expect(one.spec).toBe("openapi.yaml");
  const missing = await box.call("openapi_search", { spec: "nope.yaml" });
  expect(missing).toMatchObject({ status: "refused", refused: true });
  expect(missing.summary).toContain(
    "No spec named nope.yaml. Specs: openapi.yaml, legacy/swagger.json.",
  );
});

it("describe gives parameters, body schema, responses, examples and curl by operationId or by METHOD /path", async () => {
  const box = app(workspace({ "openapi.yaml": fixture("petstore.yaml") }));
  const byId = await box.call("openapi_describe", { id: "createPet" });
  expect(byId.summary).toBe("POST /pets (createPet)");
  expect(byId.text).toContain("Auth: bearerAuth (token in the Authorization header)");
  expect(byId.text).toContain("Request body (required):");
  expect(byId.text).toContain("name: string; // What the pet is called");
  expect(byId.text).toContain("201 Created");
  expect(byId.text).toContain("curl -X POST 'https://petstore.example.com/v1/pets'");
  const byKey = await box.call("openapi_describe", { id: "get /pets/{petId}" });
  expect(byKey.text).toContain("petId (path, required) integer (int64) - The id of the pet");
  const listed = await box.call("openapi_describe", { id: "listPets" });
  expect(listed.text).toContain('"name": "Rex"');
  const deprecated = await box.call("openapi_describe", { id: "DELETE /pets/{petId}" });
  expect(deprecated.summary).toBe("DELETE /pets/{petId} ⚠ deprecated");
});

it("describe refuses an unknown or ambiguous id and suggests the closest", async () => {
  const box = app(workspace({ "openapi.yaml": fixture("petstore.yaml") }));
  const unknown = await box.call("openapi_describe", { id: "getPet" });
  expect(unknown.status).toBe("refused");
  expect(unknown.summary).toBe("No operation getPet.");
  const typo = await box.call("openapi_describe", { id: "pets" });
  expect(typo.summary).toContain("No operation pets. Closest:");
  const twice = await box.call("openapi_describe", { id: "showPetById" });
  expect(twice.summary).toBe(
    "showPetById names several operations (GET /pets/{petId}, GET /owners/{ownerId}): give `METHOD /path`.",
  );
  expect((await box.call("openapi_describe", { id: "GET /owners/{ownerId}" })).summary).toBe(
    "GET /owners/{ownerId} (showPetById)",
  );
});

it("validate lists the lint findings as rows, and lintIgnore leaves a rule out", async () => {
  const box = app(workspace({ "openapi.yaml": fixture("petstore.yaml") }));
  const found = await box.call("openapi_validate", {});
  expect(found.summary).toBe("4 errors, 3 warnings in openapi.yaml.");
  expect(found.columns).toEqual(["spec", "severity", "code", "where", "message"]);
  expect(found.rows.map((row) => row[2] ?? "").toSorted((a, b) => a.localeCompare(b))).toEqual([
    "duplicate-operation-id",
    "missing-operation-id",
    "missing-operation-id",
    "no-responses",
    "undeclared-path-param",
    "unresolved-ref",
    "unused-schema",
  ]);
  box.setConfig({ lintIgnore: ["missing-operation-id", "unused-schema"] });
  expect((await box.call("openapi_validate", {})).summary).toBe(
    "4 errors, 0 warnings in openapi.yaml.",
  );
});

it("no spec in the workspace, or the plugin turned off, is a refusal the model can read", async () => {
  const none = app(workspace({ "package.json": "{}" }));
  expect((await none.call("openapi_search", {})).summary).toContain(
    "No OpenAPI or Swagger spec was found",
  );
  const off = app(workspace({ "openapi.yaml": fixture("petstore.yaml") }), { enabled: false });
  expect((await off.call("openapi_search", {})).summary).toBe(
    "The openapi plugin is turned off in its settings.",
  );
});

const remote = {
  name: "shop",
  url: "https://example.org/openapi.json",
  destinationId: "dest",
  destinationRevision: "rev",
};

it("a configured remote spec is fetched through the host's network effect, saved inside the workspace", async () => {
  const root = workspace({});
  const box = app(root, { remotes: [remote] }, { remote: { text: fixture("clean.json") } });
  const found = await box.call("openapi_search", { spec: "shop", query: "items" });
  expect(ids(found.rows)).toEqual(["listItems"]);
  const request = box.effects.find((effect) => effect.kind === "network.request");
  expect(request).toMatchObject({
    destinationId: "dest",
    destinationRevision: "rev",
    method: "GET",
    url: remote.url,
    body: "",
  });
  expect(String(request?.["saveTo"]).startsWith(join(root, ".openapi-cache") + sep)).toBe(true);
  box.effects.length = 0;
  await box.call("openapi_search", { spec: "shop" });
  expect(box.effects.filter((effect) => effect.kind === "network.request")).toHaveLength(0);
});

it("a remote whose destination refuses, or that answers an error, is reported with the fix", async () => {
  const box = app(workspace({}), { remotes: [remote] }, { remote: { text: "", status: 500 } });
  const failed = await box.call("openapi_validate", { spec: "shop" });
  expect(failed).toMatchObject({ status: "refused" });
  expect(failed.summary).toContain("answered HTTP 500");
});

it("a search without a spec never fetches a remote that is not loaded yet", async () => {
  const box = app(
    workspace({ "openapi.yaml": fixture("petstore.yaml") }),
    { remotes: [remote] },
    { remote: { text: fixture("clean.json") } },
  );
  await box.call("openapi_search", {});
  expect(box.effects.filter((effect) => effect.kind === "network.request")).toHaveLength(0);
});
