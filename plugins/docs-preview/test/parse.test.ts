import { describe, expect, it } from "vitest";
import { scanInline } from "../src/inline.ts";
import { linksOf, parseDoc, plainOf } from "../src/markdown.ts";

const kinds = (source: string) => parseDoc(source).blocks.map((block) => block.kind);

describe("inline text", () => {
  it("strips marks, keeps words and finds each kind of link", () => {
    const found = scanInline(
      '**bold** _it_ `code [x](y)` [a](a.md "t") ![i](p.png) <https://x.dev> <a href="b.md">bee</a> <img src="q.png" alt="Q"> https://bare.dev/p.',
      new Map(),
    );
    expect(found.plain.replace(/\uE000\d+\uE000/gu, "")).toBe(
      "bold it code [x](y) a i https://x.dev bee Q https://bare.dev/p.",
    );
    expect(found.links.map((link) => [link.target, link.image])).toEqual([
      ["a.md", false],
      ["p.png", true],
      ["https://x.dev", false],
      ["b.md", false],
      ["q.png", true],
      ["https://bare.dev/p", false],
    ]);
  });

  it("finds the picture inside a linked badge, and reference links", () => {
    const found = scanInline("[![build](b.svg)](ci.md) [see][r] [r]", new Map([["r", "ref.md"]]));
    expect(found.links.map((link) => [link.target, link.image, link.label])).toEqual([
      ["ci.md", false, "build"],
      ["b.svg", true, "build"],
      ["ref.md", false, "see"],
      ["ref.md", false, "r"],
    ]);
  });

  it("keeps parentheses in a destination and ignores brackets that are not links", () => {
    const found = scanInline("[w](https://x.dev/a_(b)) and [not] a link", new Map());
    expect(found.links.map((link) => link.target)).toEqual(["https://x.dev/a_(b)"]);
    expect(found.plain.replace(/\uE000\d+\uE000/gu, "")).toBe("w and [not] a link");
  });
});

describe("blocks", () => {
  it("reads headings (ATX and underlined) with GitHub-style, de-duplicated slugs", () => {
    const doc = parseDoc("# Hello, World!\n\nSub\n---\n\n## Hello, World!\n\n### `Code` & more");
    expect(doc.headings.map((heading) => [heading.level, heading.slug])).toEqual([
      [1, "hello-world"],
      [2, "sub"],
      [2, "hello-world-1"],
      [3, "code--more"],
    ]);
    expect(doc.anchors.has("hello-world-1")).toBe(true);
  });

  it("reads nested lists with tasks and numbers, a table with alignment and cells holding pipes", () => {
    const doc = parseDoc(
      "- a\n  - b\n    continued\n- [x] c\n\n| L | R |\n|:--|--:|\n| `a\\|b` | 2 |\n",
    );
    const [first, table] = doc.blocks;
    expect(
      first?.kind === "list" &&
        first.items.map((item) => [item.depth, plainOf(item.rich), item.task]),
    ).toEqual([
      [0, "a", ""],
      [1, "b continued", ""],
      [0, "c", "done"],
    ]);
    expect(
      table?.kind === "table" && [table.align, table.rows.map((row) => row.map(plainOf))],
    ).toEqual([["left", "right"], [["a|b", "2"]]]);
  });

  it("keeps fenced code whole (links inside are not links), skips front matter, comments and definitions", () => {
    const source =
      "---\ntitle: x\n---\n<!--\nhidden\n\nstill hidden -->\n```md\n[no](no.md)\n\n# not a heading\n```\n\n[r]: ref.md\n\n[yes][r]\n";
    const doc = parseDoc(source);
    expect(kinds(source)).toEqual(["code", "paragraph"]);
    expect(doc.blocks.flatMap(linksOf).map((link) => [link.target, link.line])).toEqual([
      ["ref.md", 16],
    ]);
    expect(doc.headings).toEqual([]);
  });

  it("makes a paragraph of only pictures an images block that keeps its links", () => {
    const doc = parseDoc(
      '<p align="center"><img src="logo.png" alt="Logo"></p>\n\n[![ci](b.svg)](ci.md)\n\nText ![x](a.png) here\n',
    );
    expect(doc.blocks.map((block) => block.kind)).toEqual([
      "images",
      "images",
      "paragraph",
      "images",
    ]);
    const badge = doc.blocks[1];
    expect(badge?.kind === "images" && badge.links.map((link) => link.target)).toEqual([
      "ci.md",
      "b.svg",
    ]);
  });

  it("reports the line of a link inside a multi-line paragraph", () => {
    const doc = parseDoc("one\ntwo [a](a.md)\nthree [b](b.md)\n");
    expect(doc.blocks.flatMap(linksOf).map((link) => link.line)).toEqual([2, 3]);
  });
});
