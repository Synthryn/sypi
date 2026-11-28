import { basename } from "node:path";
import type { Report } from "./report.ts";

type Align = "left" | "right" | "center";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "table"; nodeId: string; columns: { label: string; align: Align }[]; rows: string[][] }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "image"; nodeId: string; path: string; alt: string };

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly table: boolean;
  readonly code: boolean;
  readonly image: boolean;
}

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Node["kind"][] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

function tableOf(report: Report, drawn: Drawn): Node {
  if (drawn.table)
    return {
      kind: "table",
      nodeId: "top",
      columns: report.columns.map((label, at) => ({
        label,
        align: at >= 1 && at <= 4 ? "right" : "left",
      })),
      rows: report.rows.map((row) => [...row]),
    };
  const lines = report.rows.map(
    (row) => `${row[3]?.padStart(6)} self  ${row[4]?.padStart(6)} total  ${row[0]}`,
  );
  return { kind: "text", nodeId: "top", text: lines.join("\n") };
}

export interface PanelInput {
  readonly report: Report | undefined;
  readonly notice: string;
  readonly drawn: Drawn;
}

export function panelChildren({ report, notice, drawn }: PanelInput): Node[] {
  const out: Node[] = [];
  if (notice !== "") out.push({ kind: "text", nodeId: "notice", text: notice });
  out.push(
    { kind: "input", nodeId: "run", label: "Profile a command", value: "", maxBytes: 1024 },
    { kind: "input", nodeId: "open", label: "Open a profile file", value: "", maxBytes: 512 },
  );
  if (report) {
    out.push({ kind: "text", nodeId: "summary", text: report.summary });
    if (report.ok) {
      out.push(tableOf(report, drawn));
      const picture = report.paths[0];
      if (picture !== undefined && drawn.image)
        out.push({ kind: "image", nodeId: "flame", path: picture, alt: "Flame graph" });
      else if (picture !== undefined)
        out.push({ kind: "text", nodeId: "flame", text: `Flame graph: ${basename(picture)}` });
      out.push({
        kind: "group",
        nodeId: "tree",
        label: "Call tree",
        children: [
          drawn.code
            ? { kind: "code", nodeId: "tree-text", language: "", text: report.tree }
            : { kind: "text", nodeId: "tree-text", text: report.tree },
        ],
      });
    }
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
      text: "Type a command to profile (node app.js, python script.py, go test ./...) or a profile file to open.",
    });
  out.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
  return out;
}
