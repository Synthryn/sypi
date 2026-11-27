import type { ViewDelivery } from "../../runtime/plugin-views.ts";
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
    const gap = parts[at + 1];
    const next = parts[at + 2];
    const word = gap === " " && next !== undefined && next !== "" && !tones.has(next);
    out.push({ text: word ? `${part} ${next}` : part, tone });
    if (word) at += 2;
  }
  flush();
  return out.length === 0 ? [{ text: line }] : out;
}

/** Whether the button's label names something that cannot be undone. */
export function isDestructive(label: string, config: PluginViewsConfig): boolean {
  const first = label.trim().toLowerCase().split(/\s+/u)[0] ?? "";
  return words(config.destructiveWords).some((word) => word.toLowerCase() === first);
}

const CELL_SPLIT = /\s{2,}|\s·\s/u;

/**
 * The cells of a list of one-line texts when they are a table: at least two rows that split
 * (on two spaces or a middle dot) into the same number, two to eight, of cells.
 */
export function tableOf(texts: readonly string[]): readonly (readonly string[])[] | undefined {
  if (texts.length < 2 || texts.some((text) => text.includes("\n"))) return undefined;
  const rows = texts.map((text) =>
    text
      .trim()
      .split(CELL_SPLIT)
      .filter((cell) => cell !== ""),
  );
  const width = rows[0]?.length ?? 0;
  return width >= 2 && width <= 8 && rows.every((row) => row.length === width) ? rows : undefined;
}

/** Column widths in cells for `rows` (and `header`), none wider than `cap`. */
export function columnWidths(
  rows: readonly (readonly string[])[],
  header: readonly string[] = [],
  cap = 36,
): readonly number[] {
  const all = header.length === 0 ? rows : [header, ...rows];
  const count = all.reduce((most, row) => Math.max(most, row.length), 0);
  return Array.from({ length: count }, (_, column) =>
    Math.min(
      cap,
      all.reduce((most, row) => Math.max(most, (row[column] ?? "").length), 0),
    ),
  );
}

export interface ShownDelivery {
  readonly delivery: ViewDelivery;
  /** How many older panels of the same package view this one replaces on screen. */
  readonly earlier: number;
}

const keyOf = ({ deliveryId, delivery }: ViewDelivery): string =>
  delivery.kind === "notification"
    ? deliveryId
    : `${delivery.view.scope.pluginId}/${delivery.view.scope.viewId}`;

/**
 * One entry per package view: the newest delivery of it, with the count of its older ones, so
 * repeating a command never stacks stale panels (their buttons are spent anyway). Notices stay.
 */
export function newestPerView(deliveries: readonly ViewDelivery[]): readonly ShownDelivery[] {
  const last = new Map<string, number>();
  const count = new Map<string, number>();
  deliveries.forEach((delivery, at) => {
    last.set(keyOf(delivery), at);
    count.set(keyOf(delivery), (count.get(keyOf(delivery)) ?? 0) + 1);
  });
  return deliveries.flatMap((delivery, at) =>
    last.get(keyOf(delivery)) === at
      ? [{ delivery, earlier: (count.get(keyOf(delivery)) ?? 1) - 1 }]
      : [],
  );
}
