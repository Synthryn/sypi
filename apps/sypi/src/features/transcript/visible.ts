import { MARKDOWN_DEFAULTS, type RenderContext } from "@synthryn/sytui";
import { splitLong } from "../../ui/long-text.ts";
import { isVeryLong } from "../../ui/long-text-view.tsx";
import { segments, type Segment } from "./code-blocks.ts";

type Markup = NonNullable<RenderContext["markup"]>;
export type MarkdownNode = ReturnType<Markup["parseMarkdown"]>[number];

/** What turns a reply into the text a person sees: the parser, and the edits made before drawing. */
export interface View {
  readonly markup: Markup;
  readonly source: (prose: string) => string;
}

/** Prose as parsed, its drawn text, and where in that text each leaf of the tree starts. */
export interface Prose {
  readonly nodes: readonly MarkdownNode[];
  readonly text: string;
  readonly starts: ReadonlyMap<MarkdownNode, number>;
}

/** One part of a reply; `from` is where its text starts in the text of the whole reply. */
export type VisiblePart =
  | {
      readonly kind: "code";
      readonly part: Extract<Segment, { kind: "code" }>;
      readonly text: string;
      readonly from: number;
    }
  | {
      readonly kind: "prose";
      readonly source: string;
      readonly prose: Prose;
      readonly text: string;
      readonly from: number;
    };

export const codeOf = (node: MarkdownNode): string => node.text.replace(/\n$/u, "");

const plainOf = (nodes: readonly MarkdownNode[]): string =>
  nodes
    .map((node) => {
      if (node.kind === "text" || node.kind === "inlineCode") return node.text;
      if (node.kind === "softBreak") return " ";
      return node.kind === "hardBreak" ? "\n" : plainOf(node.children);
    })
    .join("");

export const imageLabel = (node: MarkdownNode): string =>
  MARKDOWN_DEFAULTS.imageLabel(plainOf(node.children));

const INLINE: ReadonlySet<MarkdownNode["kind"]> = new Set([
  "text",
  "inlineCode",
  "emphasis",
  "strong",
  "strikethrough",
  "link",
  "image",
  "softBreak",
  "hardBreak",
]);

function readProse(nodes: readonly MarkdownNode[]): Prose {
  const starts = new Map<MarkdownNode, number>();
  const out: string[] = [];
  let length = 0;
  const leaf = (node: MarkdownNode, text: string): void => {
    starts.set(node, length);
    out.push(text);
    length += text.length;
  };
  const walk = (children: readonly MarkdownNode[]): void => {
    children.forEach((node, at) => {
      // Blocks, items and cells stand apart on screen, so no match runs from one into the next.
      if (at > 0 && !INLINE.has(node.kind)) {
        out.push("\n");
        length++;
      }
      if (node.kind === "text" || node.kind === "inlineCode") leaf(node, node.text);
      else if (node.kind === "softBreak") leaf(node, " ");
      else if (node.kind === "hardBreak") leaf(node, "\n");
      else if (node.kind === "image") leaf(node, imageLabel(node));
      else if (node.kind === "codeBlock") leaf(node, codeOf(node));
      else walk(node.children);
    });
  };
  walk(nodes);
  return { nodes, text: out.join(""), starts };
}

/** A reply's parts as drawn, or `undefined` for one so long that it is drawn as its plain source. */
export function visibleParts(text: string, view: View): readonly VisiblePart[] | undefined {
  if (isVeryLong(text)) return undefined;
  let from = 0;
  return segments(text, false).map((part): VisiblePart => {
    const start = from;
    if (part.kind === "code") {
      from += part.block.code.length + 1;
      return { kind: "code", part, text: part.block.code, from: start };
    }
    const prose = readProse(view.markup.parseMarkdown(splitLong(view.source(part.text))));
    from += prose.text.length + 1;
    return { kind: "prose", source: part.text, prose, text: prose.text, from: start };
  });
}

/** The text of a reply's parts, which is what find searches and `from` counts in. */
export const partsText = (parts: readonly VisiblePart[]): string =>
  parts.map((part) => part.text).join("\n");

/** The text of a reply as a person reads it, without the characters that only format it. */
export function visibleText(text: string, view: View): string {
  const parts = visibleParts(text, view);
  return parts === undefined ? text : partsText(parts);
}
