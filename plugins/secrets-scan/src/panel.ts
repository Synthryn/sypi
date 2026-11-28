import { SOURCES, type Configuration, type Severity, type Source } from "./config.ts";
import type { Finding } from "./detect.ts";
import type { Scan } from "./scanner.ts";
import { placeOf } from "./tools.ts";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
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

export const FILTER_BYTES = 128;
export const REASON_BYTES = 200;
const SOURCE_LABELS: Readonly<Record<Source, string>> = {
  tree: "Working tree",
  history: "With git history",
};
const TONES: Readonly<Record<Severity, Tone>> = { high: "danger", medium: "warning", low: "info" };

export const clip = (value: string, limit: number) =>
  value.length > limit ? `…${value.slice(value.length - limit + 1)}` : value;

export interface PanelInput {
  readonly config: Configuration;
  readonly scan: Scan;
  readonly filter: string;
  readonly reason: string;
  readonly picked: string | undefined;
  readonly notice: string;
}

/** The findings the filter leaves: it matches severity, rule, path and commit. */
export function visible(scan: Scan, filter: string): Finding[] {
  const needle = filter.toLowerCase();
  return scan.findings.filter(
    (finding) =>
      needle === "" ||
      `${finding.severity} ${finding.rule} ${finding.name} ${placeOf(finding)} ${finding.commit ?? ""}`
        .toLowerCase()
        .includes(needle),
  );
}

export function panelChildren(input: PanelInput): Node[] {
  const { config, scan, filter } = input;
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  const counts = (["high", "medium", "low"] as const)
    .map(
      (severity) =>
        [severity, scan.findings.filter((f) => f.severity === severity).length] as const,
    )
    .filter(([, n]) => n > 0);
  out.push({
    kind: "badges",
    nodeId: "counts",
    items: [
      {
        label: `${scan.files} file${scan.files === 1 ? "" : "s"}${scan.source === "history" ? `, ${scan.commits} commit${scan.commits === 1 ? "" : "s"}` : ""}`,
        tone: "neutral",
      },
      ...(counts.length === 0
        ? [{ label: "no secrets found", tone: "success" as const }]
        : counts.map(([severity, n]) => ({ label: `${n} ${severity}`, tone: TONES[severity] }))),
      ...(scan.allowed > 0
        ? [{ label: `${scan.allowed} allowlisted`, tone: "neutral" as const }]
        : []),
    ],
  });
  out.push({
    kind: "choice",
    nodeId: "source",
    label: "Scan",
    options: SOURCES.map((id) => ({ id, label: SOURCE_LABELS[id] })),
    selectedId: scan.source,
  });
  out.push({
    kind: "input",
    nodeId: "filter",
    label: "Filter",
    value: filter,
    maxBytes: FILTER_BYTES,
  });
  const shown = visible(scan, filter);
  const rows = shown.slice(0, config.rowsShown);
  if (rows.length > 0) {
    out.push({
      kind: "table",
      nodeId: "findings",
      columns: [
        { label: "Severity", align: "left" },
        { label: "Where", align: "left" },
        { label: "Commit", align: "left" },
        { label: "Value", align: "left" },
      ],
      rows: rows.map((f) => [
        f.severity,
        clip(placeOf(f), config.pathWidth),
        f.commit ?? "-",
        f.masked,
      ]),
    });
    if (shown.length > rows.length)
      out.push({
        kind: "text",
        nodeId: "more",
        text: `${shown.length - rows.length} more: narrow the filter or raise rowsShown.`,
      });
    const selectedId = rows.some((f) => f.id === input.picked)
      ? (input.picked ?? null)
      : (rows[0]?.id ?? null);
    out.push({
      kind: "choice",
      nodeId: "pick",
      label: "Finding",
      options: rows.map((f) => ({
        id: f.id,
        label: `${f.severity} · ${clip(placeOf(f), 80)}${f.commit ? ` · ${f.commit}` : ""}`,
      })),
      selectedId,
    });
    out.push({
      kind: "input",
      nodeId: "reason",
      label: "Reason for allowlisting",
      value: input.reason,
      maxBytes: REASON_BYTES,
    });
    out.push({ kind: "button", nodeId: "open", label: config.openLabel });
    out.push({ kind: "button", nodeId: "allow", label: config.allowLabel });
  } else
    out.push({
      kind: "text",
      nodeId: "clean",
      text: filter === "" ? "No secrets found." : "Nothing matches the filter.",
    });
  for (const [at, note] of scan.notes.entries())
    out.push({ kind: "text", nodeId: `note:${at}`, text: `Not covered: ${note}` });
  out.push({ kind: "button", nodeId: "refresh", label: config.rescanLabel });
  return out;
}
