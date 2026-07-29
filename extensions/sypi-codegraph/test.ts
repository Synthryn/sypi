import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sypiHome, projectSlug } from "../../core/paths.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness } from "../../test/harness.ts";
import {
  buildIndex,
  buildRepoMap,
  computeImpact,
  explore,
  findCallees,
  findCallers,
  findDeadSymbols,
  getNode,
  searchSymbols,
} from "./indexer.ts";
import extension, { autoIndexEnabled, clearIndexCache, readRepoFiles } from "./index.ts";

const USER_TS = `export function createUser(name: string) {
  return validate(name);
}
export function validate(name: string) {
  return name.length > 0;
}
`;

const APP_TS = `import { createUser } from "./user";
export class App {
  start() {
    createUser("alice");
  }
}
`;

function fixtureIndex(): ReturnType<typeof buildIndex> {
  const files = new Map<string, string>([
    ["src/user.ts", USER_TS],
    ["src/app.ts", APP_TS],
  ]);
  return buildIndex(files, 1000);
}

describe("sypi-codegraph indexer", () => {
  it("extracts functions, classes, and methods", () => {
    const index = fixtureIndex();
    const names = index.defs.map((d) => d.name).toSorted();
    expect(names).toContain("createUser");
    expect(names).toContain("validate");
    expect(names).toContain("App");
    expect(names).toContain("start");
    expect(getNode(index, "App")[0]?.kind).toBe("class");
    expect(getNode(index, "start")[0]?.kind).toBe("method");
  });

  it("finds callers with the enclosing symbol", () => {
    const index = fixtureIndex();
    const callers = findCallers(index, "validate");
    expect(callers).toHaveLength(1);
    expect(callers[0]?.enclosing).toBe("createUser");

    const userCallers = findCallers(index, "createUser");
    expect(userCallers[0]?.enclosing).toBe("start");
    // The definition line itself is never counted as a caller.
    expect(callers.some((c) => c.line === getNode(index, "validate")[0]?.line)).toBe(false);
  });

  it("finds callees within a definition span", () => {
    const index = fixtureIndex();
    expect(findCallees(index, "createUser")).toEqual(["validate"]);
  });

  it("computes transitive impact", () => {
    const index = fixtureIndex();
    const impacted = computeImpact(index, "validate", 3).map((n) => n.name);
    expect(impacted).toContain("createUser");
    expect(impacted).toContain("start");
  });

  it("explores a neighborhood and searches fuzzily", () => {
    const index = fixtureIndex();
    const n = explore(index, "createUser");
    expect(n.callees).toContain("validate");
    expect(n.callers.some((c) => c.enclosing === "start")).toBe(true);
    expect(searchSymbols(index, "creatusr", 5)[0]?.name).toBe("createUser");
  });

  it("ignores strings and comments when finding calls", () => {
    const index = buildIndex(
      new Map([["a.ts", 'function f() {}\n// f()\nconst s = "f()";\nf();\n']]),
      1,
    );
    // Only the real call on the last line counts.
    expect(findCallers(index, "f")).toHaveLength(1);
  });

  it("flags exported symbols with zero callers", () => {
    const files = new Map<string, string>([
      ["src/user.ts", USER_TS],
      ["src/app.ts", APP_TS],
      ["src/orphan.ts", "export function orphan() {\n  return 1;\n}\nfunction hidden() {}\n"],
    ]);
    const dead = findDeadSymbols(buildIndex(files, 1000)).map((d) => d.name);
    expect(dead).toContain("orphan"); // exported, never called
    expect(dead).not.toContain("createUser"); // called in app.ts
    expect(dead).not.toContain("validate"); // called in user.ts
    expect(dead).not.toContain("hidden"); // not exported → out of scope
  });

  it("builds a budget-bounded ranked repo map", () => {
    const index = fixtureIndex();
    const map = buildRepoMap(index, [], 1000);
    expect(map.count).toBeGreaterThan(0);
    expect(map.tokens).toBeLessThanOrEqual(1000);
    expect(map.text).toContain("src/user.ts");
    // A tight budget bounds the output; a huge one fits everything.
    const tiny = buildRepoMap(index, [], 5);
    expect(tiny.tokens).toBeLessThanOrEqual(5);
    expect(tiny.count).toBeLessThan(map.count);
  });
});

describe("sypi-codegraph tool", () => {
  let dir: string;

  afterEach(() => {
    clearIndexCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("walks a repo and answers structural queries", async () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-cg-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "user.ts"), USER_TS);
    writeFileSync(join(dir, "src", "app.ts"), APP_TS);
    writeFileSync(join(dir, "node_modules-should-skip.ts"), "export function ghost() {}\n");
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules", "dep.ts"), "export function ignored() {}\n");

    const files = readRepoFiles(dir);
    expect([...files.keys()].toSorted()).toEqual([
      "node_modules-should-skip.ts",
      "src/app.ts",
      "src/user.ts",
    ]);
    expect(files.has("node_modules/dep.ts")).toBe(false);

    const h = createHarness({ cwd: dir });
    await h.load(extension);

    const callers = await h.callTool("codegraph", { op: "callers", symbol: "validate" });
    expect(callers.content[0]?.text).toContain("src/user.ts");
    expect(callers.content[0]?.text).toContain("createUser");

    const search = await h.callTool("codegraph", { op: "search", query: "createUser" });
    expect(search.content[0]?.text).toContain("createUser");

    const status = await h.callTool("codegraph", { op: "status" });
    expect(status.content[0]?.text).toContain("symbols:");
    expect((status.details as { count: number }).count).toBeGreaterThan(0);
  });

  it("flags dead exports and builds a repo map on demand", async () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-cg-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "user.ts"), USER_TS);
    writeFileSync(join(dir, "src", "app.ts"), APP_TS);
    writeFileSync(join(dir, "src", "orphan.ts"), "export function orphan() {\n  return 1;\n}\n");

    const h = createHarness({ cwd: dir });
    await h.load(extension);

    const dead = await h.callTool("codegraph", { op: "dead-symbol" });
    expect(dead.content[0]?.text).toContain("orphan");
    expect((dead.details as { count: number }).count).toBeGreaterThan(0);

    const map = await h.callTool("codegraph", { op: "repo-map", budget: 1000 });
    expect(map.content[0]?.text).toContain("src/user.ts");
    expect((map.details as { count: number }).count).toBeGreaterThan(0);
  });

  it("errors when a symbol op is missing its symbol", async () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-cg-"));
    const h = createHarness({ cwd: dir });
    await h.load(extension);
    const bad = await h.callTool("codegraph", { op: "callers" });
    expect(bad.isError).toBe(true);
  });
});

describe("codegraph.autoIndex (profile-gated session_start build)", () => {
  let dir: string;

  afterEach(() => {
    clearIndexCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("autoIndexEnabled is false by default, or with no profile at all", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-cg-"));
    createHarness({ cwd: dir });
    expect(autoIndexEnabled(dir)).toBe(false);
  });

  it("autoIndexEnabled reads codegraph.autoIndex off the active profile, defensively", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-cg-"));
    createHarness({ cwd: dir });
    writeProfile({ name: "personal", codegraph: { autoIndex: true } });
    expect(autoIndexEnabled(dir)).toBe(true);
    // A present-but-wrong-shaped value is simply "off" — never a startup fault.
    writeProfile({ name: "personal", codegraph: { autoIndex: "yes" as unknown as boolean } });
    expect(autoIndexEnabled(dir)).toBe(false);
  });

  it("session_start builds the index in the background when autoIndex is on, never blocking the hook", async () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-cg-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "user.ts"), USER_TS);
    const h = createHarness({ cwd: dir });
    writeProfile({ name: "personal", codegraph: { autoIndex: true } });
    await h.load(extension);

    const snapshotPath = join(sypiHome(), "codegraph", `${projectSlug(dir)}.json`);
    expect(() => readFileSync(snapshotPath, "utf8")).toThrow(/ENOENT/); // not yet — deferred

    await h.emit("session_start", { type: "session_start", reason: "startup" });
    // Still deferred immediately after the hook resolves.
    expect(() => readFileSync(snapshotPath, "utf8")).toThrow(/ENOENT/);

    await new Promise((resolve) => setTimeout(resolve, 20));
    const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as { defs: unknown[] };
    expect(snapshot.defs.length).toBeGreaterThan(0);
  });

  it("session_start never writes an index when autoIndex is off", async () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-cg-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "user.ts"), USER_TS);
    const h = createHarness({ cwd: dir });
    await h.load(extension);

    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const snapshotPath = join(sypiHome(), "codegraph", `${projectSlug(dir)}.json`);
    expect(() => readFileSync(snapshotPath, "utf8")).toThrow(/ENOENT/);
  });
});
