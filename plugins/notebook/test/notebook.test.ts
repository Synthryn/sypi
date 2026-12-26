import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { configuration, DEFAULTS } from "../src/config.ts";
import { runTool } from "../src/tools.ts";
import { sample, scratch, write } from "./fixture.ts";

const workspace = scratch("unit");
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

type Result = Record<string, ReturnType<typeof JSON.parse>>;
const call = (tool: string, input: PluginHostJson, settings: unknown = null): Result =>
  runTool(workspace, tool, input, configuration(settings));
const read = (path: string, extra: Record<string, PluginHostJson> = {}, settings: unknown = null) =>
  call("notebook.read", { path, ...extra }, settings);
const saved = (path: string) => JSON.parse(readFileSync(join(workspace, path), "utf8"));

describe("notebook.read", () => {
  it("lists every cell with its type, source and a summary of its outputs", () => {
    write(workspace, "a.ipynb");
    const result = read("a.ipynb");
    expect(result).toMatchObject({
      type: "notebook",
      ok: true,
      count: 4,
      language: "python",
      nbformat: "4.5",
    });
    expect(result["cells"].map((c: Result) => [c["index"], c["id"], c["kind"]])).toEqual([
      [0, "intro", "markdown"],
      [1, "load", "code"],
      [2, "plot", "code"],
      [3, "raw", "raw"],
    ]);
    const [intro, load, plot] = result["cells"];
    expect(intro).toMatchObject({ source: "# Title\ntext", language: "markdown" });
    expect(load).toMatchObject({ executionCount: 1, language: "python", images: 0 });
    expect(load["source"]).toBe("import pandas as pd\ndf = pd.DataFrame({'a': [1]})\ndf");
    expect(load["outputs"]).toEqual([
      { kind: "stream", text: "loaded\n3 rows" },
      { kind: "result", text: "   a  b\n0  1  2" },
    ]);
    // Terminal colours are stripped from the error and the picture is listed separately.
    expect(plot["outputs"].map((o: Result) => o["kind"])).toEqual(["display", "error"]);
    expect(plot["outputs"][1]["text"]).toBe("---------\nValueError: bad value");
    expect(plot["images"]).toBe(1);
    expect(result["revision"]).toMatch(/^sha256:[0-9a-f]{16}$/u);
  });

  it("saves output pictures in the workspace and lists them in paths, once", () => {
    write(workspace, "pics/b.ipynb");
    const first = read("pics/b.ipynb");
    expect(first["paths"]).toHaveLength(1);
    const path = first["paths"][0];
    expect(path).toMatch(/^\.sypi\/notebook\/b-c2-o00-[0-9a-f]{8}\.png$/u);
    expect(readFileSync(join(workspace, path)).subarray(1, 4).toString()).toBe("PNG");
    expect(read("pics/b.ipynb")["paths"]).toEqual([path]);
  });

  it("pages through cells and says where to continue", () => {
    write(workspace, "c.ipynb");
    const page = read("c.ipynb", { start: 1, limit: 2 });
    expect(page["cells"].map((c: Result) => c["index"])).toEqual([1, 2]);
    expect(page).toMatchObject({ truncated: true, start: 1 });
    expect(page["summary"]).toContain("Showing cells 1-2 of 4; read again with start 3");
    expect(read("c.ipynb", { id: "plot" })["cells"].map((c: Result) => c["index"])).toEqual([2]);
    expect(read("c.ipynb", { start: 9 })["summary"]).toContain("No cells from 9");
  });

  it("follows the package settings: cell count, text limits, outputs and pictures", () => {
    write(workspace, "d.ipynb");
    expect(read("d.ipynb", {}, { maxCells: 2 })["cells"]).toHaveLength(2);
    expect(read("d.ipynb", {}, { maxSourceChars: 100 })["cells"][1]["sourceTruncated"]).toBe(false);
    write(workspace, "long.ipynb", {
      ...sample(),
      cells: [
        {
          cell_type: "code",
          metadata: {},
          outputs: [],
          source: "x".repeat(500),
          execution_count: null,
          id: "x",
        },
      ],
    });
    const clipped = read("long.ipynb", {}, { maxSourceChars: 100 })["cells"][0];
    expect(clipped["source"]).toHaveLength(100);
    expect(clipped["sourceTruncated"]).toBe(true);
    expect(read("d.ipynb", {}, { includeOutputs: false })["cells"][1]["outputs"]).toEqual([]);
    expect(read("d.ipynb", {}, { maxImages: 0 })["paths"]).toEqual([]);
    expect(read("d.ipynb", {}, { maxImages: 0 })["summary"]).toContain("skipped");
    expect(read("d.ipynb", {}, { maxOutputChars: 5 })["cells"][1]["outputs"][0]["text"]).toBe(
      "load…",
    );
    write(workspace, "e.ipynb");
    read("e.ipynb", {}, { outputDirectory: "figs/here" });
    expect(existsSync(join(workspace, "figs/here"))).toBe(true);
  });

  it("stays inside one host frame however long the notebook is", () => {
    const big = sample();
    big.cells = Array.from({ length: 200 }, (_, n) => ({
      cell_type: "code",
      execution_count: n,
      id: `c${n}`,
      metadata: {},
      outputs: [],
      source: "y".repeat(3000),
    }));
    write(workspace, "big.ipynb", big);
    const result = read("big.ipynb", { limit: 200 }, { maxCells: 200 });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(56000);
    expect(result["truncated"]).toBe(true);
    expect(result["summary"]).toMatch(/read again with start \d+/u);
  });

  it("refuses what is not a notebook inside the workspace", () => {
    writeFileSync(join(workspace, "no.ipynb"), "{}");
    writeFileSync(join(workspace, "plain.txt"), "x");
    const outside = scratch("outside");
    write(outside, "o.ipynb");
    symlinkSync(join(outside, "o.ipynb"), join(workspace, "link.ipynb"));
    for (const [path, why] of [
      ["no.ipynb", "not an nbformat 4"],
      ["plain.txt", "must be a .ipynb"],
      ["missing.ipynb", "No such file"],
      ["link.ipynb", "inside the workspace"],
      ["../x.ipynb", "No such file"],
    ] as const) {
      expect(read(path), path).toMatchObject({ ok: false, refused: true });
      expect(read(path)["summary"], path).toContain(why);
    }
    rmSync(outside, { recursive: true, force: true });
  });
});

describe("notebook.edit", () => {
  const edit = (path: string, input: Record<string, PluginHostJson>, settings: unknown = null) => {
    const revision = read(path)["revision"];
    return call("notebook.edit", { path, expectedRevision: revision, ...input }, settings);
  };

  it("replaces a cell's source and keeps everything else as the file had it", () => {
    const before = write(workspace, "r.ipynb");
    const result = edit("r.ipynb", {
      action: "replace",
      index: 1,
      oldText: "import pandas as pd\ndf = pd.DataFrame({'a': [1]})\ndf",
      newText: "import pandas as pd\ndf = 1\ndf",
    });
    expect(result).toMatchObject({ ok: true, action: "replace", index: 1, id: "load" });
    expect(result["text"]).toContain("-df = pd.DataFrame({'a': [1]})\n+df = 1");
    const after = saved("r.ipynb");
    const original = JSON.parse(before);
    // The edited cell has the new source and no stale outputs; every other byte of meaning is the same.
    expect(after.cells[1]).toEqual({
      cell_type: "code",
      execution_count: null,
      id: "load",
      metadata: { collapsed: true },
      outputs: [],
      source: ["import pandas as pd\n", "df = 1\n", "df"],
    });
    original.cells[1] = after.cells[1];
    expect(after).toEqual(original);
    expect(readFileSync(join(workspace, "r.ipynb"), "utf8")).toBe(
      `${JSON.stringify(after, null, 1)}\n`,
    );
    expect(result["revision"]).toBe(read("r.ipynb")["revision"]);
  });

  it("keeps outputs when the setting says so, and clears them when a cell stops being code", () => {
    write(workspace, "k.ipynb");
    edit(
      "k.ipynb",
      {
        action: "replace",
        id: "load",
        oldText: "import pandas as pd\ndf = pd.DataFrame({'a': [1]})\ndf",
        newText: "df",
      },
      { clearOutputsOnEdit: false },
    );
    expect(saved("k.ipynb").cells[1]).toMatchObject({ execution_count: 1, source: ["df"] });
    expect(saved("k.ipynb").cells[1].outputs).toHaveLength(2);
    edit("k.ipynb", {
      action: "replace",
      id: "load",
      oldText: "df",
      newText: "## notes",
      cellType: "markdown",
    });
    const cell = saved("k.ipynb").cells[1];
    expect(cell.cell_type).toBe("markdown");
    expect("outputs" in cell || "execution_count" in cell).toBe(false);
  });

  it("inserts after an id or at an index, with an id only when the notebook has them", () => {
    write(workspace, "i.ipynb");
    edit("i.ipynb", { action: "insert", id: "intro", newText: "print(1)\nprint(2)" });
    const cells = saved("i.ipynb").cells;
    expect(cells.map((c: Result) => c["id"]).slice(2)).toEqual(["load", "plot", "raw"]);
    expect(cells[1]).toMatchObject({
      cell_type: "code",
      execution_count: null,
      metadata: {},
      outputs: [],
      source: ["print(1)\n", "print(2)"],
    });
    expect(cells[1].id).toMatch(/^[0-9a-f]{8}$/u);
    edit("i.ipynb", { action: "insert", index: 5, newText: "end", cellType: "markdown" });
    expect(saved("i.ipynb").cells.at(-1)).toMatchObject({ cell_type: "markdown", source: ["end"] });
    write(workspace, "old.ipynb", sample(2));
    edit("old.ipynb", { action: "insert", index: 0, newText: "first" });
    expect("id" in saved("old.ipynb").cells[0]).toBe(false);
  });

  it("deletes a cell by index", () => {
    write(workspace, "x.ipynb");
    const result = edit("x.ipynb", { action: "delete", index: 3, oldText: "raw text" });
    expect(result).toMatchObject({ ok: true, action: "delete" });
    expect(result["text"]).toContain("-raw text");
    expect(saved("x.ipynb").cells.map((c: Result) => c["id"])).toEqual(["intro", "load", "plot"]);
  });

  it("refuses a stale revision, a wrong oldText and unclear targets, changing nothing", () => {
    const before = write(workspace, "s.ipynb");
    const revision = read("s.ipynb")["revision"];
    const refused = (input: Record<string, PluginHostJson>, why: string) => {
      const result = call("notebook.edit", {
        path: "s.ipynb",
        expectedRevision: revision,
        ...input,
      });
      expect(result, why).toMatchObject({ ok: false, refused: true });
      expect(result["summary"], why).toContain(why);
    };
    refused(
      { action: "replace", index: 0, oldText: "# Title\nother", newText: "x" },
      "not the current source of cell 0",
    );
    refused({ action: "replace", index: 0, newText: "x" }, "not the current source");
    refused(
      { action: "replace", index: 0, id: "intro", oldText: "# Title\ntext", newText: "x" },
      "exactly one of index or id",
    );
    refused({ action: "replace", id: "nope", oldText: "", newText: "x" }, "No cell has id nope");
    refused({ action: "replace", index: 9, oldText: "", newText: "x" }, "does not exist");
    refused({ action: "insert", index: 9, newText: "x" }, "Cannot insert at 9");
    refused({ action: "insert", newText: "x" }, "needs index");
    refused(
      { action: "replace", index: 0, oldText: "# Title\ntext", newText: "# Title\ntext" },
      "already has that source",
    );
    expect(readFileSync(join(workspace, "s.ipynb"), "utf8")).toBe(before);
    const other = JSON.parse(before);
    other.cells[0].source = "changed elsewhere";
    writeFileSync(join(workspace, "s.ipynb"), JSON.stringify(other, null, 1));
    const stale = call("notebook.edit", {
      path: "s.ipynb",
      action: "delete",
      index: 0,
      oldText: "changed elsewhere",
      expectedRevision: revision,
    });
    expect(stale["summary"]).toContain("changed since revision");
    expect(JSON.parse(readFileSync(join(workspace, "s.ipynb"), "utf8"))).toEqual(other);
  });

  it("keeps the file's own indent and a missing final newline", () => {
    writeFileSync(join(workspace, "t.ipynb"), JSON.stringify(sample(), null, 4));
    edit("t.ipynb", { action: "delete", index: 3, oldText: "raw text" });
    const text = readFileSync(join(workspace, "t.ipynb"), "utf8");
    expect(text.startsWith('{\n    "cells"')).toBe(true);
    expect(text.endsWith("\n")).toBe(false);
  });
});

describe("notebook.cell_code", () => {
  it("hands the cell's language and code to the code kernels package without running it", () => {
    write(workspace, "u.ipynb");
    const result = call("notebook.cell_code", { path: "u.ipynb", id: "plot" });
    expect(result).toMatchObject({
      ok: true,
      delegate: "eval.run",
      language: "python",
      code: "plt.plot([1, 2])",
      index: 2,
    });
    expect(result["summary"]).toContain("not installed");
    expect(result["summary"]).toContain("eval.run");
  });

  it("says whether the code kernels package is installed when the host lists its tools", () => {
    write(workspace, "k.ipynb");
    const withTools = (installed: string[]) =>
      runTool(
        workspace,
        "notebook.cell_code",
        { path: "k.ipynb", id: "plot" },
        configuration(null),
        installed,
      );
    const present = withTools(["notebook.read", "eval.run"]);
    expect(present).toMatchObject({ ok: true, kernel: "available", delegate: "eval.run" });
    expect(present["summary"]).toContain("is installed: call eval.run");
    expect(present["summary"]).not.toContain("not installed");
    const absent = withTools(["notebook.read"]);
    expect(absent).toMatchObject({ ok: true, kernel: "missing", code: "plt.plot([1, 2])" });
    expect(absent["summary"]).toContain("is not installed");
    // A host that does not list tools leaves the answer open.
    expect(call("notebook.cell_code", { path: "k.ipynb", id: "plot" })).not.toHaveProperty(
      "kernel",
    );
  });

  it("explains when a cell cannot run: markdown, an unsupported kernel, magics", () => {
    write(workspace, "v.ipynb");
    expect(call("notebook.cell_code", { path: "v.ipynb", index: 0 })["summary"]).toContain(
      "only code cells run",
    );
    const julia = sample();
    julia.metadata.kernelspec.language = "julia";
    write(workspace, "j.ipynb", julia);
    expect(call("notebook.cell_code", { path: "j.ipynb", index: 1 })["summary"]).toContain(
      "julia kernel",
    );
    const magic = sample();
    magic.cells.splice(2, 1, {
      ...magic.cells[2],
      source: "%matplotlib inline\nplt.plot([1])",
    } as never);
    write(workspace, "m.ipynb", magic);
    expect(call("notebook.cell_code", { path: "m.ipynb", index: 2 })["summary"]).toContain(
      "% or ! lines",
    );
  });
});

describe("configuration", () => {
  it("accepts a partial object and refuses anything else", () => {
    expect(configuration({ maxCells: 7 })).toEqual({ ...DEFAULTS, maxCells: 7 });
    for (const bad of [
      [],
      "x",
      { maxCells: 0 },
      { maxCells: 1.5 },
      { includeOutputs: "yes" },
      { outputDirectory: "../out" },
      { outputDirectory: "/abs" },
      { unknown: 1 },
    ])
      expect(() => configuration(bad), JSON.stringify(bad)).toThrow(/notebook configuration/u);
  });
});
