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

  it("repoMap computes each symbol's caller count once, not once per sort comparison", () => {
    // Eight symbols is enough that Array#toSorted runs well over eight
    // comparisons — a per-comparison implementation would call `callers()`
    // (and so `index.refs.filter`) more than eight times; the fixed
    // once-per-symbol precompute calls it exactly `defs.length` times.
    const source = Array.from(
      { length: 8 },
      (_, index) => `export function sym${index}() { return sym${(index + 1) % 8}(); }`,
    ).join("\n");
    const index = buildIndex(new Map([["a.ts", source]]), 1000);
    expect(index.defs).toHaveLength(8);

    let filterCalls = 0;
    const tracedRefs = new Proxy(index.refs, {
      get(target, prop, receiver): unknown {
        if (prop === "filter") filterCalls += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    repoMap({ ...index, refs: tracedRefs }, [], 1_000_000);
    expect(filterCalls).toBe(index.defs.length);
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
