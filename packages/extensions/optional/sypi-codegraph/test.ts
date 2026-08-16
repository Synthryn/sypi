import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import codegraph, {
  buildIndex,
  clearIndexCache,
  getIndex,
  repoMap,
  searchSymbols,
} from "./index.js";

const USER_SOURCE = `export function createUser(name: string) {
  return validate(name);
}
export function validate(name: string) {
  return name.length > 0;
}
`;

const APP_SOURCE = `import { createUser } from "./user";
export class App {
  start() {
    createUser("alice");
  }
}
`;

const directories: string[] = [];
const originalState = process.env["SYPI_CODING_AGENT_DIR"];

afterEach(() => {
  clearIndexCache();
  if (originalState === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = originalState;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

describe("sypi-codegraph", () => {
  it("indexes definitions and fuzzy symbol queries", () => {
    const index = buildIndex(
      new Map([
        ["src/user.ts", USER_SOURCE],
        ["src/app.ts", APP_SOURCE],
      ]),
      1000,
    );

    expect(index.defs.map((definition) => definition.name)).toContain("createUser");
    expect(searchSymbols(index, "creatusr", 5)[0]?.name).toBe("createUser");
  });

  it("uses public project state and shared harness for tool queries", async () => {
    const project = temporaryDirectory("sypi-codegraph-project-");
    mkdirSync(join(project, "src"));
    writeFileSync(join(project, "src", "user.ts"), USER_SOURCE);
    writeFileSync(join(project, "src", "app.ts"), APP_SOURCE);
    mkdirSync(join(project, "node_modules"));
    writeFileSync(join(project, "node_modules", "ignored.ts"), "export function ignored() {}\n");

    const harness = createHarness({ cwd: project });
    await harness.load(codegraph);
    const callers = await harness.callTool("codegraph", { op: "callers", symbol: "validate" });
    const map = await harness.callTool("codegraph", { op: "repo-map", budget: 1000 });

    expect(callers.content[0]?.text).toContain("createUser");
    expect(map.content[0]?.text).toContain("src/user.ts");
    const index = getIndex(project, 1000, true);
    const snapshot = join(
      harness.home,
      "codegraph",
      readdirSync(join(harness.home, "codegraph"))[0] ?? "",
      "index.json",
    );
    expect(readFileSync(snapshot, "utf8")).toContain("createUser");
    expect(index.files).not.toContain("node_modules/ignored.ts");
    harness.cleanup();
  });

  it("surfaces when bounded scanning omits a source file", async () => {
    const project = temporaryDirectory("sypi-codegraph-partial-");
    mkdirSync(join(project, "src"));
    writeFileSync(join(project, "src", "small.ts"), "export function visible() {}\n");
    writeFileSync(join(project, "src", "large.ts"), "x".repeat(512 * 1024 + 1));

    const harness = createHarness({ cwd: project });
    await harness.load(codegraph);
    const status = await harness.callTool("codegraph", { op: "status" });

    expect(status.content[0]?.text).toContain("codegraph: partial index");
    expect(status.details).toMatchObject({ partial: true });
    harness.cleanup();
  });

  it("staleness check is stat-only: an unreadable-but-unchanged file still hits the cache", () => {
    const project = temporaryDirectory("sypi-codegraph-stale-");
    mkdirSync(join(project, "src"));
    const filePath = join(project, "src", "user.ts");
    writeFileSync(filePath, USER_SOURCE);

    // builtAt must be at or after the file's real on-disk mtime, or every
    // query looks stale regardless of this fix and the cache hit below never
    // happens — writeFileSync stamps the real wall clock, not this test's index.
    const builtAt = Date.now() + 10_000;
    const first = getIndex(project, builtAt, false);
    expect(first.defs.map((definition) => definition.name)).toContain("createUser");

    // Simulate a transient permission hiccup: the file is unchanged, just
    // momentarily unreadable. A staleness check that (incorrectly) needs to
    // re-read every file's content to confirm nothing changed would fail to
    // read this one, treat it as missing, and force a rebuild that silently
    // drops its symbols; a stat-only check is unaffected by read permission.
    chmodSync(filePath, 0o000);
    try {
      const second = getIndex(project, builtAt + 1000, false);
      expect(second).toBe(first); // cache hit: no rebuild was triggered
    } finally {
      chmodSync(filePath, 0o644);
    }
  });

  it("re-extracts changed files without reading unchanged files", () => {
    const project = temporaryDirectory("sypi-codegraph-incremental-");
    mkdirSync(join(project, "src"));
    const stablePath = join(project, "src", "stable.ts");
    const changedPath = join(project, "src", "changed.ts");
    writeFileSync(stablePath, "export function stable() {}\n");
    writeFileSync(changedPath, "export function before() {}\n");

    const first = getIndex(project, Date.now() + 10_000, false);
    writeFileSync(changedPath, "export function after() {}\n");
    chmodSync(stablePath, 0o000);
    try {
      const second = getIndex(project, first.builtAt + 1000, false);
      expect(second.defs.map((definition) => definition.name)).toEqual(
        expect.arrayContaining(["stable", "after"]),
      );
      expect(second.defs.map((definition) => definition.name)).not.toContain("before");
    } finally {
      chmodSync(stablePath, 0o644);
    }
  });

  it("repoMap builds reference lookups once and reuses them across queries", () => {
    const source = Array.from(
      { length: 8 },
      (_, index) => `export function sym${index}() { return sym${(index + 1) % 8}(); }`,
    ).join("\n");
    const index = buildIndex(new Map([["a.ts", source]]), 1000);
    expect(index.defs).toHaveLength(8);

    let iterations = 0;
    const tracedRefs = new Proxy(index.refs, {
      get(target, prop, receiver): unknown {
        if (prop === Symbol.iterator) iterations += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const tracedIndex = { ...index, refs: tracedRefs };
    repoMap(tracedIndex, [], 1_000_000);
    repoMap(tracedIndex, [], 1_000_000);
    expect(iterations).toBe(1);
  });

  it("bounds relationship output with the requested token budget", async () => {
    const project = temporaryDirectory("sypi-codegraph-budget-");
    mkdirSync(join(project, "src"));
    const callers = Array.from(
      { length: 30 },
      (_, index) => `export function caller${index}() { target(); }`,
    ).join("\n");
    writeFileSync(join(project, "src", "calls.ts"), `export function target() {}\n${callers}\n`);

    const harness = createHarness({ cwd: project });
    await harness.load(codegraph);
    const output = await harness.callTool("codegraph", {
      op: "callers",
      symbol: "target",
      budget: 20,
    });

    expect(output.content[0]?.text).toContain("... truncated; raise budget to see more");
    harness.cleanup();
  });

  it("keeps declaration extraction behavior across every supported definition kind", () => {
    const source = [
      "export interface Shape {}",
      "export type Name = string;",
      "export const enum Mode { On }",
      "export abstract class Base {}",
      "export async function load() {}",
      "export const arrow = async () => {};",
      "export const expression = function () {};",
      "export const value = 1;",
      "export let mutable = 1;",
      "class Methods {",
      "  protected async run() {}",
      "}",
    ].join("\n");
    const index = buildIndex(new Map([["definitions.ts", source]]), 1000);
    expect(index.defs.map(({ kind, name }) => `${kind}:${name}`)).toEqual([
      "interface:Shape",
      "type:Name",
      "enum:Mode",
      "class:Base",
      "function:load",
      "function:arrow",
      "function:expression",
      "const:value",
      "variable:mutable",
      "class:Methods",
      "method:run",
    ]);
  });

  it("builds only after enabled session start", async () => {
    const project = temporaryDirectory("sypi-codegraph-project-");
    mkdirSync(join(project, "src"));
    writeFileSync(join(project, "src", "user.ts"), USER_SOURCE);

    const harness = createHarness({ cwd: project });
    harness.scopedSettings.set("codegraph", { autoIndex: true });
    await harness.load(codegraph);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(getIndex(project, 1000, false).defs).not.toHaveLength(0);
    harness.cleanup();
  });
});
