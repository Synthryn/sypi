import { basename } from "node:path";
import type { Drawn, Node } from "../../profiler/src/panel.ts";
import type { Last } from "./consumer.ts";
import type { Suite } from "./suites.ts";

export interface PanelInput {
  readonly last: Last | undefined;
  readonly suites: readonly Suite[];
  readonly baselines: readonly string[];
  readonly notice: string;
  readonly drawn: Drawn;
}

const input = (nodeId: string, label: string): Node => ({
  kind: "input",
  nodeId,
  label,
  value: "",
  maxBytes: 256,
});

export function panelChildren({ last, suites, baselines, notice, drawn }: PanelInput): Node[] {
  const out: Node[] = [];
  if (notice !== "") out.push({ kind: "text", nodeId: "notice", text: notice });
  const report = last?.report;
  if (report) {
    out.push({ kind: "text", nodeId: "summary", text: report.summary });
    const widest = report.columns.length - 1;
    if (drawn.table)
      out.push({
        kind: "table",
        nodeId: "results",
        columns: report.columns.map((label, at) => ({
          label,
          align: at === 0 || (report.baseline !== "" && at === widest) ? "left" : "right",
        })),
        rows: report.rows.map((row) => [...row]),
      });
    else
      out.push({
        kind: "text",
        nodeId: "results",
        text: report.rows.map((row) => row.join("  ")).join("\n"),
      });
    const picture = report.paths[0];
    if (picture !== undefined && drawn.image)
      out.push({ kind: "image", nodeId: "chart", path: picture, alt: "Benchmark chart" });
    else if (picture !== undefined)
      out.push({ kind: "text", nodeId: "chart", text: `Chart: ${basename(picture)}` });
    if (report.output !== "")
      out.push({
        kind: "group",
        nodeId: "output",
        label: "Command output",
        children: [{ kind: "text", nodeId: "output-text", text: report.output }],
      });
  } else
    out.push({
      kind: "text",
      nodeId: "idle",
      text: "Run a suite to see its results; save one as a baseline to compare later runs against it.",
    });
  out.push(
    input("run", "Run a suite (empty: the first)"),
    input("save", "Save the latest run as a baseline"),
    input("compare", "Compare the latest run with a baseline"),
    {
      kind: "text",
      nodeId: "known",
      text: `Suites: ${suites.length === 0 ? "none found" : suites.map((suite) => suite.id).join(", ")}\nBaselines: ${baselines.length === 0 ? "none saved" : baselines.join(", ")}`,
    },
  );
  out.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
  return out;
}
