import type { Configuration } from "./config.ts";
import { copyButton, tableNode, type Drawn, type Node } from "./nodes.ts";
import { selection, startedText, urlOf, type Listener, type Snapshot } from "./ports.ts";
import { clip } from "sypi/sdk/host";

export const FILTER_BYTES = 120;

/** A stop waiting for Confirm (`confirmPanelActions`). */
export interface Pending {
  readonly key: string;
  readonly force: boolean;
}

/** What one session's panel shows between presses. */
export interface Session {
  filter: string;
  offset: number;
  onlyWorkspace: boolean;
  selected: string | undefined;
  pending: Pending | undefined;
  /** Everything the last render listed, so a press finds its row. */
  known: readonly Listener[];
}

export const newSession = (config: Configuration): Session => ({
  filter: "",
  offset: 0,
  onlyWorkspace: config.onlyWorkspace,
  selected: undefined,
  pending: undefined,
  known: [],
});

export const label = (listener: Listener) =>
  `${listener.name || "unknown"} (pid ${listener.pid ?? "?"}) on port ${listener.port}`;

const COLUMNS = [
  { label: "Port", align: "right" },
  { label: "Proto", align: "left" },
  { label: "Address", align: "left" },
  { label: "PID", align: "right" },
  { label: "Process", align: "left" },
  { label: "User", align: "left" },
  { label: "Started", align: "left" },
  { label: "Command", align: "left" },
] as const;

const button = (nodeId: string, text: string): Node => ({ kind: "button", nodeId, label: text });

/** What a render yields: the nodes and the text that stands in for them. */
export interface Shown {
  nodes: Node[];
  summary: string;
}

/** The panel for the current snapshot and session. */
export function screen(
  snapshot: Snapshot,
  session: Session,
  config: Configuration,
  drawn: Drawn,
  now: number,
  notice: string,
): Shown {
  session.known = snapshot.listeners;
  const rows = selection(snapshot, config, session.filter, session.onlyWorkspace);
  const last = Math.max(0, Math.ceil(rows.length / config.rowsShown) - 1);
  session.offset = Math.min(session.offset, last * config.rowsShown);
  const page = rows.slice(session.offset, session.offset + config.rowsShown);
  const own = snapshot.listeners.filter((l) => l.workspace).length;
  const summary = `${rows.length} listening port${rows.length === 1 ? "" : "s"}, ${own} from this workspace.`;
  const counts = [
    { label: `${rows.length} listening`, tone: "info" as const },
    {
      label: `${own} from this workspace`,
      tone: own > 0 ? ("success" as const) : ("neutral" as const),
    },
    { label: snapshot.source, tone: "neutral" as const },
  ];
  const nodes: Node[] = [
    drawn.badges
      ? { kind: "badges", nodeId: "counts", items: counts }
      : { kind: "text", nodeId: "counts", text: counts.map((c) => c.label).join(" · ") },
    {
      kind: "input",
      nodeId: "filter",
      label: config.filterLabel,
      value: session.filter,
      maxBytes: FILTER_BYTES,
    },
  ];
  if (page.length === 0)
    nodes.push({ kind: "text", nodeId: "empty", text: config.emptyText || summary });
  else {
    const mark = config.workspaceMark === "" ? "" : `${config.workspaceMark} `;
    nodes.push(
      tableNode(
        "ports-table",
        COLUMNS,
        page.map((l) => [
          `${l.workspace ? mark : ""}${l.port}`,
          l.proto,
          l.addresses.join(", "),
          l.pid === null ? "" : String(l.pid),
          l.name,
          l.user,
          startedText(l.started, now, config.started),
          l.args,
        ]),
        drawn,
        config.cellWidth,
      ).node,
      {
        kind: "choice",
        nodeId: "ports",
        label: "Port",
        options: page.map((l) => ({
          id: l.key,
          label: clip(`${l.port} ${l.proto} · ${label(l)}`, 100),
        })),
        selectedId: page.some((l) => l.key === session.selected)
          ? (session.selected ?? null)
          : null,
      },
    );
  }
  nodes.push(...details(session, config));
  if (rows.length > config.rowsShown) {
    if (session.offset > 0) nodes.push(button("prev", config.previousLabel));
    if (session.offset < last * config.rowsShown) nodes.push(button("next", config.nextLabel));
  }
  nodes.push(
    button("scope", session.onlyWorkspace ? config.allLabel : config.workspaceLabel),
    button("refresh", config.refreshLabel),
  );
  if (notice !== "") nodes.push({ kind: "text", nodeId: "notice", text: clip(notice, 400) });
  return { nodes, summary: notice === "" ? summary : notice };
}

/** The chosen port: where it is, what runs it, and what can be done with it. */
function details(session: Session, config: Configuration): Node[] {
  const chosen = session.known.find((l) => l.key === session.selected);
  if (!chosen) return [];
  const url = urlOf(chosen, config);
  const lines = [
    label(chosen),
    ...(chosen.user === "" ? [] : [`user ${chosen.user}`]),
    ...(chosen.cwd === "" ? [] : [`in ${chosen.cwd}`]),
    ...(chosen.args === "" ? [] : [clip(chosen.args, 300)]),
  ];
  const nodes: Node[] = [{ kind: "text", nodeId: "details", text: lines.join("\n") }];
  if (url) nodes.push(button("open", config.openLabel), ...copyButton(url, config.copyLabel));
  if (chosen.pid !== null)
    nodes.push(button("stop", config.stopLabel), button("force", config.forceLabel));
  if (session.pending?.key === chosen.key) {
    const how = session.pending.force
      ? "SIGKILL at once"
      : `SIGTERM${config.escalateToKill ? `, then SIGKILL after ${config.killGraceSeconds} s if it keeps running` : ""}`;
    nodes.push(
      { kind: "text", nodeId: "confirm-text", text: `Stop ${label(chosen)}? ${how}.` },
      button("confirm", config.confirmLabel),
      button("cancel", config.cancelLabel),
    );
  }
  return nodes;
}
