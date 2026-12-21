import type { Configuration } from "./config.ts";
import { classify, inspect, type Target } from "./links.ts";
import type { Library } from "./library.ts";
import { plainOf, type Block, type Doc, type Found, type Rich } from "./markdown.ts";
import { tableNode, type Drawn, type Node } from "./nodes.ts";
import { clip } from "@synthryn/sypi/sdk/host";

/** A link of the page, numbered in reading order. */
export interface PageLink {
  readonly n: number;
  readonly target: string;
  readonly label: string;
  readonly to: Target;
  /** Why a local link goes nowhere; empty when it is fine. */
  readonly problem: string;
}
export interface Page {
  readonly nodes: Node[];
  /** Index of the first block not on the page; the document's length when the page is the last. */
  readonly next: number;
  readonly links: readonly PageLink[];
}
export interface Context {
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly library: Library;
  readonly path: string;
  readonly doc: Doc;
}

/** Bytes a page may weigh (the frame holds 64 KiB) and the nodes it may hold (a group holds 32). */
const BUDGET = 30_000;
const NODE_BUDGET = 30;
const TEXT_CHARS = 4000;
/** Plain spaces are narrow in the proportional face: em spaces make list levels read. */
const INDENT = "\u2003\u2003";

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });

const fenced = (code: string, language: string) => {
  const longest = Math.max(2, ...[...code.matchAll(/`+/gu)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${code}\n${fence}`;
};

export function renderPage(ctx: Context, start: number): Page {
  const { config, doc, drawn, library } = ctx;
  const links: PageLink[] = [];
  const numbers = new Map<string, number>();
  const listed = new Map<string, string[]>();
  const number = (link: Found): number => {
    const key = link.target.trim();
    const known = numbers.get(key);
    if (known !== undefined) return known;
    const to = classify(link.target, ctx.path);
    const found = to.kind === "file" ? inspect(library, config, to, false, listed) : undefined;
    links.push({
      n: links.length + 1,
      target: key,
      label: link.label === "" ? key : link.label,
      to,
      problem: found?.why ?? "",
    });
    numbers.set(key, links.length);
    return links.length;
  };
  const fill = (rich: Rich): string =>
    clip(
      rich.plain.replace(/\uE000(\d+)\uE000/gu, (_, index: string) => {
        const link = rich.links[+index];
        if (!link || link.image) return "";
        const n = number(link);
        return config.linkNumbers ? ` [${n}]` : "";
      }),
      TEXT_CHARS,
    );

  const picture = (image: Found): string | undefined => {
    const to = classify(image.target, ctx.path);
    if (!config.showImages || !drawn.image || to.kind !== "file" || to.outside) return undefined;
    return library.picture(to.path, config);
  };

  function render(block: Block, id: string): Node[] {
    switch (block.kind) {
      case "heading":
        return [
          text(id, `${config.headingGlyphs[block.level - 1] ?? ""} ${plainOf(block.rich)}`.trim()),
        ];
      case "paragraph":
        return [text(id, fill(block.rich))];
      case "list": {
        const lines: string[] = [];
        let size = 0;
        for (const item of block.items) {
          const glyph =
            item.task === "done"
              ? (config.taskGlyphs[1] ?? "")
              : item.task === "open"
                ? (config.taskGlyphs[0] ?? "")
                : item.marker === "-"
                  ? config.bulletGlyph
                  : item.marker;
          const line =
            `${INDENT.repeat(Math.min(item.depth, 4))}${glyph} ${fill(item.rich)}`.trimEnd();
          if (size + line.length > 6000 && lines.length > 0) {
            lines.push(`… ${block.items.length - lines.length} more items`);
            break;
          }
          size += line.length;
          lines.push(line);
        }
        return [text(id, lines.join("\n"))];
      }
      case "code": {
        const lines = block.text.split("\n");
        const shown = clip(lines.slice(0, config.codeLines).join("\n"), 12_000);
        const code: Node = drawn.code
          ? { kind: "code", nodeId: id, language: block.language, text: shown }
          : text(id, fenced(shown, block.language));
        return lines.length > config.codeLines
          ? [code, text(`${id}.more`, `… ${lines.length - config.codeLines} more lines`)]
          : [code];
      }
      case "table": {
        const rows = block.rows.slice(0, config.tableRows).map((row) => row.map(fill));
        const { node: table, shown } = tableNode(
          id,
          block.header.map((cell, at) => ({
            label: plainOf(cell),
            align: block.align[at] ?? "left",
          })),
          rows,
          drawn,
        );
        return block.rows.length > shown
          ? [table, text(`${id}.more`, `… ${block.rows.length - shown} more rows`)]
          : [table];
      }
      case "quote":
        return [
          text(
            id,
            block.paragraphs
              .map((part) => `${config.quoteGlyph} ${fill(part)}`.trimEnd())
              .join(`\n${config.quoteGlyph}\n`),
          ),
        ];
      case "rule":
        return config.ruleText === "" ? [] : [text(id, config.ruleText)];
      case "images":
        return block.images.map((image, at): Node => {
          const path = picture(image);
          const alt = image.label === "" ? image.target : image.label;
          if (path !== undefined) return { kind: "image", nodeId: `${id}.${at}`, path, alt };
          const to = classify(image.target, ctx.path);
          const local = to.kind === "file" && !to.outside;
          const why = local
            ? inspect(library, config, to, true, listed)
              ? "not found"
              : "not drawn"
            : "";
          const n = to.kind === "external" ? number(image) : undefined;
          return text(
            `${id}.${at}`,
            `[image: ${alt}${n !== undefined && config.linkNumbers ? ` [${n}]` : ""}${why === "" ? "" : ` — ${why}`}]`,
          );
        });
    }
  }

  const nodes: Node[] = [];
  let bytes = 0;
  let index = start;
  for (; index < doc.blocks.length && index - start < config.blocksShown; index++) {
    const before = links.length;
    const made = render(doc.blocks[index] as Block, `b${index}`);
    const size = Buffer.byteLength(JSON.stringify(made));
    if (index > start && (bytes + size > BUDGET || nodes.length + made.length > NODE_BUDGET)) {
      links.length = before;
      for (const [key, n] of numbers) if (n > before) numbers.delete(key);
      break;
    }
    nodes.push(...made);
    bytes += size;
  }
  return { nodes, next: index, links };
}
