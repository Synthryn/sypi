import { LEVELS, type Configuration, type LevelChoice } from "./config.ts";
import { badgesNode, codeNode, tableNode, type Drawn, type Node, type Tone } from "./nodes.ts";
import type { Level } from "./parse.ts";

/** One line of the panel's table: a distinct message with its count, or a single match. */
export interface Row {
  readonly level: Level | "";
  readonly count: number;
  readonly first: string;
  readonly last: string;
  readonly message: string;
  readonly source: string;
  /** The matching line with its neighbours; the matching one starts with `> `. */
  readonly context: string;
}

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly notice: string;
  readonly sources: readonly string[];
  /** The chosen source name, or `all`. */
  readonly source: string;
  readonly level: LevelChoice;
  readonly grouped: boolean;
  readonly query: string;
  readonly rows: readonly Row[];
  readonly matched: number;
  readonly scanned: number;
  readonly levels: Readonly<Record<string, number>>;
  readonly selected: number | undefined;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const ID_BYTES = 240;
const bytes = (value: string) => Buffer.byteLength(value);
const oneLine = (value: string) =>
  Array.from(value, (char) => (char < " " || char === "\u007f" ? " " : char))
    .join("")
    .replaceAll(/\s+/gu, " ")
    .trim();

const TONES: Readonly<Record<string, Tone>> = {
  fatal: "danger",
  error: "danger",
  warn: "warning",
  info: "info",
  debug: "neutral",
};

export const glyphOf = (level: Level | "", config: Configuration): string =>
  level === "" ? "" : config[`${level}Glyph` as "fatalGlyph"];

/** The composer text the ask button inserts: the template filled, the message cut to fit the node id. */
export function question(row: Row, config: Configuration): string {
  const fill = (message: string) =>
    config.askTemplate
      .replaceAll("{level}", row.level === "" ? "line" : row.level)
      .replaceAll("{count}", String(row.count))
      .replaceAll("{source}", row.source)
      .replaceAll("{last}", row.last || "unknown")
      .replaceAll("{message}", message);
  let message = oneLine(row.message);
  const room = ID_BYTES - bytes("client:insert:");
  while (message.length > 1 && bytes(fill(message)) > room)
    message = `${message.slice(0, Math.floor(message.length * 0.8))}…`;
  return fill(message);
}

const intent = (verb: "insert" | "copy", value: string, label: string): Node[] => {
  const nodeId = `client:${verb}:${value}`;
  return bytes(nodeId) > ID_BYTES ? [] : [button(nodeId, label)];
};

function detail(row: Row, config: Configuration, drawn: Drawn): Node {
  const facts = [
    `${glyphOf(row.level, config)} ${row.level || "line"}${row.count > 1 ? ` · seen ${row.count} times` : ""}`,
    row.source,
    row.first === "" ? "" : row.count > 1 ? `first ${row.first} · last ${row.last}` : row.first,
  ].filter(Boolean);
  return group("selected", oneLine(row.message).slice(0, 80), [
    text("facts", facts.join("\n")),
    codeNode("context", "", row.context, drawn),
    ...intent("insert", question(row, config), "Ask the agent about this error"),
    ...intent("copy", oneLine(row.message), "Copy message"),
  ]);
}

export function panelChildren(view: View, config: Configuration, drawn: Drawn): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", view.notice.slice(0, 600)));
  if (view.sources.length === 0) {
    out.push(button("refresh", "Refresh"));
    return out;
  }
  const chips = [
    { label: view.source, tone: "info" as Tone },
    { label: `${view.matched} matches`, tone: (view.matched > 0 ? "neutral" : "success") as Tone },
    ...Object.entries(view.levels).map(([level, count]) => ({
      label: `${count} ${level}`,
      tone: TONES[level] ?? "neutral",
    })),
  ];
  out.push(badgesNode("counts", chips.slice(0, 12), drawn));
  if (view.query !== "") out.push(text("query", `Searching for "${view.query}"`));
  out.push(
    group("sources", "Source", [
      ...view.sources.map((name) =>
        button(`source:${name}`, `${name === view.source ? "● " : "○ "}${name}`),
      ),
      ...(view.sources.length > 1
        ? [button("source:all", `${view.source === "all" ? "● " : "○ "}all`)]
        : []),
    ]),
    group(
      "levels",
      "Level",
      LEVELS.map((level) =>
        button(`level:${level}`, `${level === view.level ? "● " : "○ "}${level}`),
      ),
    ),
    button(
      "toggle:group",
      view.grouped ? "Showing repeats grouped: show each" : "Showing each match: group repeats",
    ),
  );
  const shown = view.rows.slice(0, config.panelRows);
  out.push(
    shown.length === 0
      ? text("none", `No matches in ${view.scanned} lines.`)
      : tableNode(
          "list",
          ["level", ...(view.grouped ? ["count"] : []), "last", "message"],
          shown.map((row) => [
            `${glyphOf(row.level, config)} ${row.level || "line"}`.trim(),
            ...(view.grouped ? [String(row.count)] : []),
            row.last,
            row.message,
          ]),
          drawn,
        ),
  );
  if (view.rows.length > shown.length)
    out.push(
      text(
        "more",
        `${view.rows.length - shown.length} more: raise panelRows in the package settings.`,
      ),
    );
  if (shown.length > 0)
    out.push(
      group(
        "pick",
        "Look at",
        shown.map((_, at) => button(`pick:${at}`, `${at === view.selected ? "● " : ""}#${at + 1}`)),
      ),
    );
  const chosen = view.selected === undefined ? undefined : shown[view.selected];
  if (chosen) out.push(detail(chosen, config, drawn));
  out.push(button("refresh", "Refresh"), button("tail", "Tail in the Jobs tray"));
  return out;
}
