import { afterEach, describe, expect, it } from "vitest";
import { interactionsOf } from "../src/panel.ts";
import { app, cleanup, flat, project, read } from "./helpers.ts";

afterEach(cleanup);

const files = () => ({
  "src/app.ts": "const a = add(1, 2);\nfunction add(a, b) {}\nadd(3);\n",
  "src/util.ts": "export const ADD = 1;\n",
  "notes.md": "no hits\n",
});
const labels = (view: ReturnType<typeof app>) => view.buttons().map((b) => b.label);
const ids = (view: ReturnType<typeof app>) => view.buttons().map((b) => b.nodeId);

describe("the /grep panel", () => {
  it("shows a table per file with the match highlighted, and the counts", async () => {
    const view = app(project(files()));
    await view.command("add");
    expect(view.groups().map((g) => g.label)).toEqual([
      "src/app.ts · 3 matches",
      "src/util.ts · 1 match",
    ]);
    expect(view.tables()[0]?.rows).toEqual([
      ["1", "const a = «add»(1, 2);"],
      ["2", "function «add»(a, b) {}"],
      ["3", "«add»(3);"],
    ]);
    expect(JSON.stringify(view.panel())).toContain("4 matches");
    expect(JSON.stringify(view.panel())).toContain("2 files");
  });

  it("typing a new search replaces the results; nothing found says so", async () => {
    const view = app(project(files()));
    await view.command("add");
    await view.type("query", "export");
    expect(view.groups().map((g) => g.label)).toEqual(["src/util.ts · 1 match"]);
    await view.type("query", "zzz");
    expect(view.texts()).toContain("No match in 3 files.");
    await view.type("query", "(");
    await view.press("toggle:regex");
    expect(view.texts()[0]).toMatch(/Not a valid regular expression/u);
  });

  it("the toggles show their state and change the result", async () => {
    const view = app(project(files()));
    await view.command("ADD");
    expect(labels(view).slice(0, 3)).toEqual(["Regex: off", "Match case: off", "Whole word: off"]);
    await view.press("toggle:case");
    expect(labels(view)[1]).toBe("Match case: on");
    expect(view.groups().map((g) => g.label)).toEqual(["src/util.ts · 1 match"]);
    await view.press("toggle:case");
    await view.press("toggle:word");
    await view.type("query", "ad");
    expect(view.texts()).toContain("No match in 3 files.");
    await view.press("toggle:word");
    await view.press("toggle:regex");
    await view.type("query", "^ad+");
    expect(view.groups()).toHaveLength(1);
  });

  it("include and exclude globs narrow the search", async () => {
    const view = app(project(files()));
    await view.command("add");
    await view.type("include", "util.ts");
    expect(view.groups().map((g) => g.label)).toEqual(["src/util.ts · 1 match"]);
    await view.type("include", "");
    await view.type("exclude", "util.ts");
    expect(view.groups().map((g) => g.label)).toEqual(["src/app.ts · 3 matches"]);
  });

  it("choosing a line opens the file there in the editor", async () => {
    const view = app(project(files()));
    await view.command("add");
    expect(flat(view.panel()).find((n) => n.nodeId === "open:0")).toMatchObject({
      kind: "choice",
      options: [{ id: "1" }, { id: "2" }, { id: "3" }],
      selectedId: null,
    });
    await view.pick("open:0", "2");
    expect(view.opens()).toEqual([expect.objectContaining({ path: "src/app.ts", line: 2 })]);
    expect(view.texts()[0]).toBe("Opened src/app.ts:2 in the editor.");
    await view.pick("open:0", "9");
    expect(view.opens()).toHaveLength(1);
    expect(view.texts()[0]).toBe("That file moved: search again.");
  });

  it("the include and exclude fields show on request, or when one holds a glob", async () => {
    const view = app(project(files()));
    await view.command("add");
    const fields = () =>
      flat(view.panel())
        .filter((n) => n.kind === "input")
        .map((n) => n.nodeId);
    expect(fields()).toEqual(["query"]);
    await view.press("toggle:filters");
    expect(fields()).toEqual(["query", "include", "exclude"]);
    expect(labels(view)).toContain("Filters: on");
    await view.press("toggle:filters");
    await view.type("exclude", "util.ts");
    expect(fields()).toEqual(["query", "include", "exclude"]);
    const open = app(project(files()), { engine: "builtin", filtersOpen: true });
    await open.command("add");
    expect(flat(open.panel()).some((n) => n.nodeId === "include")).toBe(true);
  });

  it("pages through the files", async () => {
    const many = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}.txt`, "needle\n"]));
    const view = app(project(many), { engine: "builtin", filesShown: 2 });
    await view.command("needle");
    expect(view.texts()).toContain("Files 1-2 of 5");
    expect(ids(view)).toContain("next");
    expect(ids(view)).not.toContain("prev");
    await view.press("next");
    await view.press("next");
    expect(view.texts()).toContain("Files 5-5 of 5");
    expect(view.groups().map((g) => g.label)).toEqual(["f4.txt · 1 match"]);
    expect(ids(view)).not.toContain("next");
    await view.press("prev");
    expect(view.texts()).toContain("Files 3-4 of 5");
  });

  it("says when the search stopped early", async () => {
    const view = app(project({ "a.txt": "x\n".repeat(30) }), { engine: "builtin", maxMatches: 10 });
    await view.command("x");
    expect(view.texts()).toContain("Stopped early: the first 10 matches are shown.");
  });

  it("refuses when turned off", async () => {
    const view = app(project(files()), { enabled: false });
    await expect(view.command("add")).rejects.toThrow(/turned off/u);
    await expect(view.tool({ query: "add" })).rejects.toThrow(/turned off/u);
  });
});

describe("replace", () => {
  it("shows a diff per file and writes only the selected files after approval", async () => {
    const root = project(files());
    const view = app(root);
    await view.command("add");
    await view.press("toggle:replace");
    await view.type("replace", "plus");
    expect(view.diffs().map((d) => d.label)).toEqual(["src/app.ts", "src/util.ts"]);
    expect(view.diffs()[0]?.text).toBe(
      [
        "@@ -1,3 +1,3 @@",
        "-const a = add(1, 2);",
        "+const a = plus(1, 2);",
        "-function add(a, b) {}",
        "+function plus(a, b) {}",
        "-add(3);",
        "+plus(3);",
      ].join("\n"),
    );
    expect(labels(view)).toContain("Replace in selected files (2)");
    await view.press("pick:1");
    expect(labels(view)).toContain("Skipped");
    await view.press("apply");
    expect(read(root, "src/app.ts")).toBe(
      "const a = plus(1, 2);\nfunction plus(a, b) {}\nplus(3);\n",
    );
    expect(read(root, "src/util.ts")).toBe("export const ADD = 1;\n");
    expect(view.writes()).toHaveLength(1);
    expect(view.texts()[0]).toBe("Replaced 3 matches in 1 file.");
    expect(view.groups().map((g) => g.label)).toContain("src/util.ts · 1 match");
  });

  it("a regular expression replacement expands groups in the preview and the file", async () => {
    const root = project({ "a.txt": "name: Ada\nname: Bob\n" });
    const view = app(root);
    await view.command();
    await view.press("toggle:regex");
    await view.press("toggle:replace");
    await view.type("query", "name: (\\w+)");
    await view.type("replace", "$1 is the name");
    expect(view.diffs()[0]?.text).toContain("+Ada is the name");
    await view.press("apply");
    expect(read(root, "a.txt")).toBe("Ada is the name\nBob is the name\n");
  });

  it("a person who refuses a diff leaves that file as it was", async () => {
    const root = project({ "a.txt": "x\n", "b.txt": "x\n" });
    const view = app(root, { engine: "builtin" }, { deny: "a.txt" });
    await view.command("x");
    await view.press("toggle:replace");
    await view.type("replace", "y");
    await view.press("apply");
    expect(read(root, "a.txt")).toBe("x\n");
    expect(read(root, "b.txt")).toBe("x\n");
    expect(view.texts()[0]).toMatch(
      /Nothing was written\. a\.txt was not written \(workspace\.write: denied/u,
    );
  });

  it("the approvals setting decides whether a refusal stops the other files", async () => {
    const root = project({ "a.txt": "x\n", "b.txt": "x\n" });
    const view = app(root, { engine: "builtin", approvals: "batch" }, { deny: "a.txt" });
    await view.command("x");
    await view.press("toggle:replace");
    await view.type("replace", "y");
    await view.press("apply");
    expect(read(root, "b.txt")).toBe("y\n");
  });

  it("replace with nothing selected or nothing typed to find writes nothing", async () => {
    const root = project({ "a.txt": "x\n" });
    const view = app(root);
    await view.press("apply");
    expect(view.texts()[0]).toBe("Turn Replace on and search first.");
    await view.command("x");
    await view.press("toggle:replace");
    await view.press("pick:0");
    expect(ids(view)).not.toContain("apply");
    expect(view.writes()).toHaveLength(0);
  });

  it("an editor that cannot draw diffs gets the diff as text", async () => {
    const view = app(project(files()), { engine: "builtin", replaceOpen: true }, { diff: false });
    await view.command("add");
    expect(view.diffs()).toHaveLength(0);
    expect(view.texts().some((t) => t.startsWith("@@ -1,3 +1,3 @@"))).toBe(true);
    expect(interactionsOf(view.panel())).not.toContain("diff");
  });
});

describe("settings change the panel", () => {
  it("labels, highlight marks and the replace default", async () => {
    const view = app(project(files()), {
      engine: "builtin",
      regexLabel: "RE",
      onText: "yes",
      offText: "no",
      highlightOpen: "[",
      highlightClose: "]",
      applyLabel: "Go",
      replaceOpen: true,
      includedText: "Take",
    });
    await view.command("add");
    expect(labels(view)[0]).toBe("RE: no");
    expect(labels(view)).toEqual(expect.arrayContaining(["Replace: yes", "Go (2)", "Take"]));
    expect(view.tables()[0]?.rows[0]?.[1]).toBe("const a = [add](1, 2);");
  });

  it("linesShown and previewChars limit what a file shows", async () => {
    const long = `${"w".repeat(80)} needle ${"v".repeat(80)}\n`;
    const view = app(project({ "a.txt": long.repeat(4) }), {
      engine: "builtin",
      linesShown: 2,
      previewChars: 40,
    });
    await view.command("needle");
    const [table] = view.tables();
    expect(table?.rows).toHaveLength(2);
    expect(table?.rows[0]?.[1]).toMatch(/^…w{23} «needle» v{9}…$/u);
    expect(view.texts()).toContain("2 more matches");
  });

  it("defaultRegex and defaultCase start the toggles on", async () => {
    const view = app(project(files()), {
      engine: "builtin",
      defaultRegex: true,
      defaultCase: true,
    });
    await view.command("ADD|add");
    expect(labels(view).slice(0, 2)).toEqual(["Regex: on", "Match case: on"]);
  });

  it("a changed setting applies to the next search", async () => {
    const view = app(project(files()));
    await view.command("add");
    expect(view.groups()).toHaveLength(2);
    view.nextConfig({ engine: "builtin", ignore: ["util.ts"] });
    await view.command("add");
    expect(view.groups().map((g) => g.label)).toEqual(["src/app.ts · 3 matches"]);
  });
});

describe("the frame", () => {
  it("stays inside the host's limits with many files, long lines and big diffs", async () => {
    const line = `${"abc ".repeat(20)}needle${" def".repeat(20)}\n`;
    const many = Object.fromEntries(
      Array.from({ length: 15 }, (_, i) => [`dir${i}/file${i}.txt`, line.repeat(300)]),
    );
    const view = app(project(many), {
      engine: "builtin",
      filesShown: 15,
      maxMatches: 10000,
      linesShown: 10,
      previewChars: 300,
      diffKiB: 24,
      replaceOpen: true,
    });
    await view.command("needle");
    await view.type("replace", "pin");
    const nodes = flat(view.panel());
    expect(Buffer.byteLength(view.frame())).toBeLessThan(65536);
    expect(nodes.length + 1).toBeLessThanOrEqual(128);
    expect(new Set(nodes.map((n) => n.nodeId)).size).toBe(nodes.length);
    expect(view.diffs()).toHaveLength(15);
    for (const table of view.tables())
      expect(Buffer.byteLength(JSON.stringify(table.rows))).toBeLessThan(16384);
  });
});
