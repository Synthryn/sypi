import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { ButtonTone } from "./controls.tsx";
import { asksApproval } from "./approval.ts";
import { isHiddenNode } from "./payloads.ts";
import type { PluginViewsConfig } from "../../config/domains/plugin-views.ts";

export type Tone = "success" | "danger" | "warning" | "info";

/** A stretch of one line: plain, or a status chip (a glyph and the word after it). */
export interface Segment {
  readonly text: string;
  readonly tone?: Tone;
}

const words = (text: string): string[] => text.split(/[\s,]+/u).filter((word) => word !== "");

/** Each glyph the settings name, with the tone of the chip it starts. */
export function glyphTones(config: PluginViewsConfig): ReadonlyMap<string, Tone> {
  const tones = new Map<string, Tone>();
  const add = (list: string, tone: Tone): void => {
    for (const glyph of words(list)) tones.set(glyph, tone);
  };
  add(config.infoGlyphs, "info");
  add(config.warningGlyphs, "warning");
  add(config.dangerGlyphs, "danger");
  add(config.successGlyphs, "success");
  return tones;
}

/** Words a status glyph's chip may hold before the line is read as a sentence. */
const MAX_LABEL_WORDS = 3;

/** One line cut into plain text and chips; a line with no status glyph is a single plain segment. */
export function segmentsOf(line: string, tones: ReadonlyMap<string, Tone>): readonly Segment[] {
  const parts = line.split(/(\s+)/u);
  const out: Segment[] = [];
  let plain = "";
  const flush = (): void => {
    if (plain.trim() !== "") out.push({ text: plain.trim() });
    plain = "";
  };
  for (let at = 0; at < parts.length; at++) {
    const part = parts[at] ?? "";
    const tone = tones.get(part);
    if (tone === undefined) {
      plain += part;
      continue;
    }
    flush();
    // The words after the glyph, up to a double space or a middle dot, are its label: "⚠ Not ready", "● Hooks on". A longer run is a sentence, so the glyph stands alone before it.
    const label: string[] = [];
    let end = at;
    while (parts[end + 1] === " " && parts[end + 2] !== undefined) {
      const next = parts[end + 2] ?? "";
      if (next === "" || next === "·" || tones.has(next)) break;
      label.push(next);
      end += 2;
    }
    const sentence = label.length > MAX_LABEL_WORDS;
    out.push({ text: sentence ? part : [part, ...label].join(" "), tone });
    if (!sentence) at = end;
  }
  flush();
  return out.length === 0 ? [{ text: line }] : out;
}

/** Whether the button's label names something that cannot be undone. */
export function isDestructive(label: string, config: PluginViewsConfig): boolean {
  const first = label.trim().toLowerCase().split(/\s+/u)[0] ?? "";
  return words(config.destructiveWords).some((word) => word.toLowerCase() === first);
}

/**
 * The look the host gives a button: the package's `emphasis`, else danger for a destructive word,
 * primary for the view's one, else secondary.
 */
export const toneOf = (
  button: PublicClientNode,
  primary: string | undefined,
  config: PluginViewsConfig,
): ButtonTone =>
  button.kind === "button" && button.emphasis !== undefined
    ? button.emphasis
    : isDestructive(button.kind === "button" ? button.label : "", config)
      ? "danger"
      : button.nodeId === primary
        ? "primary"
        : "secondary";

const CELL_SPLIT = /\s{2,}|\s·\s/u;
/** A lone row is aligned output only when spaced into columns; `a · b · c` there is a sentence. */
const LONE_SPLIT = /\s{2,}/u;

/**
 * The cells of a list of one-line texts when they are a table: at least two rows that split
 * (on two spaces or a middle dot) into the same number, two to eight, of cells. A lone row is
 * a table only when two or more spaces split it into three or more cells, so a sentence with one
 * double space, or a status line of middle dots, stays text.
 */
export function tableOf(texts: readonly string[]): readonly (readonly string[])[] | undefined {
  if (texts.length < 1 || texts.some((text) => text.includes("\n"))) return undefined;
  const rows = texts.map((text) =>
    text
      .trim()
      .split(texts.length === 1 ? LONE_SPLIT : CELL_SPLIT)
      .filter((cell) => cell !== ""),
  );
  const width = rows[0]?.length ?? 0;
  const least = texts.length === 1 ? 3 : 2;
  return width >= least && width <= 8 && rows.every((row) => row.length === width)
    ? rows
    : undefined;
}

/** Columns a chip adds around its text (`px-chip-x` on both sides) and a gap between segments. */
const CHIP_PADDING = 2;

/** Cells a line takes when drawn: its segments' text, the padding of each chip, one gap between segments. */
export function lineWidth(line: string, tones: ReadonlyMap<string, Tone>): number {
  const parts = segmentsOf(line, tones);
  return (
    parts.reduce(
      (sum, part) => sum + part.text.length + (part.tone === undefined ? 0 : CHIP_PADDING),
      0,
    ) +
    parts.length -
    1
  );
}

/** Column widths in cells for `rows` (and `header`), none wider than `cap`; `measure` sizes a cell (its text length by default). */
export function columnWidths(
  rows: readonly (readonly string[])[],
  header: readonly string[] = [],
  cap = 36,
  measure: (cell: string) => number = (cell) => cell.length,
): readonly number[] {
  const all = header.length === 0 ? rows : [header, ...rows];
  const count = all.reduce((most, row) => Math.max(most, row.length), 0);
  return Array.from({ length: count }, (_, column) =>
    Math.min(
      cap,
      all.reduce((most, row) => Math.max(most, measure(row[column] ?? "")), 0),
    ),
  );
}

/** One place per view whatever its revision (a notice is its own): what a republish must not remount. */
export const keyOf = ({ deliveryId, delivery }: ViewDelivery): string =>
  delivery.kind === "notification"
    ? deliveryId
    : `${delivery.view.scope.pluginId}/${delivery.view.scope.viewId}`;

/**
 * One entry per package view: its newest delivery. Publishing a view again replaces the one on
 * screen (the old buttons are spent anyway), so it is never listed as history. Notices stay.
 */
export function newestPerView(deliveries: readonly ViewDelivery[]): readonly ViewDelivery[] {
  const last = new Map<string, number>();
  deliveries.forEach((delivery, at) => last.set(keyOf(delivery), at));
  // A view whose newest publication is blank has nothing to show: that is how a package withdraws it.
  return deliveries.filter(
    (delivery, at) =>
      last.get(keyOf(delivery)) === at &&
      !(
        delivery.delivery.kind !== "notification" &&
        delivery.delivery.view.root.kind === "text" &&
        delivery.delivery.view.root.text.trim() === ""
      ),
  );
}

/**
 * Whether `delivery` is a view of a package named in the `pluginViews.dockedPanels` list. One that asks for
 * approval is not docked meanwhile: a sidebar may cut it, and all of it has to be shown.
 */
export function isDocked(ids: string, delivery: ViewDelivery): boolean {
  const { delivery: shown } = delivery;
  return (
    shown.kind !== "notification" &&
    !asksApproval(shown.view.root) &&
    ids.split(",").some((id) => id.trim() === shown.view.scope.pluginId)
  );
}

/** A package's text cut into plain stretches and fenced code (a language, then optionally the number of the first line). */
export type Block =
  | { readonly code: false; readonly text: string }
  | {
      readonly code: true;
      readonly text: string;
      readonly language: string;
      readonly firstLine: number | undefined;
    };

/** Splits `text` at its ``` fences; an unclosed fence runs to the end of the text. */
export function blocksOf(text: string): readonly Block[] {
  if (!text.includes("```")) return [{ code: false, text }];
  const blocks: Block[] = [];
  let plain: string[] = [];
  let code: string[] | undefined;
  let info = "";
  const closeCode = (): void => {
    const [language = "", first] = info.trim().split(/\s+/u);
    const firstLine = first !== undefined && /^\d+$/u.test(first) ? Number(first) : undefined;
    blocks.push({
      code: true,
      text: (code ?? []).join("\n"),
      language,
      firstLine,
    });
    code = undefined;
  };
  for (const line of text.split("\n")) {
    if (code === undefined && line.startsWith("```")) {
      if (plain.length > 0) blocks.push({ code: false, text: plain.join("\n") });
      plain = [];
      code = [];
      info = line.slice(3);
    } else if (code !== undefined && line.startsWith("```")) closeCode();
    else if (code !== undefined) code.push(line);
    else plain.push(line);
  }
  if (code !== undefined) closeCode();
  if (plain.length > 0) blocks.push({ code: false, text: plain.join("\n") });
  return blocks;
}

const plain = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Whether two titles say the same thing: equal, or one the other plus a few letters (a plural). */
export function sameTitle(a: string, b: string): boolean {
  const [x, y] = [plain(a), plain(b)];
  if (x === "" || y === "") return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return long.startsWith(short) && long.length - short.length <= 2;
}

/** The children of a group, with each run of buttons gathered into one row. */
export function runsOf(
  children: readonly PublicClientNode[],
): readonly (readonly PublicClientNode[])[] {
  const runs: PublicClientNode[][] = [];
  for (const child of children) {
    const last = runs.at(-1);
    if (last !== undefined && child.kind === "button" && last[0]?.kind === "button")
      last.push(child);
    else runs.push([child]);
  }
  return runs;
}

/** First words of buttons that look around or step away: never a view's one commit action. */
const QUIET = new Set([
  "refresh",
  "reload",
  "cancel",
  "close",
  "dismiss",
  "back",
  "open",
  "view",
  "show",
  "hide",
  "copy",
  "edit",
  "more",
  "retry",
  "skip",
]);

/** Every run of buttons in a view, however deep. */
function buttonRuns(node: PublicClientNode, out: PublicClientNode[][] = []): PublicClientNode[][] {
  if (node.kind !== "group") return out;
  for (const run of runsOf(node.children.filter((child) => !isHiddenNode(child)))) {
    if (run[0]?.kind === "button") out.push([...run]);
    else for (const child of run) buttonRuns(child, out);
  }
  return out;
}

const DECLINES = new Set(["discard", "cancel", "deny", "reject", "decline", "dismiss", "skip"]);
const firstWord = (button: PublicClientNode): string =>
  (button.kind === "button" ? button.label : "").trim().toLowerCase().split(/\s+/u)[0] ?? "";

/**
 * The one button of a view drawn as primary: the first affirmative button of the view's only run
 * of buttons. A view with several runs (row actions repeated per item) or only looking-around
 * buttons (Refresh, Open) has none, so a panel never shows rows of accent buttons. The exception
 * is a staged request waiting for an answer: the only run that is an affirmative button followed by
 * a decline (Post, Discard) is the primary, however much else the view holds.
 */
export function primaryButtonId(node: PublicClientNode): string | undefined {
  const runs = buttonRuns(node);
  // A button the package marked primary is the view's one: no second is derived from the words.
  const marked = runs.flat().find((b) => b.kind === "button" && b.emphasis === "primary");
  if (marked !== undefined) return marked.nodeId;
  const affirmative = (button: PublicClientNode) =>
    button.kind === "button" && !QUIET.has(firstWord(button));
  const only = runs.length === 1 ? runs[0] : undefined;
  const found = only?.find(affirmative);
  if (found !== undefined || only !== undefined) return found?.nodeId;
  const asks = runs.filter(
    ([yes, no, ...rest]) =>
      yes !== undefined &&
      no !== undefined &&
      rest.length === 0 &&
      affirmative(yes) &&
      DECLINES.has(firstWord(no)),
  );
  return asks.length === 1 ? asks[0]?.[0]?.nodeId : undefined;
}
