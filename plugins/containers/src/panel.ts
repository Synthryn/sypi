import type { Configuration } from "./config.ts";
import { badgesNode, codeNode, tableNode, type Drawn, type Node, type Tone } from "./nodes.ts";
import type { Counts } from "./engine.ts";
import type { Container } from "./parse.ts";
import type { Kind } from "./plans.ts";

export const TABS: readonly Kind[] = ["containers", "compose", "images", "volumes", "networks"];

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly runtime: string;
  readonly notice: string;
  /** The command a change button waits to run, shown until confirmed. */
  readonly pending: string | undefined;
  readonly tab: Kind;
  readonly counts: Counts | undefined;
  readonly containers: readonly Container[];
  readonly selected: Container | undefined;
  readonly logs: { readonly name: string; readonly text: string } | undefined;
  /** The current tab's table when it is not the container list. */
  readonly other: { readonly columns: string[]; readonly rows: string[][] } | undefined;
  readonly composeFile: string | undefined;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string, selected?: boolean): Node => ({
  kind: "button",
  nodeId,
  label,
  ...(selected === undefined ? {} : { selected }),
});
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const ID_BYTES = 240;
const intent = (verb: "insert" | "copy", value: string, label: string): Node[] => {
  const nodeId = `client:${verb}:${value}`;
  return Buffer.byteLength(nodeId) > ID_BYTES ? [] : [button(nodeId, label)];
};

export const glyphOf = (c: Container, config: Configuration): string =>
  c.unhealthy
    ? config.unhealthyGlyph
    : c.state === "running"
      ? config.runningGlyph
      : config.stoppedGlyph;

function badges(view: View, config: Configuration, drawn: Drawn): Node {
  const counts = view.counts;
  const items: { label: string; tone: Tone }[] = [{ label: view.runtime, tone: "info" }];
  if (counts) {
    items.push({
      label: `${counts.running} running`,
      tone: counts.running > 0 ? "success" : "neutral",
    });
    if (counts.total > counts.running)
      items.push({ label: `${counts.total - counts.running} stopped`, tone: "neutral" });
    if (counts.unhealthy > 0)
      items.push({
        label: `${counts.unhealthy} unhealthy`,
        tone: config.unhealthyTone === "info" ? "warning" : config.unhealthyTone,
      });
  }
  return badgesNode("counts", items, drawn);
}

function selectedNodes(c: Container, view: View, config: Configuration, drawn: Drawn): Node {
  const running = c.state === "running";
  const children: Node[] = [
    text(
      "facts",
      [`${glyphOf(c, config)} ${c.state}${c.status ? ` · ${c.status}` : ""}`, c.image, c.ports]
        .filter(Boolean)
        .join("\n"),
    ),
    button(`logs:${c.id}`, "Logs"),
    button(running ? `restart:${c.id}` : `start:${c.id}`, running ? "Restart" : "Start"),
    ...(running ? [button(`stop:${c.id}`, "Stop")] : [button(`rm:${c.id}`, "Remove")]),
    ...intent("copy", c.id, "Copy id"),
    ...intent("insert", c.name, "Mention in message"),
  ];
  if (view.logs && view.logs.name === c.name) {
    const lines = view.logs.text.trimEnd().split("\n").slice(-config.panelLogLines).join("\n");
    children.push(codeNode("logs", "", lines === "" ? "(no output)" : lines, drawn));
  }
  return group("selected", c.name, children);
}

export function panelChildren(view: View, config: Configuration, drawn: Drawn): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", view.notice.slice(0, 600)));
  if (view.pending !== undefined)
    out.push(
      group("confirming", "Run this command?", [
        codeNode("command", "sh", view.pending, drawn),
        button("confirm", "Confirm"),
        button("cancel", "Cancel"),
      ]),
    );
  if (view.runtime === "") {
    out.push(button("refresh", "Refresh"));
    return out;
  }
  out.push(badges(view, config, drawn));
  out.push(
    group(
      "tabs",
      "Show",
      TABS.map((tab) => button(`tab:${tab}`, tab, tab === view.tab)),
    ),
  );
  if (view.tab === "containers") {
    const shown = view.containers.slice(0, config.panelRows);
    out.push(
      tableNode(
        "list",
        ["state", "name", "image", "status", "ports"],
        shown.map((c) => [glyphOf(c, config), c.name, c.image, c.status || c.state, c.ports]),
        drawn,
      ),
    );
    if (view.containers.length > shown.length)
      out.push(
        text(
          "more",
          `${view.containers.length - shown.length} more: raise panelRows in the package settings.`,
        ),
      );
    if (shown.length > 0)
      out.push(
        group(
          "pick",
          "Act on",
          shown.map((c) => button(`select:${c.id}`, c.name, c.id === view.selected?.id)),
        ),
      );
    if (view.selected) out.push(selectedNodes(view.selected, view, config, drawn));
  } else if (view.other) {
    out.push(
      view.other.rows.length === 0
        ? text("none", `No ${view.tab} to show.`)
        : tableNode("list", view.other.columns, view.other.rows.slice(0, config.panelRows), drawn),
    );
    if (view.tab === "compose" && view.composeFile)
      out.push(
        group("compose", view.composeFile, [
          button("compose:up", "Up"),
          button("compose:restart", "Restart"),
          button("compose:down", "Down"),
        ]),
      );
  }
  out.push(button("refresh", "Refresh"));
  return out;
}
