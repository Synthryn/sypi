import { VIEWS, type Configuration, type View } from "./config.ts";
import type { Report, Row } from "./doctor.ts";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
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

/** A node id is at most 256 bytes. */
const ID_BYTES = 240;
const VIEW_LABELS: Readonly<Record<View, string>> = { issues: "Problems", all: "Every check" };
const TONES: Readonly<Record<Row["status"], Tone>> = {
  ok: "success",
  mismatch: "warning",
  missing: "danger",
};

export const clip = (value: string, limit: number) => {
  const flat = value.replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};
const label = (row: Row) => (row.tool === "rustc" ? "rust" : row.tool);

/** The message the person sends to have the agent repair the environment. */
export function fixPrompt(report: Report, config: Configuration): string {
  const lines = report.rows
    .filter((row) => row.status !== "ok")
    .map((row) => {
      const how = row.hints[0] ? ` Suggested: ${row.hints[0].command}` : "";
      return `- ${label(row)} (${row.source}): ${row.note}${how}`;
    });
  return `${config.askIntro}\n\n${lines.join("\n")}\n\nUse the project's own version manager where there is one, ask before installing anything system-wide, and run /doctor again when done.`.slice(
    0,
    6000,
  );
}

function problem(row: Row, at: number, config: Configuration): Node {
  const children: Node[] = [{ kind: "text", nodeId: `why:${at}`, text: clip(row.note, 300) }];
  for (const [index, hint] of row.hints.entries()) {
    children.push({
      kind: "text",
      nodeId: `how:${at}:${index}`,
      text: `${hint.manager}: ${hint.command}`,
    });
    const nodeId = `client:copy:${hint.command}`;
    if (Buffer.byteLength(nodeId) <= ID_BYTES)
      children.push({
        kind: "button",
        nodeId,
        label: clip(`${config.copyLabel} (${hint.manager})`, 60),
      });
  }
  return {
    kind: "group",
    nodeId: `problem:${at}`,
    label: clip(`${label(row)} · ${row.status} · ${row.source}`, 120),
    children,
  };
}

export interface PanelInput {
  readonly config: Configuration;
  readonly report: Report;
  readonly view: View;
  readonly notice: string;
}

export function panelChildren({ config, report, view, notice }: PanelInput): Node[] {
  const out: Node[] = [];
  if (notice !== "") out.push({ kind: "text", nodeId: "notice", text: notice });
  if (report.rows.length === 0) {
    out.push({
      kind: "text",
      nodeId: "empty",
      text: "Nothing to check: this folder has no .nvmrc, package.json engines, .python-version, rust-toolchain, go.mod, Dockerfile or similar, and no tools are listed in the settings.",
    });
    out.push({ kind: "button", nodeId: "refresh", label: config.rescanLabel });
    return out;
  }
  const count = (status: Row["status"]) =>
    report.rows.filter((row) => row.status === status).length;
  out.push({
    kind: "badges",
    nodeId: "counts",
    items: (["ok", "mismatch", "missing"] as const)
      .filter((status) => count(status) > 0)
      .map((status) => ({ label: `${count(status)} ${status}`, tone: TONES[status] })),
  });
  out.push({
    kind: "choice",
    nodeId: "view",
    label: "Show",
    options: VIEWS.map((id) => ({ id, label: VIEW_LABELS[id] })),
    selectedId: view,
  });
  const shown = report.rows.filter((row) => view === "all" || row.status !== "ok");
  const rows = shown.slice(0, config.rowsShown);
  if (rows.length > 0)
    out.push({
      kind: "table",
      nodeId: "rows",
      columns: [
        { label: "Check", align: "left" },
        { label: "Wanted", align: "left" },
        { label: "Installed", align: "left" },
        { label: "Status", align: "left" },
        { label: "From", align: "left" },
      ],
      rows: rows.map((row) => [
        label(row),
        clip(row.wanted, 40),
        clip(row.installed, 40),
        row.status,
        clip(row.source, 60),
      ]),
    });
  else
    out.push({
      kind: "text",
      nodeId: "clean",
      text: "Everything the project asks for is installed.",
    });
  if (shown.length > rows.length)
    out.push({
      kind: "text",
      nodeId: "more",
      text: `${shown.length - rows.length} more: raise rowsShown.`,
    });
  const bad = report.rows.filter((row) => row.status !== "ok");
  for (const [at, row] of bad.slice(0, config.problemsShown).entries())
    out.push(problem(row, at, config));
  if (bad.length > config.problemsShown)
    out.push({
      kind: "text",
      nodeId: "problems-more",
      text: `${bad.length - config.problemsShown} more problems: raise problemsShown.`,
    });
  if (bad.length > 0) {
    out.push({ kind: "text", nodeId: "payload:fix", text: fixPrompt(report, config) });
    out.push({ kind: "button", nodeId: "client:insert:payload:fix", label: config.askLabel });
  }
  out.push({ kind: "button", nodeId: "refresh", label: config.rescanLabel });
  return out;
}
