import { afterEach, expect, it } from "vitest";
import { app, cleanup, firstCells, homeFiles, WORKSPACE } from "./helpers.ts";

afterEach(cleanup);

/** An app whose workspace holds the fixtures and whose home holds the cargo and Go caches; no registry is reachable. */
function machine(config: unknown = null, extra: Record<string, string> = {}) {
  const t = app({ ...WORKSPACE, ...extra }, config);
  homeFiles(t.home);
  return t;
}
const meta = (result: Record<string, unknown>, key: string) =>
  (result["meta"] as { key: string; value: string }[]).find((m) => m.key === key)?.value;

it("lists the dependencies of every manifest with what is installed and where the docs are", async () => {
  const out = await machine().call("docs.resolve", {});
  const rows = out["rows"] as string[][];
  const row = (name: string) => rows.find((r) => r[0] === name);
  expect(row("zod")).toEqual(["zod", "npm", "^3.22.0", "3.22.4", "local"]);
  expect(row("ms")).toEqual(["ms", "npm", "2.1.3", "-", "registry"]);
  expect(row("requests")).toEqual(["requests", "pypi", ">=2.0", "2.31.0", "local"]);
  expect(row("Flask")?.slice(1, 3)).toEqual(["pypi", "==3.0.0"]);
  expect(row("pytest")?.[1]).toBe("pypi");
  expect(row("serde")).toEqual(["serde", "cargo", "1", "1.0.200", "local"]);
  expect(row("tokio")).toEqual(["tokio", "cargo", "1.30", "1.37.0", "registry"]);
  expect(row("pretty_assertions")?.[1]).toBe("cargo");
  expect(row("github.com/spf13/cobra")).toEqual([
    "github.com/spf13/cobra",
    "go",
    "v1.8.0",
    "v1.8.0",
    "local",
  ]);
  expect(out["summary"]).toContain("dependencies in the workspace manifests");
});

it("resolves one package to its exact installed version without any network", async () => {
  const t = machine();
  const out = await t.call("docs.resolve", { package: "zod" });
  expect(out["summary"]).toBe("zod 3.22.4 (npm): installed, documentation in local files");
  expect(meta(out, "Declared")).toBe("^3.22.0 in package.json");
  expect(meta(out, "Installed at")).toMatch(/node_modules\/zod$/u);
  expect(t.gets).toEqual([]);
});

it("resolves a package that is installed but declared nowhere, and refuses an unknown one with the way out", async () => {
  const t = machine({}, { "node_modules/leftpad/package.json": '{"version":"1.3.0"}' });
  expect((await t.call("docs.resolve", { package: "leftpad" }))["summary"]).toContain(
    "leftpad 1.3.0 (npm)",
  );
  await expect(
    app({ "package.json": "{}", "go.mod": "module x\n" }).call("docs.resolve", {
      package: "mystery",
    }),
  ).rejects.toThrow("Say which registry");
  const single = await app({ "package.json": "{}" }).call("docs.resolve", { package: "mystery" });
  expect(single["summary"]).toContain("not installed, documentation from the registry");
});

it("matches Python names the way pip does and Go modules by their last path element", async () => {
  const t = machine();
  expect((await t.call("docs.resolve", { package: "REQUESTS" }))["summary"]).toContain(
    "requests 2.31.0 (pypi)",
  );
  expect((await t.call("docs.resolve", { package: "cobra" }))["summary"]).toContain(
    "github.com/spf13/cobra v1.8.0 (go)",
  );
});

it("searches a README by heading and body and answers from local files with no network", async () => {
  const t = machine();
  const out = await t.call("docs.search", { package: "zod", query: "validate throws" });
  expect(firstCells(out)[0]).toBe("readme/parsing-data");
  expect(out["summary"]).toContain("zod 3.22.4 (npm)");
  expect(meta(out, "Source")).toBe("local files");
  expect(meta(out, "README")).toBe("node_modules/zod/README.md");
  expect(t.gets).toEqual([]);
});

it("searches type declarations next to the README", async () => {
  const out = await machine().call("docs.search", {
    package: "zod",
    query: "schema describing data",
  });
  expect(firstCells(out)).toContain("types/interface-schema");
  expect(meta(out, "Type declarations")).toBe("node_modules/zod/index.d.ts");
});

it("reads Python metadata and docstrings, crate docs and Go package comments", async () => {
  const t = machine();
  const py = await t.call("docs.read", { package: "requests", section: "making requests" });
  expect(py["text"]).toContain("requests.get(url)");
  const doc = await t.call("docs.read", { package: "requests", section: "def get" });
  expect(doc["text"]).toContain("Sends a GET request.");
  expect((await t.call("docs.read", { package: "requests" }))["rows"]).not.toContainEqual(
    expect.arrayContaining(["docstrings/def-private"]),
  );
  const rust = await t.call("docs.read", { package: "serde", section: "fn to_string" });
  expect(rust["text"]).toContain("Serializes a value to a string.");
  expect(
    (await t.call("docs.read", { package: "serde", section: "source/crate-docs" }))["text"],
  ).toContain("Serialize data structures.");
  const go = await t.call("docs.read", { package: "cobra", section: "func Execute" });
  expect(go["text"]).toContain("Execute runs the root command.");
  expect(go["summary"]).toContain("github.com/spf13/cobra v1.8.0 (go)");
  expect(t.gets).toEqual([]);
});

it("lists the sections when no section is named, and says which ones match an ambiguous name", async () => {
  const t = machine();
  const out = await t.call("docs.read", { package: "zod" });
  expect(out["type"]).toBe("docs-outline");
  expect(firstCells(out)).toEqual(
    expect.arrayContaining(["readme/installation", "readme/parsing-data", "types/function-parse"]),
  );
  await expect(t.call("docs.read", { package: "zod", section: "pars" })).rejects.toThrow(
    "matches 2 sections",
  );
  await expect(t.call("docs.read", { package: "zod", section: "zzz" })).rejects.toThrow(
    "No section matches",
  );
});

it("returns a long section in pieces and continues from the character the last one ended at", async () => {
  const long = `# Big\n\n${Array.from({ length: 400 }, (_, n) => `Line number ${n} of the big section.`).join("\n")}`;
  const t = machine({ readChars: 500 }, { "node_modules/zod/README.md": long });
  const first = await t.call("docs.read", { package: "zod", section: "big" });
  expect(first["truncated"]).toBe(true);
  expect((first["text"] as string).length).toBeLessThanOrEqual(500);
  const end = Number(/chars 0–(\d+) of/u.exec(first["summary"] as string)?.[1]);
  const second = await t.call("docs.read", { package: "zod", section: "big", from: end });
  expect((second["text"] as string).startsWith("Line number")).toBe(true);
  const pieces = `${first["text"] as string}${second["text"] as string}`;
  expect(long.slice("# Big\n\n".length).startsWith(pieces)).toBe(true);
  await expect(t.call("docs.read", { package: "zod", section: "big", from: -1 })).rejects.toThrow(
    "from must be",
  );
});

it("refuses input the schema does not allow", async () => {
  const t = machine();
  await expect(t.call("docs.search", { package: "zod" })).rejects.toThrow("query is required");
  await expect(t.call("docs.search", { package: "zod", query: "x", extra: 1 })).rejects.toThrow(
    "Invalid input",
  );
  await expect(t.call("docs.read", { package: "zod", source: "web" })).rejects.toThrow(
    "source must be",
  );
  await expect(t.call("docs.read", { package: "zod", ecosystem: "gem" })).rejects.toThrow(
    "ecosystem must be",
  );
});

it("looks for manifests as deep as the setting says", async () => {
  const nested = { "packages/app/package.json": '{"dependencies":{"deep":"1.0.0"}}' };
  const names = async (config: unknown) =>
    firstCells(await machine(config, nested).call("docs.resolve", {}));
  expect(await names({ manifestDepth: 0 })).not.toContain("deep");
  expect(await names({ manifestDepth: 2 })).toContain("deep");
});
