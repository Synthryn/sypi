import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { scan } from "../src/inventory.ts";
import type { Package, Scan } from "../src/types.ts";
import { caches, cleanup, workspace, type Fixture } from "./fixture.ts";
import { NOW } from "./helpers.ts";

afterEach(cleanup);

const read = (box: Fixture, over: Record<string, unknown> = {}): Promise<Scan> =>
  scan(box.root, configuration({ ...caches(box), ...over }), () => NOW);
const byName = (list: readonly Package[]) =>
  Object.fromEntries(list.map((pkg) => [`${pkg.ecosystem}:${pkg.name}`, pkg]));

it("reads npm licenses from package.json in every shape, nested modules and the pnpm store", async () => {
  const { packages } = await read(workspace(), { ecosystems: ["npm"] });
  const found = Object.fromEntries(packages.map((pkg) => [pkg.name, pkg.license]));
  expect(found).toMatchObject({
    "mit-pkg": "MIT",
    "@scope/apache": "Apache-2.0",
    "old-array": "MIT OR Apache-2.0",
    "gpl-pkg": "GPL-3.0-only",
    dual: "MIT OR GPL-3.0-only",
    outer: "MIT",
    inner: "ISC",
    "pnpm-dep": "BSD-2-Clause",
    "web-only": "MIT",
    weird: "Custom Corp License",
    none: "",
  });
  expect(packages.map((pkg) => pkg.name)).not.toContain("my-lib");
  expect(packages.filter((pkg) => pkg.name === "pnpm-dep")).toHaveLength(1);
});

it("falls back to the license file's text, and says it did", async () => {
  const found = byName((await read(workspace(), { ecosystems: ["npm"] })).packages);
  expect(found["npm:no-field"]).toMatchObject({ license: "BSD-3-Clause", via: "text" });
  expect(found["npm:see-license"]).toMatchObject({ license: "MIT", via: "text" });
  expect(found["npm:mit-pkg"]).toMatchObject({ via: "metadata" });
  expect(found["npm:none"]).toMatchObject({ via: "none", file: "" });
  expect(found["npm:weird"]).toMatchObject({ via: "metadata" });
});

it("marks the packages the project asks for itself", async () => {
  const found = byName((await read(workspace(), { ecosystems: ["npm"] })).packages);
  expect(found["npm:mit-pkg"]?.direct).toBe(true);
  expect(found["npm:dual"]?.direct).toBe(true);
  expect(found["npm:inner"]?.direct).toBe(false);
});

it("reads Python metadata: expression, classifiers, license files, old egg-info", async () => {
  const { packages } = await read(workspace(), { ecosystems: ["python"] });
  const found = byName(packages);
  expect(found["python:requests"]).toMatchObject({
    license: "Apache-2.0",
    direct: true,
    version: "2.31.0",
  });
  // "BSD License" does not say which BSD, so the license file decides.
  expect(found["python:Flask"]).toMatchObject({ license: "BSD-3-Clause", via: "text" });
  expect(found["python:old_pkg"]?.license).toBe("GPL-2.0-or-later");
  expect(found["python:classy"]?.license).toBe("MIT OR Apache-2.0");
});

it("reads the crates of Cargo.lock from the registry, not the workspace's own crate", async () => {
  const { packages, notes } = await read(workspace(), { ecosystems: ["cargo"] });
  const found = byName(packages);
  expect(new Set(Object.keys(found))).toEqual(new Set(["cargo:gplcrate", "cargo:serde"]));
  expect(found["cargo:serde"]).toMatchObject({ license: "MIT OR Apache-2.0", direct: true });
  // license-file names the license file, whose text decides.
  expect(found["cargo:gplcrate"]).toMatchObject({ license: "GPL-3.0-only", via: "text" });
  expect(notes).toEqual([expect.stringContaining("1 crates in Cargo.lock are not downloaded")]);
});

it("reads Go modules of go.sum from the module cache, escaping capital letters", async () => {
  const { packages, notes } = await read(workspace(), { ecosystems: ["go"] });
  const found = byName(packages);
  expect(found["go:github.com/BurntSushi/toml"]).toMatchObject({
    license: "MIT",
    direct: true,
    version: "v1.3.2",
  });
  expect(found["go:golang.org/x/text"]).toMatchObject({ license: "BSD-3-Clause", direct: false });
  expect(notes).toEqual([expect.stringContaining("1 modules in go.sum are not downloaded")]);
});

it("the ecosystems setting chooses what is read", async () => {
  const box = workspace();
  const only = await read(box, { ecosystems: ["go"] });
  expect(new Set(only.packages.map((pkg) => pkg.ecosystem))).toEqual(new Set(["go"]));
  const all = await read(box);
  expect(new Set(all.packages.map((pkg) => pkg.ecosystem))).toEqual(
    new Set(["npm", "python", "cargo", "go"]),
  );
});

it("maxPackages stops the scan and says so", async () => {
  const box = workspace();
  for (let at = 0; at < 120; at++) {
    mkdirSync(`${box.root}/node_modules/gen-${at}`, { recursive: true });
    writeFileSync(
      `${box.root}/node_modules/gen-${at}/package.json`,
      JSON.stringify({ name: `gen-${at}`, version: "1.0.0", license: "MIT" }),
    );
  }
  const cut = await read(box, { ecosystems: ["npm"], maxPackages: 100 });
  expect(cut.truncated).toBe(true);
  expect(cut.packages.length).toBeLessThanOrEqual(100);
  expect(cut.notes.join("\n")).toContain("raise maxPackages");
  const whole = await read(box, { ecosystems: ["npm"], maxPackages: 1000 });
  expect(whole.truncated).toBe(false);
  expect(whole.packages.length).toBeGreaterThan(130);
});

it("excludeFolders skips a nested workspace", async () => {
  const box = workspace();
  const names = (await read(box, { ecosystems: ["npm"], excludeFolders: ["apps"] })).packages.map(
    (pkg) => pkg.name,
  );
  expect(names).not.toContain("web-only");
  expect(names).toContain("mit-pkg");
});

it("a workspace with nothing installed has no packages", async () => {
  const box = workspace();
  const empty = await scan(`${box.root}/gomod`, configuration({ ...caches(box) }), () => NOW);
  expect(empty.packages).toEqual([]);
});
