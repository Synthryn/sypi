import { describe, expect, it } from "vitest";
import { adfToMarkdown, markdownToAdf, toMarkdown, wikiToMarkdown } from "../src/markup.ts";
import { ADF_DESCRIPTION, WIKI_DESCRIPTION } from "./fixtures.ts";

const cell = (value: string) => ({
  type: "tableCell",
  content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
});
const row = (...values: string[]) => ({ type: "tableRow", content: values.map(cell) });

describe("reading Jira text as markdown", () => {
  it("renders an Atlassian document: headings, marks, lists, line breaks, code", () => {
    expect(adfToMarkdown(ADF_DESCRIPTION)).toBe(
      [
        "## Symptoms",
        "",
        "The header **jumps** on scroll, see [the ticket](https://example.org/t).",
        "",
        "- Safari",
        "- Firefox",
        "only on retina",
        "",
        "```css",
        "header { position: fixed; }",
        "```",
      ].join("\n"),
    );
  });

  it("renders tables, quotes, mentions, rules, ordered lists and attachments", () => {
    const out = adfToMarkdown({
      type: "doc",
      content: [
        { type: "table", content: [row("a", "b"), row("1", "2")] },
        {
          type: "blockquote",
          content: [{ type: "paragraph", content: [{ type: "text", text: "said" }] }],
        },
        { type: "rule" },
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "y" }] }],
            },
          ],
        },
        { type: "mediaSingle", content: [{ type: "media" }] },
      ],
    });
    expect(out).toBe(
      "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n> said\n\n---\n\n1. x\n2. y\n\n[attachment]",
    );
  });

  it("renders Data Center wiki markup", () => {
    expect(wikiToMarkdown(WIKI_DESCRIPTION)).toBe(
      [
        "## Symptoms",
        "The header **jumps** on scroll, see [the ticket](https://example.org/t).",
        "- Safari",
        "- Firefox",
        "1. first",
        "1. second",
        "```",
        "header { position: fixed; }",
        "```",
        "Use `position: sticky`.",
      ].join("\n"),
    );
  });

  it("picks the reader by what the flavor sent, and an empty value reads as nothing", () => {
    expect(toMarkdown("h1. Hi")).toBe("# Hi");
    expect(toMarkdown({ type: "doc", content: [] })).toBe("");
    expect(toMarkdown(null)).toBe("");
    expect(toMarkdown("")).toBe("");
  });
});

describe("writing markdown as an Atlassian document", () => {
  it("makes paragraphs, headings, lists, code blocks and the inline marks", () => {
    const doc = markdownToAdf(
      "# Title\n\nSome **bold** and `code` with [a link](https://x.test).\nsecond line\n\n- one\n- two\n\n1. a\n2. b\n\n```ts\nconst x = 1;\n```",
    );
    expect(doc).toEqual({
      type: "doc",
      version: 1,
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Some " },
            { type: "text", text: "bold", marks: [{ type: "strong" }] },
            { type: "text", text: " and " },
            { type: "text", text: "code", marks: [{ type: "code" }] },
            { type: "text", text: " with " },
            {
              type: "text",
              text: "a link",
              marks: [{ type: "link", attrs: { href: "https://x.test" } }],
            },
            { type: "text", text: "." },
            { type: "hardBreak" },
            { type: "text", text: "second line" },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }],
            },
          ],
        },
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "b" }] }],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const x = 1;" }],
        },
      ],
    });
  });

  it("never returns an empty document, and round-trips through the reader", () => {
    expect(markdownToAdf("")).toEqual({
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [] }],
    });
    const source = "## Plan\n\nDo **this** first.\n\n- a\n- b";
    expect(adfToMarkdown(markdownToAdf(source))).toBe(source);
  });
});
