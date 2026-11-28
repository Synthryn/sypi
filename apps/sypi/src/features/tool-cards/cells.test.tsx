import { afterEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const result = {
  type: "notebook",
  ok: true,
  path: "analysis.ipynb",
  language: "python",
  count: 3,
  truncated: false,
  summary: "analysis.ipynb: 3 cells, python kernel.",
  cells: [
    {
      index: 0,
      kind: "markdown",
      language: "markdown",
      source: "# Heading",
      outputs: [],
      images: 0,
    },
    {
      index: 1,
      id: "load",
      kind: "code",
      language: "python",
      executionCount: 4,
      source: "total = 1 + 1\ntotal",
      outputs: [{ kind: "result", text: "total is 2" }],
      images: 0,
    },
    {
      index: 2,
      kind: "code",
      language: "python",
      source: "boom()",
      sourceTruncated: true,
      outputs: [{ kind: "error", text: "NameError: boom" }],
      images: 1,
    },
  ],
  paths: [],
};
const call = {
  id: "n1",
  name: "notebook.notebook.read",
  input: "{}",
  output: JSON.stringify(result),
  ok: true,
};
const open = { tools: { collapsedOther: false } };

describe("a notebook-shaped result", () => {
  it("draws each cell as an input with the output under it, like a notebook", async () => {
    const m = await mount([call], open, false, 60);
    const frame = m.view.frame();
    for (const text of [
      "analysis.ipynb",
      "3 cells",
      "In [4]",
      "Out [4]",
      "total is 2",
      "NameError: boom",
      "In [ ]",
      "Heading",
    ])
      expect(frame, text).toContain(text);
    expect(frame).not.toContain('"cells"');
    expect(frame.split("NameError: boom").length - 1, "error said once").toBe(1);
    expect(frame.indexOf("In [4]")).toBeLessThan(frame.indexOf("Out [4]"));
    expect(frame.indexOf("Out [4]")).toBeLessThan(frame.indexOf("total is 2"));
    expect(frame).toContain("1 picture(s) below");
  });

  it("puts a cell's source directly under its header, with no blank rows around it", async () => {
    const m = await mount([call], open, false, 60);
    const lines = m.view.frame().split("\n");
    const header = lines.findIndex((line) => line.includes("In [4]"));
    expect(lines[header + 1]).toContain("total = 1 + 1");
    expect(lines[header + 2]).toContain("total");
    expect(lines[header + 3]).toContain("Out [4]");
  });

  it("takes the labels from the settings", async () => {
    const m = await mount(
      [call],
      { ...open, pluginViews: { cellIn: "Input {n}", cellOut: "Result {n}" } },
      false,
      60,
    );
    expect(m.view.frame()).toContain("Input 4");
    expect(m.view.frame()).toContain("Result 4");
    m.config.set(
      configWith({ ...open, pluginViews: { cellIn: "Cell {n}:", cellOut: "Out {n}:" } }),
    );
    await m.settle();
    expect(m.view.frame()).toContain("Cell 4:");
    expect(m.view.frame()).not.toContain("Input 4");
  });

  it("folds long notebooks behind the show-more button", async () => {
    const m = await mount([call], { ...open, pluginViews: { resultRows: 1 } });
    expect(m.view.frame()).not.toContain("NameError");
    expect(m.view.frame()).toContain("Show 2 more");
  });
});
