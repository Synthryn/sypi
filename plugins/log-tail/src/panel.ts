import { TAGS, type Configuration, type Tag } from "./config.ts";
import type { Filter } from "./lines.ts";
import {
  badgesNode,
  codeNode,
  intent,
  payload,
  tableNode,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";
import { clip } from "./result.ts";
import type { Line, Tail } from "./tails.ts";

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly notice: string;
  /** The tails to choose from. */
  readonly tails: readonly Tail[];
  readonly tail: Tail | undefined;
  readonly levels: ReadonlySet<Tag>;
  readonly filter: Filter;
  /** The line number the view stopped at while paused. */
  readonly pausedAt: number | undefined;
  readonly marksOnly: boolean;
  readonly selected: number | undefined;
  /** The lines to draw, oldest first. */
  readonly rows: readonly Line[];
  /** How many lines passed the level and filter choices. */
  readonly matched: number;
  /** Lines in the view by level. */
  readonly counts: Readonly<Partial<Record<Tag, number>>>;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const flat = (value: string) =>
  Array.from(value, (char) => (char < " " || char === "\u007f" ? " " : char)).join("");

const TONES: Readonly<Record<Tag, Tone>> = {
  fatal: "danger",
  error: "danger",
  warn: "warning",
  info: "info",
  debug: "neutral",
  other: "neutral",
};
export const tagOf = (line: Line): Tag => line.level || "other";
export const glyphOf = (tag: Tag, config: Configuration): string => config[`${tag}Glyph`];

/** At most `bytes` bytes of the text, cut at a character. */
export function cutBytes(value: string, bytes: number): string {
  let out = value;
  while (Buffer.byteLength(out) > bytes) out = out.slice(0, Math.floor(out.length * 0.9));
  return out;
}

/** The lines around the chosen one, the chosen one marked with `>`. */
const excerpt = (tail: Tail, line: Line, before: number, after: number): string =>
  (tail.around(line.n, before, after).length === 0 ? [line] : tail.around(line.n, before, after))
    .map((item) => `${item.n === line.n ? ">" : " "} ${item.n}  ${item.text}`)
    .join("\n");

/** The composer text the ask button inserts: the template filled in, the whole cut to `askBytes`. */
export function question(tail: Tail, line: Line, config: Configuration): string {
  const filled = config.askTemplate
    .replaceAll("{level}", line.level || "line")
    .replaceAll("{source}", line.src)
    .replaceAll("{n}", String(line.n))
    .replaceAll("{message}", flat(line.text))
    .replaceAll("{context}", excerpt(tail, line, config.askContext, config.askContext));
  return cutBytes(filled, config.askBytes);
}

function detail(tail: Tail, line: Line, marked: boolean, config: Configuration, drawn: Drawn) {
  const tag = tagOf(line);
  const label = `${glyphOf(tag, config)} ${line.level || "line"} · line ${line.n}${tail.sources.length > 1 ? ` · ${line.src}` : ""}`;
  const children: Node[] = [
    text("facts", label.trim()),
    codeNode("context", "", excerpt(tail, line, config.contextLines, config.contextLines), drawn),
    button("client:insert:payload:ask", "Ask the agent about this line"),
    payload("ask", question(tail, line, config)),
    ...intent("copy", flat(line.text), "Copy line"),
    button(`mark:${line.n}`, marked ? "Remove bookmark" : "Bookmark this line"),
  ];
  return group("selected", clip(flat(line.text), 80), children);
}

const mark = (on: boolean) => (on ? "● " : "○ ");

export function panelChildren(view: View, config: Configuration, drawn: Drawn): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", view.notice.slice(0, 600)));
  const { tail } = view;
  if (!tail) {
    out.push(
      text(
        "idle",
        "Nothing is followed yet. Use /tail <file ...> or /tail <command> to follow log files or a command's output.",
      ),
    );
    return out;
  }
  const paused = view.pausedAt !== undefined;
  const filtering = view.filter.text !== "";
  const chips: { label: string; tone: Tone }[] = [
    { label: clip(tail.label, 40), tone: "info" },
    {
      label: paused
        ? `Paused · ${tail.seq - (view.pausedAt ?? 0)} new`
        : tail.ended
          ? `Ended (${tail.status})`
          : "Following",
      tone: paused ? "warning" : tail.ended ? "neutral" : "success",
    },
    ...TAGS.flatMap((tag) => {
      const count = view.counts[tag];
      return count ? [{ label: `${count} ${tag}`, tone: TONES[tag] }] : [];
    }),
    ...(tail.marks.size > 0
      ? [{ label: `${tail.marks.size} bookmarked`, tone: "neutral" as Tone }]
      : []),
    ...(filtering ? [{ label: `${view.matched} match`, tone: "neutral" as Tone }] : []),
  ];
  out.push(badgesNode("counts", chips.slice(0, 12), drawn));
  if (view.tails.length > 1)
    out.push(
      group(
        "tails",
        "Followed",
        view.tails.map((item) =>
          button(`tail:${item.id}`, `${mark(item === tail)}${clip(item.label, 40)}`),
        ),
      ),
    );
  out.push(
    group(
      "levels",
      "Levels",
      TAGS.map((tag) =>
        button(
          `level:${tag}`,
          view.levels.has(tag) ? `${glyphOf(tag, config)} ${tag}`.trim() : `${tag} off`,
        ),
      ),
    ),
    group(
      "filter",
      filtering
        ? `Filter: ${view.filter.regex ? "/" : ""}${clip(view.filter.text, 40)}${view.filter.regex ? "/" : ""}`
        : "Filter",
      [
        ...config.filters.map((preset, at) => button(`preset:${at}`, preset.name)),
        ...(filtering ? [button("filter:clear", "Clear filter")] : []),
        text(
          "filter-help",
          "Type /tail filter <text> or /tail regex <pattern> to narrow the lines.",
        ),
      ],
    ),
    group("actions", "Tail", [
      button(paused ? "resume" : "pause", paused ? "Resume" : "Pause"),
      button("refresh", "Refresh"),
      button("marks:toggle", view.marksOnly ? "Show all lines" : "Show bookmarks only"),
      ...(tail.ended ? [] : [button("stop", "Stop following")]),
    ]),
  );
  if (view.rows.length === 0)
    out.push(
      text(
        "none",
        view.marksOnly
          ? "No bookmarks yet: pick a line and bookmark it."
          : "No lines to show: change the levels or the filter.",
      ),
    );
  else {
    const many = tail.sources.length > 1;
    out.push(
      tableNode(
        "list",
        ["#", "level", ...(many ? ["file"] : []), "line"],
        view.rows.map((line) => [
          `${tail.marks.has(line.n) ? "★ " : ""}${line.n}`,
          `${glyphOf(tagOf(line), config)} ${line.level || ""}`.trim(),
          ...(many ? [line.src] : []),
          clip(flat(line.text), 200),
        ]),
        drawn,
      ),
      group(
        "pick",
        "Look at",
        view.rows.map((line) =>
          button(`pick:${line.n}`, `${line.n === view.selected ? "● " : ""}#${line.n}`),
        ),
      ),
    );
  }
  const chosen = view.selected === undefined ? undefined : tail.find(view.selected);
  if (chosen) out.push(detail(tail, chosen, tail.marks.has(chosen.n), config, drawn));
  return out;
}
