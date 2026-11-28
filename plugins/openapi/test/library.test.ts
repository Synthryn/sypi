import { existsSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";
import { Library } from "../src/library.ts";
import { cleanup, fixture, workspace } from "./helpers.ts";

afterEach(cleanup);

const names = async (root: string, config = DEFAULTS) =>
  (await new Library(root).list(config)).map((entry) => entry.name);

it("finds spec files by name and content, nested, and skips other json and excluded folders", async () => {
  const root = workspace({
    "openapi.yaml": fixture("petstore.yaml"),
    "api/v2/swagger.json": fixture("legacy.json"),
    "docs/payments.openapi.json": fixture("clean.json"),
    "package.json": '{"name": "x"}',
    "openapi-notes.json": '{"title": "not a spec"}',
    "node_modules/dep/openapi.yaml": fixture("petstore.yaml"),
  });
  expect((await names(root)).toSorted((a, b) => a.localeCompare(b))).toEqual([
    "api/v2/swagger.json",
    "docs/payments.openapi.json",
    "openapi.yaml",
  ]);
});

it("discover, discoverDepth, excludeFolders and specs settings change what is listed", async () => {
  const root = workspace({
    "a/b/c/openapi.yaml": fixture("petstore.yaml"),
    "vendor-spec/openapi.json": fixture("clean.json"),
    "custom/api.yaml": fixture("clean.json"),
  });
  expect(await names(root)).toContain("a/b/c/openapi.yaml");
  expect(await names(root, configuration({ discoverDepth: 1 }))).not.toContain(
    "a/b/c/openapi.yaml",
  );
  expect(await names(root, configuration({ excludeFolders: ["vendor-spec"] }))).not.toContain(
    "vendor-spec/openapi.json",
  );
  expect(await names(root, configuration({ discover: false }))).toEqual([]);
  expect(await names(root, configuration({ discover: false, specs: ["custom/api.yaml"] }))).toEqual(
    ["custom/api.yaml"],
  );
});

it("loads a file once until it changes, and refuses one that is too big, not a spec or outside the workspace", async () => {
  const root = workspace({ "openapi.yaml": fixture("petstore.yaml"), "data.json": '{"a":1}' });
  const library = new Library(root);
  const [entry] = await library.list(DEFAULTS);
  if (!entry) throw new Error("no entry");
  const first = await library.load(entry, DEFAULTS);
  expect(await library.load(entry, DEFAULTS)).toBe(first);
  writeFileSync(
    join(root, "openapi.yaml"),
    fixture("petstore.yaml").replace("1.2.0", "9.9.9") + "# changed\n",
  );
  expect((await library.load(entry, DEFAULTS)).version).toBe("9.9.9");
  await expect(library.load(entry, configuration({ maxSpecBytes: 1000 }))).rejects.toThrow(
    /maxSpecBytes/u,
  );
  await expect(library.load({ name: "data.json", kind: "file" }, DEFAULTS)).rejects.toThrow(
    /not an OpenAPI 3 or Swagger 2/u,
  );
  await expect(library.load({ name: "../etc/passwd", kind: "file" }, DEFAULTS)).rejects.toThrow(
    /not found|outside/u,
  );
  const outside = workspace({ "secret.yaml": fixture("petstore.yaml") });
  symlinkSync(join(outside, "secret.yaml"), join(root, "link.yaml"));
  await expect(library.load({ name: "link.yaml", kind: "file" }, DEFAULTS)).rejects.toThrow(
    /outside the workspace/u,
  );
});

it("picks a spec by name, by its end when that is unique, and says what exists when it is not", async () => {
  const root = workspace({
    "a/openapi.yaml": fixture("petstore.yaml"),
    "b/openapi.yaml": fixture("petstore.yaml"),
    "legacy/swagger.json": fixture("legacy.json"),
  });
  const library = new Library(root);
  const entries = await library.list(DEFAULTS);
  expect(library.pick(entries, "a/openapi.yaml").name).toBe("a/openapi.yaml");
  expect(library.pick(entries, "swagger.json").name).toBe("legacy/swagger.json");
  expect(() => library.pick(entries, "openapi.yaml")).toThrow(
    /matches several specs: a\/openapi.yaml, b\/openapi.yaml/u,
  );
  expect(() => library.pick(entries, "nope")).toThrow(
    /Specs: a\/openapi.yaml, b\/openapi.yaml, legacy\/swagger.json/u,
  );
});

const remote = {
  name: "shop",
  url: "https://example.org/openapi.json",
  destinationId: "d",
  destinationRevision: "r",
};
const withRemote = configuration({ remotes: [remote], remoteCacheMinutes: 10 });

it("a remote spec is saved by the host into a fresh workspace file, read, and removed with its folder", async () => {
  const root = workspace({});
  let clock = 0;
  const library = new Library(root, () => clock);
  let saved = "";
  let fetches = 0;
  const fetch = async (_remote: unknown, saveTo: string) => {
    fetches++;
    saved = saveTo;
    writeFileSync(saveTo, fixture("clean.json"), { flag: "wx" });
    return { status: 200 };
  };
  const entry = { name: "shop", kind: "remote" as const, remote };
  const spec = await library.load(entry, withRemote, fetch);
  expect(spec).toMatchObject({ name: "shop", title: "Clean", path: "", origin: remote.url });
  expect(saved.startsWith(join(root, ".openapi-cache"))).toBe(true);
  expect(existsSync(saved)).toBe(false);
  expect(existsSync(join(root, ".openapi-cache"))).toBe(false);
  clock = 9 * 60_000;
  await library.load(entry, withRemote, fetch);
  expect(fetches).toBe(1);
  clock = 11 * 60_000;
  await library.load(entry, withRemote, fetch);
  expect(fetches).toBe(2);
  expect(readdirSync(root)).toEqual([]);
});

it("a remote that answers an error, or that nothing may load, is refused and leaves nothing behind", async () => {
  const root = workspace({});
  const library = new Library(root);
  const entry = { name: "shop", kind: "remote" as const, remote };
  await expect(library.load(entry, withRemote, async () => ({ status: 404 }))).rejects.toThrow(
    /answered HTTP 404/u,
  );
  await expect(library.load(entry, withRemote)).rejects.toThrow(/admitted/u);
  expect(readdirSync(root)).toEqual([]);
});
