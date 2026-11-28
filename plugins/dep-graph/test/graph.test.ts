import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { busiest, cycles, dependents, find, focus, orphans, Scanner } from "../src/graph.ts";
import { cleanup, workspace } from "./helpers.ts";

afterEach(cleanup);
const config = configuration(null);

/**
 *   app -> core -> util        core <-> store (a cycle)
 *   app -> cli  -> util        loop1 -> loop2 -> loop3 -> loop1
 *   lone (nothing imports it)  main.ts is an entry point
 */
const REPO = {
  "src/main.ts": 'import "./app";\n',
  "src/app.ts": 'import "./core";\nimport "./cli";\n',
  "src/core.ts": 'import "./util";\nimport "./store";\n',
  "src/store.ts": 'import "./core";\n',
  "src/cli.ts": 'import "./util";\n',
  "src/util.ts": "export {};\n",
  "src/lone.ts": "export {};\n",
  "src/loop1.ts": 'import "./loop2";\n',
  "src/loop2.ts": 'import "./loop3";\n',
  "src/loop3.ts": 'import "./loop1";\n',
};

function deps() {
  const box = workspace(REPO);
  const scanner = new Scanner(box.dir);
  return { box, scanner, graph: scanner.scan(config) };
}

describe("the graph", () => {
  it("follows imports out and importers in, by level", () => {
    const { graph } = deps();
    const around = focus(graph, "src/core.ts", "both", 2);
    expect(Object.fromEntries(around.level)).toEqual({
      "src/core.ts": 0,
      "src/util.ts": 1,
      // store is both an import and an importer of core: the imports side wins a tie.
      "src/store.ts": 1,
      "src/app.ts": -1,
      "src/main.ts": -2,
    });
    expect(around.edges).toContainEqual(["src/store.ts", "src/core.ts"]);
    expect(Object.fromEntries(focus(graph, "src/core.ts", "out", 1).level)).toEqual({
      "src/core.ts": 0,
      "src/util.ts": 1,
      "src/store.ts": 1,
    });
  });

  it("lists what breaks if a file changes: every importer, through others too", () => {
    const { graph } = deps();
    expect(Object.fromEntries(dependents(graph, "src/util.ts", 6))).toEqual({
      "src/core.ts": 1,
      "src/cli.ts": 1,
      "src/app.ts": 2,
      "src/store.ts": 2,
      "src/main.ts": 3,
    });
    expect(dependents(graph, "src/util.ts", 1).size).toBe(2);
  });

  it("finds each import cycle once, as a loop back to where it started", () => {
    const { graph } = deps();
    const found = cycles(graph);
    // The biggest group first.
    expect(found.cycles.map((cycle) => cycle.path)).toEqual([
      ["src/loop1.ts", "src/loop2.ts", "src/loop3.ts", "src/loop1.ts"],
      ["src/core.ts", "src/store.ts", "src/core.ts"],
    ]);
    expect(found.members.has("src/util.ts")).toBe(false);
  });

  it("ranks the most imported files and lists files nothing imports, without entry points", () => {
    const { graph } = deps();
    expect(busiest(graph, 3)).toEqual([
      { file: "src/core.ts", in: 2, out: 2 },
      { file: "src/util.ts", in: 2, out: 0 },
      { file: "src/app.ts", in: 1, out: 2 },
    ]);
    expect(orphans(graph, config.entryPoints)).toEqual(["src/lone.ts"]);
    expect(orphans(graph, [])).toEqual(["src/lone.ts", "src/main.ts"]);
  });

  it("names a file by the end of its path when that is unique", () => {
    const { graph } = deps();
    expect(find(graph, "util.ts").file).toBe("src/util.ts");
    expect(find(graph, "./src/app.ts").file).toBe("src/app.ts");
    expect(find(graph, "loop").candidates).toHaveLength(3);
  });

  it("reads a changed file again but not an unchanged one", () => {
    const { box, scanner, graph } = deps();
    expect(graph.edges).toBe(10);
    const file = join(box.dir, "src/lone.ts");
    writeFileSync(file, 'import "./util";\n');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(scanner.scan(config).edges).toBe(11);
  });

  it("survives a long import chain", () => {
    const files: Record<string, string> = {};
    for (let at = 0; at < 3000; at += 1) files[`c/f${at}.ts`] = `import "./f${at + 1}";\n`;
    files["c/f3000.ts"] = 'import "./f0";\n';
    const box = workspace(files);
    const found = cycles(new Scanner(box.dir).scan(config));
    expect(found.cycles[0]?.size).toBe(3001);
  });
});
