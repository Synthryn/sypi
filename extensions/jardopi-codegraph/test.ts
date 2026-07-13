import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import {
  buildIndex,
  computeImpact,
  explore,
  findCallees,
  findCallers,
  getNode,
  searchSymbols,
} from "./indexer.ts";
import extension, { clearIndexCache, readRepoFiles } from "./index.ts";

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

describe("jardopi-codegraph indexer", () => {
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
});

describe("jardopi-codegraph tool", () => {
  let dir: string;

  afterEach(() => {
    clearIndexCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("walks a repo and answers structural queries", async () => {
    dir = mkdtempSync(join(tmpdir(), "jardopi-cg-"));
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

  it("errors when a symbol op is missing its symbol", async () => {
    dir = mkdtempSync(join(tmpdir(), "jardopi-cg-"));
    const h = createHarness({ cwd: dir });
    await h.load(extension);
    const bad = await h.callTool("codegraph", { op: "callers" });
    expect(bad.isError).toBe(true);
  });
});
