import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import type { SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import {
  parseInline,
  parseMarkdown,
  plainFallback,
  plainText,
  renderMarkdown,
  withLinkUrls,
  type MdBlock,
  type MdStyle,
} from "../../core/markdown.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness, type ToolResultLike } from "../../test/harness.ts";
import { DEFAULT_VIEW_CONFIG, readViewConfig } from "./config.ts";
import extension, {
  buildMdMenu,
  buildViewLines,
  capMarkdown,
  createMdPicker,
  ENTRY_TYPE,
  findMarkdownFiles,
  MAX_MARKDOWN_CHARS,
  PREVIEW_LINES,
  type ViewDetails,
} from "./index.ts";
import { linesComponent } from "../../core/card.ts";

/** Identity SelectListTheme so the picker builds without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/** Fake MdStyle that tags output so assertions can see exactly what was painted. */
const style: MdStyle = {
  fg: (color, text) => `<${color}>${text}</>`,
  bold: (text) => `<b>${text}</b>`,
  italic: (text) => `<i>${text}</i>`,
  underline: (text) => `<u>${text}</u>`,
};

/** Strip the fake style tags to get plain text back. */
function untag(line: string): string {
  return line.replace(/<\/?[^>]*>/g, "");
}

function block(blocks: MdBlock[], index: number): MdBlock {
  const found = blocks[index];
  if (found === undefined) throw new Error(`no block at ${index}`);
  return found;
}

describe("core/markdown parser — blocks", () => {
  it("parses heading levels", () => {
    const blocks = parseMarkdown("# One\n\n### Three");
    const first = block(blocks, 0);
    const second = block(blocks, 1);
    expect(first.kind === "heading" && first.level).toBe(1);
    expect(second.kind === "heading" && second.level).toBe(3);
    expect(first.kind === "heading" ? plainText(first.spans) : "").toBe("One");
  });

  it("merges consecutive lines into one paragraph", () => {
    const blocks = parseMarkdown("first line\nsecond line");
    expect(blocks).toHaveLength(1);
    const para = block(blocks, 0);
    expect(para.kind === "paragraph" ? plainText(para.spans) : "").toBe("first line second line");
  });

  it("parses fenced code with a language", () => {
    const blocks = parseMarkdown("```ts\nconst a = 1;\n```\ntail");
    const code = block(blocks, 0);
    expect(code.kind === "code" && code.lang).toBe("ts");
    expect(code.kind === "code" && code.lines).toEqual(["const a = 1;"]);
    expect(block(blocks, 1).kind).toBe("paragraph");
  });

  it("closes an unterminated fence at EOF instead of throwing", () => {
    const blocks = parseMarkdown("```\nabandoned");
    const code = block(blocks, 0);
    expect(code.kind === "code" && code.lines).toEqual(["abandoned"]);
  });

  it("supports ~~~ fences and does not close ``` fences with ~~~", () => {
    const blocks = parseMarkdown("~~~\nx\n~~~");
    expect(block(blocks, 0).kind).toBe("code");
    const mixed = parseMarkdown("```\n~~~\n```");
    const code = block(mixed, 0);
    expect(code.kind === "code" && code.lines).toEqual(["~~~"]);
  });

  it("parses blockquotes recursively", () => {
    const blocks = parseMarkdown("> # Quoted title\n> body **bold**");
    const quote = block(blocks, 0);
    expect(quote.kind).toBe("quote");
    if (quote.kind !== "quote") return;
    expect(block(quote.children, 0).kind).toBe("heading");
    const body = block(quote.children, 1);
    expect(body.kind === "paragraph" ? plainText(body.spans) : "").toBe("body bold");
  });

  it("parses nested lists two levels deep with continuation lines", () => {
    const blocks = parseMarkdown(
      ["- a", "- b has a", "  continued line", "  - b1", "  - b2", "    - deep", "- c"].join("\n"),
    );
    const list = block(blocks, 0);
    expect(list.kind).toBe("list");
    if (list.kind !== "list") return;
    expect(list.items).toHaveLength(3);
    expect(plainText(list.items[1]?.spans ?? [])).toBe("b has a continued line");
    const nested = list.items[1]?.children[0];
    expect(nested?.kind).toBe("list");
    if (nested?.kind !== "list") return;
    expect(nested.items).toHaveLength(2);
    const deep = nested.items[1]?.children[0];
    expect(deep?.kind === "list" && plainText(deep.items[0]?.spans ?? [])).toBe("deep");
  });

  it("keeps ordered lists ordered and honors the start number", () => {
    const blocks = parseMarkdown("3. three\n4. four");
    const list = block(blocks, 0);
    expect(list.kind === "list" && list.ordered).toBe(true);
    expect(list.kind === "list" && list.start).toBe(3);
  });

  it("keeps a list together across a single blank line", () => {
    const blocks = parseMarkdown("- a\n\n- b");
    expect(blocks).toHaveLength(1);
    const list = block(blocks, 0);
    expect(list.kind === "list" && list.items).toHaveLength(2);
  });

  it("parses tables with inline styles in cells", () => {
    const blocks = parseMarkdown("| A | B |\n|---|---|\n| 1 | **2** |\n| 3 | 4 |");
    const table = block(blocks, 0);
    expect(table.kind).toBe("table");
    if (table.kind !== "table") return;
    expect(table.header).toHaveLength(2);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]?.[1]?.[0]?.bold).toBe(true);
  });

  it("treats a pipe line without a separator row as a paragraph", () => {
    const blocks = parseMarkdown("| A | B |\nplain text");
    expect(block(blocks, 0).kind).toBe("paragraph");
  });

  it("parses horizontal rules", () => {
    expect(block(parseMarkdown("---"), 0).kind).toBe("hr");
    expect(block(parseMarkdown("***"), 0).kind).toBe("hr");
  });
});

describe("core/markdown parser — inline", () => {
  it("parses mixed nested emphasis", () => {
    const spans = parseInline("**bold _both_** and *it*");
    expect(spans).toEqual([
      { text: "bold ", bold: true },
      { text: "both", bold: true, italic: true },
      { text: " and " },
      { text: "it", italic: true },
    ]);
  });

  it("keeps emphasis markers literal inside code spans", () => {
    expect(parseInline("`*x*`")).toEqual([{ text: "*x*", code: true }]);
  });

  it("supports double-backtick code spans containing backticks", () => {
    expect(parseInline("``a `b` c``")).toEqual([{ text: "a `b` c", code: true }]);
  });

  it("parses links and appends the URL as a suffix span", () => {
    const spans = withLinkUrls(parseInline("see [docs](https://x.dev) now"));
    expect(spans).toEqual([
      { text: "see " },
      { text: "docs", href: "https://x.dev" },
      { text: " (https://x.dev)", color: "mdLinkUrl" },
      { text: " now" },
    ]);
  });

  it("styles link labels and skips the suffix when label equals the URL", () => {
    const spans = parseInline("[**b**](u)");
    expect(spans).toEqual([{ text: "b", bold: true, href: "u" }]);
    expect(withLinkUrls(parseInline("[u](u)"))).toEqual([{ text: "u", href: "u" }]);
  });

  it("does not italicize snake_case words", () => {
    expect(parseInline("foo_bar_baz")).toEqual([{ text: "foo_bar_baz" }]);
  });

  it("honors backslash escapes", () => {
    expect(parseInline("\\*not em\\*")).toEqual([{ text: "*not em*" }]);
  });

  it("leaves unmatched markers as literal text", () => {
    expect(parseInline("**never closed")).toEqual([{ text: "**never closed" }]);
    expect(parseInline("[not a link")).toEqual([{ text: "[not a link" }]);
  });
});

describe("core/markdown renderer", () => {
  it("paints headings with the mdHeading token, bold", () => {
    const { lines } = renderMarkdown("# Title", style, { width: 80 });
    expect(lines[0]).toBe("<b><mdHeading># Title</></b>");
  });

  it("paints bold, italic, and inline code with theme tokens", () => {
    const { lines } = renderMarkdown("**bold** and *it* and `code`", style, { width: 80 });
    const line = lines[0] ?? "";
    expect(line).toContain("<b><text>bold</></b>");
    expect(line).toContain("<i><text>it</></i>");
    expect(line).toContain("<mdCode>code</>");
  });

  it("paints links underlined with mdLink plus an mdLinkUrl suffix", () => {
    const { lines } = renderMarkdown("[docs](https://x.dev)", style, { width: 80 });
    const line = lines[0] ?? "";
    expect(line).toContain("<u><mdLink>docs</></u>");
    expect(line).toContain("<mdLinkUrl> (https://x.dev)</>");
  });

  it("frames code blocks with borders and paints code with mdCodeBlock", () => {
    const { lines } = renderMarkdown("```ts\nconst a = 1;\n```", style, { width: 80 });
    expect(lines[0]).toContain("<mdCodeBlockBorder>╭─ ts ");
    expect(lines[1]).toBe("<mdCodeBlockBorder>│ </><mdCodeBlock>const a = 1;</>");
    expect(lines[2]).toContain("<mdCodeBlockBorder>╰");
  });

  it("prefixes blockquotes with mdQuoteBorder and paints text with mdQuote", () => {
    const { lines } = renderMarkdown("> hello", style, { width: 80 });
    expect(lines[0]).toBe("<mdQuoteBorder>│ </><mdQuote>hello</>");
  });

  it("renders bullets with mdListBullet and indents nested lists", () => {
    const { lines } = renderMarkdown("- top\n  - inner", style, { width: 80 });
    expect(lines[0]).toBe("<mdListBullet>• </><text>top</>");
    expect(lines[1]).toBe("  <mdListBullet>• </><text>inner</>");
  });

  it("renders ordered bullets with their numbers", () => {
    const { lines } = renderMarkdown("3. three\n4. four", style, { width: 80 });
    expect(lines[0]).toContain("<mdListBullet>3. </>");
    expect(lines[1]).toContain("<mdListBullet>4. </>");
  });

  it("renders tables with bold header cells and border glyphs", () => {
    const { lines } = renderMarkdown("| A | Bee |\n|---|---|\n| 1 | 2 |", style, { width: 80 });
    expect(lines[0]).toContain("<b><text>A</></b>");
    expect(lines[0]).toContain("<border>│ </>");
    expect(lines[1]).toContain("┼");
    expect(untag(lines[2] ?? "")).toContain("1");
    expect(untag(lines[2] ?? "")).toContain("2");
  });

  it("word-wraps paragraphs so no line exceeds the width", () => {
    const { lines } = renderMarkdown(`start ${"word ".repeat(40)}end`, style, { width: 20 });
    expect(lines.length).toBeGreaterThan(5);
    for (const line of lines) expect(untag(line).length).toBeLessThanOrEqual(20);
  });

  it("hard-slices words longer than the width instead of overflowing", () => {
    const { lines } = renderMarkdown("x".repeat(50), style, { width: 20 });
    for (const line of lines) expect(untag(line).length).toBeLessThanOrEqual(20);
    expect(untag(lines.join(""))).toBe("x".repeat(50));
  });

  it("caps output at maxLines and reports the full total", () => {
    const doc = Array.from({ length: 30 }, (_, i) => `paragraph ${i}`).join("\n\n");
    const result = renderMarkdown(doc, style, { width: 80, maxLines: 5 });
    expect(result.lines).toHaveLength(5);
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(59);
  });

  it("never throws — a throwing style degrades to plain fallback text", () => {
    const explosive: MdStyle = {
      fg: () => {
        throw new Error("boom");
      },
      bold: (text) => text,
      italic: (text) => text,
      underline: (text) => text,
    };
    const result = renderMarkdown("# still fine", explosive, { width: 80 });
    expect(result.lines).toEqual(["# still fine"]);
  });

  it("handles malformed markdown without throwing", () => {
    const nasty = ["```", "> >> >", "|||", "***a", "[x](", "* ", "1.", "\u0000[31m"];
    for (const source of nasty) {
      expect(Array.isArray(renderMarkdown(source, style, { width: 40 }).lines)).toBe(true);
    }
  });

  it("plainFallback hard-wraps long lines", () => {
    const lines = plainFallback(`short\n${"a".repeat(25)}`, 10);
    expect(lines[0]).toBe("short");
    expect(lines.slice(1)).toEqual(["a".repeat(10), "a".repeat(10), "a".repeat(5)]);
  });
});

describe("sypi-view buildViewLines & component", () => {
  const bigDoc = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n\n");

  it("collapsed view previews PREVIEW_LINES plus a hint naming the expand key", () => {
    const lines = buildViewLines({ markdown: bigDoc }, style, 80, false, "ctrl+o");
    expect(lines).toHaveLength(PREVIEW_LINES + 1);
    expect(lines.at(-1)).toContain("press ctrl+o to expand");
  });

  it("collapsed hint degrades to a generic wording when the key is unresolved", () => {
    const lines = buildViewLines({ markdown: bigDoc }, style, 80, false, "");
    expect(lines.at(-1)).toContain("expand to view");
    expect(lines.at(-1)).not.toContain("press");
  });

  it("expanded view shows everything below the hard cap, no hint", () => {
    const lines = buildViewLines({ markdown: bigDoc }, style, 80, true, "ctrl+o");
    expect(lines).toHaveLength(79);
    expect(lines.join("")).not.toContain("more lines");
  });

  it("notes truncated input", () => {
    const lines = buildViewLines({ markdown: "hi", truncated: true }, style, 80, true, "ctrl+o");
    expect(lines.at(-1)).toContain(`truncated at ${MAX_MARKDOWN_CHARS}`);
  });

  it("capMarkdown slices oversized input", () => {
    const capped = capMarkdown("y".repeat(MAX_MARKDOWN_CHARS + 5));
    expect(capped.truncated).toBe(true);
    expect(capped.markdown).toHaveLength(MAX_MARKDOWN_CHARS);
    expect(capMarkdown("small")).toEqual({ markdown: "small", truncated: false });
  });

  it("linesComponent caches per width and honors invalidate", () => {
    let builds = 0;
    const component = linesComponent((width) => {
      builds += 1;
      return [`w${width}`];
    });
    expect(component.render(80)).toEqual(["w80"]);
    component.render(80);
    expect(builds).toBe(1);
    component.render(40);
    expect(builds).toBe(2);
    component.invalidate();
    component.render(40);
    expect(builds).toBe(3);
  });
});

describe("sypi-view /md picker helpers", () => {
  it("findMarkdownFiles recurses, skips ignored/dotdirs, and sorts the result", () => {
    const h = createHarness();
    writeFileSync(join(h.cwd, "b.md"), "# B");
    writeFileSync(join(h.cwd, "a.markdown"), "# A");
    writeFileSync(join(h.cwd, "notes.txt"), "not markdown");
    mkdirSync(join(h.cwd, "docs"), { recursive: true });
    writeFileSync(join(h.cwd, "docs", "c.md"), "# C");
    mkdirSync(join(h.cwd, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(h.cwd, "node_modules", "pkg", "readme.md"), "# ignored");
    mkdirSync(join(h.cwd, ".hidden"), { recursive: true });
    writeFileSync(join(h.cwd, ".hidden", "secret.md"), "# ignored");

    expect(findMarkdownFiles(h.cwd)).toEqual(["a.markdown", "b.md", "docs/c.md"]);
  });

  it("findMarkdownFiles never throws on an unreadable directory", () => {
    expect(findMarkdownFiles(join("/", "does", "not", "exist"))).toEqual([]);
  });

  it("findMarkdownFiles honors the maxFiles cap", () => {
    const h = createHarness();
    for (const name of ["a.md", "b.md", "c.md"]) writeFileSync(join(h.cwd, name), "# x");
    expect(findMarkdownFiles(h.cwd, 2)).toHaveLength(2);
    expect(findMarkdownFiles(h.cwd)).toHaveLength(3);
  });

  it("readViewConfig reads view.maxMdFiles and rejects a bad value", () => {
    const h = createHarness();
    writeProfile({ name: "personal", view: { maxMdFiles: 1 } });
    expect(readViewConfig(h.cwd).maxMdFiles).toBe(1);
    writeProfile({ name: "personal", view: { maxMdFiles: -3 } });
    expect(readViewConfig(h.cwd).maxMdFiles).toBe(DEFAULT_VIEW_CONFIG.maxMdFiles);
    writeProfile({ name: "personal" });
    expect(readViewConfig(h.cwd).maxMdFiles).toBe(DEFAULT_VIEW_CONFIG.maxMdFiles);
  });

  it("buildMdMenu maps each path to a SelectItem with matching value/label", () => {
    const items = buildMdMenu(["a.md", "docs/b.md"]);
    expect(items).toEqual([
      { value: "a.md", label: "a.md" },
      { value: "docs/b.md", label: "docs/b.md" },
    ]);
  });

  it("createMdPicker resolves on select and undefined on cancel", () => {
    const items = buildMdMenu(["a.md", "b.md"]);
    let resolved: string | undefined = "sentinel";
    const list = createMdPicker(items, FAKE_LIST_THEME, (value) => {
      resolved = value;
    });

    const pick: SelectItem = { value: "b.md", label: "b.md" };
    list.onSelect?.(pick);
    expect(resolved).toBe("b.md");

    resolved = "sentinel";
    list.onCancel?.();
    expect(resolved).toBeUndefined();
  });
});

type RenderResultFn = (
  result: ToolResultLike,
  options: { expanded: boolean; isPartial: boolean },
  theme: unknown,
  context: { isError: boolean },
) => { render(width: number): string[]; invalidate(): void };

/** Minimal ToolRenderContext slice the renderer reads. */
function renderContext(result: ToolResultLike): { isError: boolean } {
  return { isError: result.isError === true };
}

function getRenderResult(h: Harness): RenderResultFn {
  const tool = h.tools.get("md");
  if (tool === undefined) throw new Error("md tool not registered");
  const withRender = tool as unknown as { renderResult?: RenderResultFn };
  if (withRender.renderResult === undefined) throw new Error("md tool has no renderResult");
  return withRender.renderResult;
}

describe("sypi-view extension", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("registers exactly one tool and the /md command", () => {
    expect([...h.tools.keys()]).toEqual(["md"]);
    expect(h.commands.has("md")).toBe(true);
    expect(h.commands.has("view")).toBe(false);
  });

  it("md with raw content returns the markdown as text + details", async () => {
    const result = await h.callTool("md", { content: "# Hi" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toBe("# Hi");
    expect((result.details as ViewDetails).markdown).toBe("# Hi");
  });

  it("md with a relative file path reads against ctx.cwd", async () => {
    writeFileSync(join(h.cwd, "notes.md"), "# Notes\n\n- one");
    const result = await h.callTool("md", { file: "notes.md" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("# Notes");
    expect((result.details as ViewDetails).source).toBe(resolve(h.cwd, "notes.md"));
  });

  it("errors cleanly on a missing file", async () => {
    const result = await h.callTool("md", { file: "missing.md" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("cannot read");
  });

  it("errors when neither or both of file/content are given", async () => {
    expect((await h.callTool("md", {})).isError).toBe(true);
    const both = await h.callTool("md", { file: "a.md", content: "# x" });
    expect(both.isError).toBe(true);
    expect(both.content[0]?.text).toContain("not both");
  });

  it("truncates oversized input and says so", async () => {
    const result = await h.callTool("md", { content: "z".repeat(MAX_MARKDOWN_CHARS + 10) });
    expect((result.details as ViewDetails).truncated).toBe(true);
    expect(result.content[0]?.text).toContain(`truncated at ${MAX_MARKDOWN_CHARS}`);
  });

  it("renderResult renders the shared tool card, full markdown behind expand", async () => {
    const result = await h.callTool("md", { content: "# Inline\n\n**bold**" });
    const renderResult = getRenderResult(h);
    // Collapsed: header + footer only (shared card), the markdown body is hidden.
    const collapsed = renderResult(
      result,
      { expanded: false, isPartial: false },
      style,
      renderContext(result),
    ).render(80);
    expect(collapsed).toHaveLength(2);
    expect(untag(collapsed[0] ?? "")).toContain("md");
    expect(untag(collapsed[0] ?? "")).toContain("→");
    // Expanded: the markdown body renders between the borders (colour-only;
    // bold/italic degrade to plain since a spec's expand receives only `fg`).
    const expanded = renderResult(
      result,
      { expanded: true, isPartial: false },
      style,
      renderContext(result),
    ).render(80);
    expect(expanded.length).toBeGreaterThan(2);
    expect(expanded.join("\n")).toContain("<mdHeading># Inline</>");
    expect(untag(expanded.join("\n"))).toContain("bold");
  });

  it("renderResult collapses to a one-line card and expands to the full body", async () => {
    const doc = Array.from({ length: 40 }, (_, i) => `p${i}`).join("\n\n");
    const result = await h.callTool("md", { content: doc });
    const renderResult = getRenderResult(h);
    const collapsed = renderResult(
      result,
      { expanded: false, isPartial: false },
      style,
      renderContext(result),
    ).render(80);
    // Header + footer only; the expand hint rides the footer rule.
    expect(collapsed).toHaveLength(2);
    expect(untag(collapsed.at(-1) ?? "")).toContain("ctrl+o");
    const expanded = renderResult(
      result,
      { expanded: true, isPartial: false },
      style,
      renderContext(result),
    ).render(80);
    // 40 paragraphs → 79 rendered lines, wrapped by the top + bottom borders.
    expect(expanded).toHaveLength(81);
    expect(untag(expanded.join("\n"))).toContain("p39");
  });

  it("renderResult renders an error result inside the shared card", async () => {
    const result = await h.callTool("md", { file: "missing.md" });
    const lines = getRenderResult(h)(
      result,
      { expanded: false, isPartial: false },
      style,
      renderContext(result),
    ).render(80);
    // Error card: top border + the error detail line + footer.
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("<error>");
    expect(untag(lines.join(" "))).toContain("cannot read");
  });

  it("/md appends a display-only entry (appendEntry, never sendMessage) — no context pollution", async () => {
    writeFileSync(join(h.cwd, "doc.md"), "# Doc");
    await h.runCommand("md", "doc.md");
    // The whole point: the rendered file rides a custom entry (ignored
    // by buildSessionContext), NOT a custom message (which re-enters LLM context
    // on every later turn). So appendEntry fires and sendMessage does not.
    expect(h.sentMessages).toHaveLength(0);
    expect(h.entries).toHaveLength(1);
    const entry = h.entries[0];
    expect(entry?.customType).toBe(ENTRY_TYPE);
    expect((entry?.data as ViewDetails | undefined)?.markdown).toBe("# Doc");
  });

  it("/md without an argument and no interactive UI shows usage, no picker", async () => {
    h.hasUI = false;
    await h.runCommand("md");
    expect(h.notifications.at(-1)?.message).toContain("usage: /md");
    expect(h.entries).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("/md without an argument, no markdown files found, notifies info and opens no picker", async () => {
    await h.runCommand("md");
    expect(h.notifications.at(-1)?.level).toBe("info");
    expect(h.notifications.at(-1)?.message).toContain("no markdown files found");
    expect(h.entries).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("/md without an argument opens a picker and appends the chosen file's entry", async () => {
    writeFileSync(join(h.cwd, "doc.md"), "# Doc");
    const base = h.ctx as unknown as Record<string, unknown>;
    const ctx = {
      ...base,
      ui: {
        ...(base["ui"] as Record<string, unknown>),
        custom: async (): Promise<string> => "doc.md",
      },
    } as unknown as ExtensionContext;
    const command = h.commands.get("md");
    if (command === undefined) throw new Error("md command not registered");
    await command.handler("", ctx);
    expect(h.sentMessages).toHaveLength(0);
    expect(h.entries).toHaveLength(1);
    const entry = h.entries[0];
    expect(entry?.customType).toBe(ENTRY_TYPE);
    expect((entry?.data as ViewDetails | undefined)?.markdown).toBe("# Doc");
  });

  it("/md without an argument, picker cancelled, appends nothing and notifies no error", async () => {
    writeFileSync(join(h.cwd, "doc.md"), "# Doc");
    // Default harness ctx.ui.custom resolves undefined → cancel path.
    await h.runCommand("md");
    expect(h.entries).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);
    expect(h.notifications.some((n) => n.level === "error")).toBe(false);
  });

  it("/md on an unreadable file notifies the error", async () => {
    await h.runCommand("md", "nope.md");
    expect(h.notifications.at(-1)?.message).toContain("cannot read");
    expect(h.entries).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("/md without a UI warns and appends nothing (no renderer, and never sendMessage)", async () => {
    writeFileSync(join(h.cwd, "plain.md"), "# Plain");
    h.hasUI = false;
    await h.runCommand("md", "plain.md");
    expect(h.notifications.some((n) => n.message.includes("no interactive UI"))).toBe(true);
    // Custom entries only paint under the interactive renderer, and sendMessage
    // is off-limits (context pollution) — so nothing is emitted here.
    expect(h.entries).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);
  });
});
