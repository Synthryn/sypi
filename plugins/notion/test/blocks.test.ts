import { describe, expect, it } from "vitest";
import type { Block } from "../src/api.ts";
import { batches, blockCount, richText, toBlocks } from "../src/blocks.ts";
import { inline, render, toMarkdown } from "../src/markdown.ts";
import { BLOCKS, NESTED, SUB, block, rich } from "./fixtures.ts";

/** What the API client builds: each block with the children fetched for it. */
const attach = (item: Record<string, unknown>): Block => ({
  ...item,
  ...(item["has_children"] === true && item["type"] !== "child_page"
    ? { children: ((NESTED[String(item["id"])] ?? []) as Record<string, unknown>[]).map(attach) }
    : {}),
});
const markdown = toMarkdown(render(BLOCKS.map((item) => attach(item))));

describe("blocks to Markdown", () => {
  it("renders headings, annotations and links", () => {
    expect(markdown).toContain("# Roadmap");
    expect(markdown).toContain("## Plans");
    expect(markdown).toContain("### Details");
    expect(markdown).toContain(
      "Plain **bold** *italic* ~~gone~~ `code` and a [link](https://example.org/x)",
    );
  });

  it("nests lists, to-dos and children under their parent", () => {
    expect(markdown).toContain("- First bullet\n  - Child bullet\n    - [ ] Grandchild");
    expect(markdown).toContain("  Explained under the bullet");
    expect(markdown).toContain("1. One\n2. Two");
    expect(markdown).toContain("- [x] Ship it\n- [ ] Test it");
    expect(markdown).toContain("- More\n\n  Hidden detail");
  });

  it("renders quotes (with their children), callouts, code, dividers and equations", () => {
    expect(markdown).toContain("> Wise words\n\n> Quoted child");
    expect(markdown).toContain("> ⚠️ Careful");
    expect(markdown).toContain("```python\nprint('hi')\nprint('there')\n```");
    expect(markdown).toContain("```\nplain words\n```");
    expect(markdown).toContain("\n---\n");
    expect(markdown).toContain("$$\nE = mc^2\n$$");
  });

  it("renders a table with its header row, escaping pipes", () => {
    expect(markdown).toContain("| Name | Score |\n| --- | --- |\n| Ana | 9 \\| 10 |\n| Bo |  |");
    const table = render(BLOCKS.map((item) => attach(item))).find((s) => s.kind === "table");
    expect(table).toEqual({
      kind: "table",
      header: true,
      columns: ["Name", "Score"],
      rows: [
        ["Ana", "9 | 10"],
        ["Bo", ""],
      ],
    });
  });

  it("links subpages, databases, bookmarks, pictures and files; flattens columns; names what it cannot draw", () => {
    const id = SUB.replaceAll("-", "");
    expect(markdown).toContain(`[Page: Sub page](https://www.notion.so/${id})`);
    expect(markdown).toContain("[Database: Tasks](https://www.notion.so/");
    expect(markdown).toContain(`[Linked page](https://www.notion.so/${id})`);
    expect(markdown).toContain("[https://example.org/read](https://example.org/read)");
    expect(markdown).toContain("![A picture](https://example.org/a.png)");
    expect(markdown).toContain("[spec.pdf](https://files.example.org/f.pdf)");
    expect(markdown).toContain("In a column");
    expect(markdown).toContain("[Unsupported Notion block: ai_block]");
    expect(markdown).not.toContain("table_of_contents");
  });

  it("keeps code and tables apart from the text around them", () => {
    const kinds = render(BLOCKS.map((item) => attach(item))).map((segment) => segment.kind);
    expect(kinds).toContain("code");
    expect(kinds).toContain("table");
    expect(kinds[0]).toBe("text");
  });

  it("numbers each run of numbered items from one", () => {
    const items = [1, 2].flatMap(() => [
      block("numbered_list_item", { rich_text: [rich("a")] }),
      block("numbered_list_item", { rich_text: [rich("b")] }),
      block("paragraph", { rich_text: [rich("gap")] }),
    ]);
    expect(toMarkdown(render(items))).toContain("1. a\n2. b\n\ngap\n\n1. a");
  });

  it("keeps the spaces around a marked word outside its marks", () => {
    expect(inline([rich(" bold ", { bold: true }), rich("x")])).toBe(" **bold** x");
  });
});

const types = (list: unknown[]) => (list as { type: string }[]).map((item) => item.type);

describe("Markdown to blocks", () => {
  it("builds headings, quotes, dividers, equations, images and paragraphs", () => {
    const made = toBlocks(
      "# One\n## Two\n#### Four\n\nA line\ncontinued\n\n> quoted\n> more\n\n---\n\n$$\nx^2\n$$\n\n![alt](https://e.org/i.png)",
    );
    expect(types(made)).toEqual([
      "heading_1",
      "heading_2",
      "heading_3",
      "paragraph",
      "quote",
      "divider",
      "equation",
      "image",
    ]);
    expect(made[3]).toMatchObject({
      paragraph: { rich_text: [{ text: { content: "A line\ncontinued" } }] },
    });
    expect(made[4]).toMatchObject({
      quote: { rich_text: [{ text: { content: "quoted\nmore" } }] },
    });
    expect(made[6]).toMatchObject({ equation: { expression: "x^2" } });
    expect(made[7]).toMatchObject({
      image: { type: "external", external: { url: "https://e.org/i.png" } },
    });
  });

  it("builds nested lists and to-dos, two levels deep at most", () => {
    const made = toBlocks(
      "- a\n  - b\n    - c\n      - d\n- [x] done\n- [ ] open\n1. one\n2) two\n   continued under two",
    );
    expect(types(made)).toEqual([
      "bulleted_list_item",
      "to_do",
      "to_do",
      "numbered_list_item",
      "numbered_list_item",
    ]);
    const a = made[0] as { bulleted_list_item: { children: Record<string, unknown>[] } };
    const [b] = a.bulleted_list_item.children as { bulleted_list_item: { children: unknown[] } }[];
    // c and d both hang below b: Notion takes two levels of nesting in one request.
    expect(types(b?.bulleted_list_item.children ?? [])).toEqual([
      "bulleted_list_item",
      "bulleted_list_item",
    ]);
    expect(made[1]).toMatchObject({ to_do: { checked: true } });
    expect(made[2]).toMatchObject({ to_do: { checked: false } });
    const two = made[4] as { numbered_list_item: { children: unknown[] } };
    expect(types(two.numbered_list_item.children)).toEqual(["paragraph"]);
  });

  it("builds fenced code with Notion's language names, and a table with a header row", () => {
    const made = toBlocks(
      "```ts\nconst a = 1;\n```\n\n```nonsense\nx\n```\n\n| A | B |\n| - | - |\n| 1 | 2 \\| 3 |\n| 4 |",
    );
    expect(made[0]).toMatchObject({ code: { language: "typescript" } });
    expect(made[1]).toMatchObject({ code: { language: "plain text" } });
    expect(made[2]).toMatchObject({
      table: { table_width: 2, has_column_header: true, has_row_header: false },
    });
    const rows = (made[2] as { table: { children: { table_row: { cells: unknown[][] } }[] } }).table
      .children;
    expect(rows).toHaveLength(3);
    expect(rows[1]?.table_row.cells[1]).toMatchObject([{ text: { content: "2 | 3" } }]);
    expect(rows[2]?.table_row.cells).toHaveLength(2);
  });

  it("reads bold, italic, strike, code and links inside text", () => {
    expect(richText("a **b *c* z** ~~d~~ `e` [f](https://x.org) *g*")).toMatchObject([
      { text: { content: "a " } },
      { text: { content: "b " }, annotations: { bold: true } },
      { text: { content: "c" }, annotations: { bold: true, italic: true } },
      { text: { content: " z" }, annotations: { bold: true } },
      { text: { content: " " } },
      { text: { content: "d" }, annotations: { strikethrough: true } },
      { text: { content: " " } },
      { text: { content: "e" }, annotations: { code: true } },
      { text: { content: " " } },
      { text: { content: "f", link: { url: "https://x.org" } } },
      { text: { content: " " } },
      { text: { content: "g" }, annotations: { italic: true } },
    ]);
  });

  it("splits a run Notion would refuse (2000 characters) and keeps snake_case words", () => {
    const runs = richText("x".repeat(4500));
    expect(runs.map((run) => (run as { text: { content: string } }).text.content.length)).toEqual([
      2000, 2000, 500,
    ]);
    expect(richText("some_snake_case word")).toHaveLength(1);
  });

  it("splits long paragraphs and code so that no block outgrows a request", () => {
    const made = toBlocks(
      `${"line of words\n".repeat(1200)}\n\n\`\`\`\n${"code line\n".repeat(2000)}\`\`\``,
    );
    expect(made.length).toBeGreaterThan(4);
    for (const item of made) expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThan(13000);
    expect(() => toBlocks(`# ${"h".repeat(7000)}`)).toThrow(/longer than/u);
  });

  it("round-trips what it renders", () => {
    const original = "# Title\n\n- one\n  - two\n- [x] done\n\n```python\nprint(1)\n```\n\n> quote";
    const back = toMarkdown(render(toBlocks(original).map(wire)));
    expect(back).toBe(original);
  });
});

const asReturned = (runs: unknown) =>
  (runs as { text: { content: string }; annotations?: unknown }[]).map((run) => ({
    ...run,
    plain_text: run.text.content,
    annotations: run.annotations ?? {},
    href: null,
  }));

/** A made block as Notion would send it back: rich text gains plain_text, nested blocks become children. */
function wire(item: Record<string, unknown>): Block {
  const type = String(item["type"]);
  const body = { ...(item[type] as Record<string, unknown>) };
  const kids = body["children"] as Record<string, unknown>[] | undefined;
  delete body["children"];
  if (body["rich_text"]) body["rich_text"] = asReturned(body["rich_text"]);
  return {
    ...item,
    [type]: body,
    has_children: kids !== undefined,
    ...(kids ? { children: kids.map(wire) } : {}),
  };
}

describe("batches", () => {
  it("groups blocks by count and size, nested blocks counted", () => {
    const flat = toBlocks(Array.from({ length: 250 }, (_, at) => `para ${at}`).join("\n\n"));
    const sets = batches(flat);
    expect(sets.map((set) => set.length)).toEqual([100, 100, 50]);
    const wide = toBlocks(Array.from({ length: 60 }, () => "w".repeat(900)).join("\n\n"));
    const wideSets = batches(wide);
    expect(wideSets.length).toBeGreaterThan(1);
    for (const set of wideSets)
      expect(Buffer.byteLength(JSON.stringify(set))).toBeLessThanOrEqual(13100);
    expect(blockCount(toBlocks("- a\n  - b\n  - c\n- d"))).toBe(4);
  });

  it("refuses one block that cannot fit a request", () => {
    expect(() =>
      batches([{ object: "block", type: "paragraph", paragraph: { x: "y".repeat(14000) } }]),
    ).toThrow(/too large/u);
  });
});
