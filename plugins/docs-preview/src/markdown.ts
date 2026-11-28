import { refKey, scanInline, type Link, type Refs } from "./inline.ts";

/** A link with the line of the document it stands on (from 1). */
export interface Found extends Link {
  readonly line: number;
}
/** Text without marks; each link is followed by MARK, its index in `links` and MARK. */
export interface Rich {
  readonly plain: string;
  readonly links: Found[];
}
export type Align = "left" | "right" | "center";
export interface Item {
  readonly depth: number;
  /** `-` for a bullet, `3.` for a numbered item. */
  readonly marker: string;
  readonly task: "" | "open" | "done";
  readonly rich: Rich;
}
export type Block =
  | { readonly kind: "heading"; readonly line: number; readonly level: number; readonly rich: Rich }
  | { readonly kind: "paragraph"; readonly line: number; readonly rich: Rich }
  | { readonly kind: "list"; readonly line: number; readonly items: readonly Item[] }
  | {
      readonly kind: "code";
      readonly line: number;
      readonly language: string;
      readonly text: string;
    }
  | {
      readonly kind: "table";
      readonly line: number;
      readonly header: readonly Rich[];
      readonly align: readonly Align[];
      readonly rows: readonly (readonly Rich[])[];
    }
  | { readonly kind: "quote"; readonly line: number; readonly paragraphs: readonly Rich[] }
  | { readonly kind: "rule"; readonly line: number }
  /** Pictures standing alone: `links` are all the links of the paragraph they came from. */
  | {
      readonly kind: "images";
      readonly line: number;
      readonly images: readonly Found[];
      readonly links: readonly Found[];
    };

export interface Heading {
  readonly level: number;
  readonly text: string;
  readonly slug: string;
  /** Index of the heading's block. */
  readonly block: number;
}
export interface Doc {
  readonly blocks: readonly Block[];
  readonly headings: readonly Heading[];
  /** Every name a `#anchor` may point at: heading slugs and HTML ids. */
  readonly anchors: ReadonlySet<string>;
  readonly lines: number;
}

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/u;
const ATX = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/u;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/u;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/u;
const QUOTE = /^ {0,3}>\s?(.*)$/u;
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;
const SETEXT = /^ {0,3}(=+|-+)\s*$/u;
const DEFINITION = /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+.*)?$/u;
const MAX_COLUMNS = 8;

export const slugOf = (plain: string) =>
  plain
    .replace(/\uE000\d+\uE000/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/gu, "-");

export const plainOf = (value: Rich) => value.plain.replace(/\uE000\d+\uE000/gu, "");

function rich(text: string, line: number, refs: Refs): Rich {
  const found = scanInline(text, refs);
  return {
    plain: found.plain.trim(),
    links: found.links.map((link) => ({
      ...link,
      line: line + text.slice(0, link.at).split("\n").length - 1,
    })),
  };
}

function cells(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let ticks = false;
  const text = line.trim().replace(/^\|/u, "");
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    if (char === "\\" && text[at + 1] === "|") {
      current += "|";
      at++;
    } else if (char === "`") {
      ticks = !ticks;
      current += char;
    } else if (char === "|" && !ticks) {
      out.push(current.trim());
      current = "";
    } else current += char;
  }
  if (current.trim() !== "" || !/\|\s*$/u.test(line)) out.push(current.trim());
  return out;
}

const alignOf = (cell: string): Align =>
  cell.startsWith(":")
    ? cell.endsWith(":")
      ? "center"
      : "left"
    : cell.endsWith(":")
      ? "right"
      : "left";

/** Link definitions (`[name]: target`) outside code, and the HTML ids a document names. */
function prepass(lines: readonly string[]): { refs: Map<string, string>; ids: string[] } {
  const refs = new Map<string, string>();
  const ids: string[] = [];
  let fence = "";
  for (const line of lines) {
    const found = FENCE.exec(line);
    if (found) {
      const mark = found[2] as string;
      if (fence === "") fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && /^\s*\S+\s*$/u.test(line))
        fence = "";
      continue;
    }
    if (fence !== "") continue;
    const definition = DEFINITION.exec(line);
    if (definition && !refs.has(refKey(definition[1] as string)))
      refs.set(refKey(definition[1] as string), definition[2] as string);
    for (const id of line.matchAll(/<[a-z][^>]*?\s(?:id|name)\s*=\s*["']([^"']+)["']/giu))
      ids.push(id[1] as string);
  }
  return { refs, ids };
}

export function parseDoc(source: string): Doc {
  const lines = source.replace(/^\uFEFF/u, "").split(/\r?\n/u);
  const { refs, ids } = prepass(lines);
  const blocks: Block[] = [];
  const total = lines.length;
  const at = (index: number) => lines[index] ?? "";
  const blank = (index: number) => at(index).trim() === "";
  const tableAt = (index: number) =>
    at(index).includes("|") &&
    DELIMITER.test(at(index + 1)) &&
    at(index + 1).includes("-") &&
    cells(at(index)).length === cells(at(index + 1)).length;
  const startsBlock = (index: number) =>
    FENCE.test(at(index)) ||
    ATX.test(at(index)) ||
    HR.test(at(index)) ||
    QUOTE.test(at(index)) ||
    ITEM.test(at(index)) ||
    at(index).trimStart().startsWith("<!--") ||
    tableAt(index);
  let i = 0;
  if (at(0).trim() === "---") {
    const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/u.test(line));
    if (end > 0) i = end + 1;
  }
  while (i < total) {
    const line = at(i);
    if (blank(i)) {
      i++;
      continue;
    }
    if (line.trimStart().startsWith("<!--")) {
      while (i < total && !at(i).includes("-->")) i++;
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent = "", mark = "```", language = ""] = fence;
      const body: string[] = [];
      const start = i;
      for (i++; i < total; i++) {
        const text = at(i);
        const close = text.trim();
        if (
          close.startsWith(mark[0] as string) &&
          close.length >= mark.length &&
          close.replaceAll(mark[0] as string, "") === ""
        )
          break;
        body.push(text.startsWith(indent) ? text.slice(indent.length) : text.trimStart());
      }
      i++;
      blocks.push({ kind: "code", line: start + 1, language, text: body.join("\n") });
      continue;
    }
    const heading = ATX.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        line: i + 1,
        level: (heading[1] as string).length,
        rich: rich(heading[2] ?? "", i + 1, refs),
      });
      i++;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ kind: "rule", line: i + 1 });
      i++;
      continue;
    }
    if (DEFINITION.test(line)) {
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const start = i;
      const paragraphs: string[][] = [[]];
      for (; i < total && QUOTE.test(at(i)); i++) {
        const text = (QUOTE.exec(at(i)) as RegExpExecArray)[1]?.replace(/^(?:>\s?)+/u, "") ?? "";
        if (text.trim() === "") paragraphs.push([]);
        else paragraphs.at(-1)?.push(text);
      }
      blocks.push({
        kind: "quote",
        line: start + 1,
        paragraphs: paragraphs
          .filter((part) => part.length > 0)
          .map((part) => rich(part.join("\n"), start + 1, refs)),
      });
      continue;
    }
    if (tableAt(i)) {
      const start = i;
      const header = cells(line).slice(0, MAX_COLUMNS);
      const align = cells(at(i + 1))
        .slice(0, MAX_COLUMNS)
        .map(alignOf);
      const rows: Rich[][] = [];
      for (i += 2; i < total && !blank(i) && at(i).includes("|"); i++) {
        const row = cells(at(i)).slice(0, MAX_COLUMNS);
        rows.push(header.map((_, column) => rich(row[column] ?? "", i + 1, refs)));
      }
      blocks.push({
        kind: "table",
        line: start + 1,
        header: header.map((cell) => rich(cell, start + 1, refs)),
        align,
        rows,
      });
      continue;
    }
    if (ITEM.test(line)) {
      const start = i;
      const raw: { indent: number; marker: string; text: string; line: number }[] = [];
      while (i < total) {
        const found = ITEM.exec(at(i));
        if (found) {
          raw.push({
            indent: (found[1] as string).replaceAll("\t", "    ").length,
            marker: /^\d/u.test(found[2] as string) ? `${parseInt(found[2] as string, 10)}.` : "-",
            text: found[3] as string,
            line: i + 1,
          });
          i++;
        } else if (blank(i)) {
          let next = i;
          while (next < total && blank(next)) next++;
          if (
            next < total &&
            (ITEM.test(at(next)) || /^\s{2,}\S/u.test(at(next))) &&
            !FENCE.test(at(next))
          )
            i = next;
          else break;
        } else if (!FENCE.test(at(i)) && (/^\s{2,}\S/u.test(at(i)) || !startsBlock(i))) {
          const last = raw.at(-1);
          if (last) last.text += `\n${at(i).trim()}`;
          i++;
        } else break;
      }
      const stack: number[] = [];
      blocks.push({
        kind: "list",
        line: start + 1,
        items: raw.map((item): Item => {
          while (stack.length > 0 && item.indent < (stack.at(-1) as number)) stack.pop();
          if (stack.length === 0 || item.indent > (stack.at(-1) as number)) stack.push(item.indent);
          const task = /^\[([ xX])\]\s+/u.exec(item.text);
          return {
            depth: stack.length - 1,
            marker: item.marker,
            task: task ? (task[1] === " " ? "open" : "done") : "",
            rich: rich(task ? item.text.slice(task[0].length) : item.text, item.line, refs),
          };
        }),
      });
      continue;
    }
    const start = i;
    const paragraph = [line];
    let setext = 0;
    for (i++; i < total && !blank(i); i++) {
      const found = SETEXT.exec(at(i));
      if (found) {
        setext = (found[1] as string).startsWith("=") ? 1 : 2;
        i++;
        break;
      }
      if (startsBlock(i)) break;
      paragraph.push(at(i));
    }
    const text = rich(paragraph.map((part) => part.trim()).join("\n"), start + 1, refs);
    if (setext > 0) {
      blocks.push({ kind: "heading", line: start + 1, level: setext, rich: text });
      continue;
    }
    const pictures = text.links.filter((link) => link.image);
    const words = plainOf(text).replace(/\s+/gu, "");
    if (
      pictures.length > 0 &&
      words === pictures.map((link) => link.label.replace(/\s+/gu, "")).join("")
    )
      blocks.push({ kind: "images", line: start + 1, images: pictures, links: text.links });
    else {
      blocks.push({ kind: "paragraph", line: start + 1, rich: text });
      if (pictures.length > 0)
        blocks.push({ kind: "images", line: start + 1, images: pictures, links: [] });
    }
  }
  const seen = new Map<string, number>();
  const anchors = new Set<string>(ids);
  const headings: Heading[] = [];
  blocks.forEach((block, index) => {
    if (block.kind !== "heading") return;
    const base = slugOf(block.rich.plain);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const slug = count === 0 ? base : `${base}-${count}`;
    anchors.add(slug);
    headings.push({ level: block.level, text: plainOf(block.rich), slug, block: index });
  });
  return { blocks, headings, anchors, lines: total };
}

/** Every link of a block, in reading order. */
export function linksOf(block: Block): readonly Found[] {
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return block.rich.links;
    case "list":
      return block.items.flatMap((item) => item.rich.links);
    case "table":
      return [...block.header, ...block.rows.flat()].flatMap((cell) => cell.links);
    case "quote":
      return block.paragraphs.flatMap((part) => part.links);
    case "images":
      return block.links;
    default:
      return [];
  }
}
