import { basename } from "node:path";
import { VIEWS, type Configuration, type View } from "./config.ts";
import { clip, kindCounts, rowsOf, TONES } from "./rows.ts";
import type { FileReport, Scan } from "./scanner.ts";
import { syncable } from "./sync.ts";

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
/** A node id is at most 256 bytes. */
const ID_BYTES = 240;
const VIEW_LABELS: Readonly<Record<View, string>> = { issues: "Issues", all: "All keys" };

/** A button id that names a file; undefined when the path is too long for a node id. */
const idOf = (verb: string, path: string) =>
  Buffer.byteLength(`${verb}:${path}`) <= ID_BYTES ? `${verb}:${path}` : undefined;

function fileGroup(file: FileReport, at: number, input: PanelInput): Node | undefined {
  const { config, view, filter } = input;
  const rows = rowsOf(file, view, filter, config);
  if (filter !== "" && rows.length === 0) return undefined;
  const wide = config.reveal !== "none";
  const shownRows = rows.slice(0, config.rowsShown);
  const children: Node[] = [];
  const state = file.skipped
    ? `not read: ${file.skipped}`
    : !file.exists
      ? `does not exist yet; ${file.templatePath ?? "its template"} lists ${file.missing.length} key${file.missing.length === 1 ? "" : "s"}`
      : file.template
        ? "template"
        : file.templatePath
          ? `compared with ${basename(file.templatePath)}`
          : "no template";
  children.push({
    kind: "text",
    nodeId: `state:${at}`,
    text: `${state}${file.tracked ? " · tracked by git" : ""}`,
  });
  if (shownRows.length > 0)
    children.push({
      kind: "table",
      nodeId: `rows:${at}`,
      columns: [
        { label: "Key", align: "left" },
        { label: "Finding", align: "left" },
        { label: "Line", align: "right" },
        ...(wide ? [{ label: "Value", align: "left" as const }] : []),
      ],
      rows: shownRows.map((row) => (wide ? row : row.slice(0, 3))),
    });
  else children.push({ kind: "text", nodeId: `clean:${at}`, text: "Nothing to report." });
  if (rows.length > shownRows.length)
    children.push({
      kind: "text",
      nodeId: `more:${at}`,
      text: `${rows.length - shownRows.length} more: narrow the filter or raise rowsShown.`,
    });
  const sync = syncable(file, config) ? idOf("sync", file.path) : undefined;
  if (sync !== undefined)
    children.push({
      kind: "button",
      nodeId: sync,
      label: `${config.syncLabel} (${file.missing.length}) · ${basename(file.path)}`,
    });
  const open = file.exists ? idOf("open", file.path) : undefined;
  if (open !== undefined)
    children.push({
      kind: "button",
      nodeId: open,
      label: `${config.openLabel} ${basename(file.path)}`,
    });
  const issues = file.issues.length;
  return {
    kind: "group",
    nodeId: `file:${at}`,
    label: clip(
      `${file.path} · ${issues === 0 ? "ok" : `${issues} finding${issues === 1 ? "" : "s"}`}`,
      120,
    ),
    children,
  };
}

export interface PanelInput {
  readonly config: Configuration;
  readonly scan: Scan;
  readonly view: View;
  readonly filter: string;
  readonly notice: string;
}

export function panelChildren(input: PanelInput): Node[] {
  const { config, scan, view, filter } = input;
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  if (scan.files.length === 0) {
    out.push({
      kind: "text",
      nodeId: "empty",
      text: `No .env files found${scan.capped ? " (the scan hit its limits: raise them in the settings)" : ""}. Files named .env or .env.* are read; a .env.example, .env.sample or .env.template is the template.`,
    });
    out.push({ kind: "button", nodeId: "refresh", label: config.rescanLabel });
    return out;
  }
  const counts = kindCounts(scan.files);
  out.push({
    kind: "badges",
    nodeId: "counts",
    items: [
      { label: `${scan.files.length} file${scan.files.length === 1 ? "" : "s"}`, tone: "neutral" },
      ...(counts.length === 0
        ? [{ label: "no findings", tone: "success" as const }]
        : counts.map(([kind, n]) => ({ label: `${n} ${kind}`, tone: TONES[kind] }))),
    ],
  });
  if (!scan.git)
    out.push({
      kind: "text",
      nodeId: "git",
      text: "Not a git repository: nothing counts as committed, so secrets are only checked with secretsInUntracked on.",
    });
  out.push({
    kind: "choice",
    nodeId: "view",
    label: "Show",
    options: VIEWS.map((id) => ({ id, label: VIEW_LABELS[id] })),
    selectedId: view,
  });
  out.push({
    kind: "input",
    nodeId: "filter",
    label: "Filter",
    value: filter,
    maxBytes: FILTER_BYTES,
  });
  const groups = scan.files
    .map((file, at) => fileGroup(file, at, input))
    .filter((node): node is Node => node !== undefined);
  out.push(...groups.slice(0, config.filesShown));
  if (groups.length > config.filesShown)
    out.push({
      kind: "text",
      nodeId: "files-more",
      text: `${groups.length - config.filesShown} more files: narrow the filter or raise filesShown.`,
    });
  if (filter !== "" && groups.length === 0)
    out.push({ kind: "text", nodeId: "no-match", text: "Nothing matches the filter." });
  const todo = scan.files.filter((file) => syncable(file, config));
  if (todo.length > 1) out.push({ kind: "button", nodeId: "syncall", label: config.syncAllLabel });
  out.push({ kind: "button", nodeId: "refresh", label: config.rescanLabel });
  return out;
}
