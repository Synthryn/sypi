import { extname } from "node:path";
import type { Configuration, Tone } from "./config.ts";
import { head, type State } from "./files.ts";
import type { Migration } from "./kinds.ts";
import { badgesNode, codeNode, tableNode, type Drawn, type Node } from "./nodes.ts";
import type { Scan } from "./scan.ts";
import { cleanName } from "./tools.ts";

/** What the person has chosen in the panel; one per session. */
export interface View {
  /** The first migration drawn; null shows the newest page. */
  offset: number | null;
  /** The migration whose text is shown; "" picks the first pending one, else the newest. */
  selected: string;
  /** What the person typed as the name of a new migration. */
  name: string;
}
export const NAME_BYTES = 60;
const ID_BYTES = 250;
const LANGUAGES: Readonly<Record<string, string>> = {
  ".sql": "sql",
  ".py": "python",
  ".rb": "ruby",
  ".ts": "typescript",
  ".js": "javascript",
  ".cjs": "javascript",
  ".mjs": "javascript",
};

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

/** A button id that puts `text` in the message; too long a text is cut to fit a node id. */
export function insertId(text: string): string {
  let kept = text;
  while (Buffer.byteLength(`client:insert:${kept}`) > ID_BYTES) kept = kept.slice(0, -10);
  return `client:insert:${kept}`;
}

const optionId = (migration: Migration) => clip(migration.id, 120);

/** The first migration shown: the view's, else the newest page. */
export function startOf(view: View, total: number, rows: number): number {
  const last = Math.max(0, total - rows);
  return Math.min(view.offset ?? last, last);
}

/** The migration the view points at: its own choice, else the first pending one, else the newest. */
export function selectedOf(view: View, scan: Scan): Migration | undefined {
  const own = scan.migrations.find((one) => optionId(one) === view.selected);
  return own ?? scan.migrations.find((one) => one.state === "pending") ?? scan.migrations.at(-1);
}

const tone = (state: State, config: Configuration): Tone =>
  state === "applied"
    ? config.appliedTone
    : state === "pending"
      ? config.pendingTone
      : state === "failed"
        ? config.failedTone
        : "neutral";

export interface PanelInput {
  readonly scan: Scan;
  readonly view: View;
  readonly config: Configuration;
  readonly root: string;
  readonly drawn: Drawn;
  readonly notice: string;
}

function summary({ scan, config, drawn }: PanelInput): Node {
  const count = (state: State) => scan.migrations.filter((one) => one.state === state).length;
  const items: { label: string; tone: Tone }[] = [
    { label: scan.kind?.label ?? "No tool", tone: "neutral" },
    ...(["applied", "pending", "failed", "unknown"] as const)
      .filter((state) => count(state) > 0)
      .map((state) => ({ label: `${state} ${count(state)}`, tone: tone(state, config) })),
    ...(scan.production === "" ? [] : [{ label: "production", tone: "danger" as const }]),
  ];
  return badgesNode("summary", items, drawn);
}

/** The text of the chosen migration: one code block a file. */
function preview(input: PanelInput): Node[] {
  const chosen = selectedOf(input.view, input.scan);
  if (!chosen) return [];
  const nodes: Node[] = [{ kind: "text", nodeId: "chosen", text: clip(chosen.name, 200) }];
  if (chosen.files.length === 0)
    return [...nodes, { kind: "text", nodeId: "nofile", text: "No file for this migration here." }];
  chosen.files.slice(0, 2).forEach((file, at) => {
    const text = head(input.root, file, input.config.previewBytes);
    nodes.push({ kind: "text", nodeId: `file:${at}`, text: clip(file, 200) });
    nodes.push(
      codeNode(
        `code:${at}`,
        LANGUAGES[extname(file)] ?? "",
        text === "" ? "(empty)" : text,
        input.drawn,
      ),
    );
  });
  return nodes;
}

function controls(input: PanelInput): Node[] {
  const { scan, view, config } = input;
  const { kind, det } = scan;
  if (!kind || !det) return [];
  const pending = scan.migrations.filter((one) => one.state === "pending").length;
  const applied = scan.migrations.filter((one) => one.state === "applied").length;
  const out: Node[] = [];
  if (!scan.known || pending > 0)
    out.push({
      kind: "button",
      nodeId: insertId("/migrate apply"),
      label: pending > 0 ? `${config.applyLabel} (${pending})` : config.applyLabel,
    });
  const down = kind.down(det, scan.migrations);
  if (typeof down === "string") out.push({ kind: "text", nodeId: "no-rollback", text: down });
  else if (!scan.known || applied > 0)
    out.push({
      kind: "button",
      nodeId: insertId("/migrate rollback"),
      label: config.rollbackLabel,
    });
  const probe = kind.create(det, "name");
  if (typeof probe === "string") out.push({ kind: "text", nodeId: "no-create", text: probe });
  else {
    out.push({
      kind: "input",
      nodeId: "name",
      label: "New migration name",
      value: view.name,
      maxBytes: NAME_BYTES,
    });
    const valid = (() => {
      try {
        return cleanName(view.name);
      } catch {
        return "";
      }
    })();
    if (valid !== "")
      out.push({
        kind: "button",
        nodeId: insertId(`/migrate create ${valid}`),
        label: config.createLabel,
      });
  }
  return out;
}

export function panelChildren(input: PanelInput): Node[] {
  const { scan, view, config, drawn } = input;
  const out: Node[] = [];
  if (input.notice !== "")
    out.push({ kind: "text", nodeId: "notice", text: clip(input.notice, 400) });
  out.push(summary(input));
  if (scan.production !== "")
    out.push({
      kind: "text",
      nodeId: "production",
      text: `The database looks like production (${scan.production}). Applying and rolling back need --confirm-production.`,
    });
  scan.notes
    .slice(0, 4)
    .forEach((note, at) => out.push({ kind: "text", nodeId: `note:${at}`, text: clip(note, 300) }));
  const total = scan.migrations.length;
  if (total > 0) {
    const start = startOf(view, total, config.rowsShown);
    const page = scan.migrations.slice(start, start + config.rowsShown);
    out.push(
      tableNode(
        "list",
        ["#", "Migration", "Status"],
        page.map((one, at) => [String(start + at + 1), clip(one.name, 120), one.state]),
        drawn,
      ),
    );
    const chosen = selectedOf(view, scan);
    out.push({
      kind: "choice",
      nodeId: "select",
      label: "Show the text of",
      options: page.map((one) => ({ id: optionId(one), label: clip(one.name, 80) })),
      selectedId: chosen && page.includes(chosen) ? optionId(chosen) : null,
    });
    out.push(...preview(input));
    out.push({
      kind: "text",
      nodeId: "range",
      text: `${total} migrations, showing ${start + 1}-${start + page.length}.`,
    });
    if (start > 0) out.push({ kind: "button", nodeId: "prev", label: "Older" });
    if (start + page.length < total) out.push({ kind: "button", nodeId: "next", label: "Newer" });
  }
  const run = controls(input);
  if (run.length > 0) out.push({ kind: "group", nodeId: "run", label: "Run", children: run });
  out.push({ kind: "button", nodeId: "refresh", label: "Rescan" });
  return out;
}
