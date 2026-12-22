import { describe, expect, it } from "vitest";
import { panelChildren, type Node } from "../src/panel.ts";
import type { Report } from "../src/report.ts";

const report: Report = {
  findings: [],
  shown: [],
  counts: { critical: 0, high: 0, medium: 0, low: 0 },
  scannedFiles: 3,
  truncated: false,
  extensions: {},
  skipped: 0,
  longLines: 0,
};
const text = (nodes: Node[], id: string) =>
  nodes.find((n) => n.nodeId === id && n.kind === "text") as { text: string } | undefined;

describe("panelChildren", () => {
  const line = "Scan s1: 4 checked, 1 still present, 1 moved, 1 fixed, 0 file gone, 1 unchecked";
  it("draws the recheck line with every status, unchecked included, after the summary", () => {
    const nodes = panelChildren(report, "", line);
    expect(text(nodes, "validation")?.text).toContain("1 unchecked");
    expect(nodes.map((n) => n.nodeId).slice(0, 2)).toEqual(["summary", "validation"]);
  });
  it("draws no recheck line when nothing was rechecked", () => {
    expect(text(panelChildren(report, ""), "validation")).toBeUndefined();
  });
});
