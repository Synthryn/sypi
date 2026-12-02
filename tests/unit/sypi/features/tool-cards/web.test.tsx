import { afterEach, describe, expect, it } from "vitest";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { mount, unmountCards } from "./harness.tsx";

const copied: string[] = [];
copySink.current = (text) => void copied.push(text);
afterEach(async () => {
  copied.length = 0;
  await unmountCards();
});

const open = { tools: { collapsedWeb: false } };
const search = (extra: Record<string, unknown> = {}) => ({
  id: "w1",
  name: "web.search",
  input: JSON.stringify({ query: "sytui" }),
  output: JSON.stringify({
    sourceUrl: "https://search.example/?q=sytui",
    results: [
      {
        url: "https://example.org/a",
        title: "Alpha page",
        text: "First excerpt line\nsecond excerpt line\nthird excerpt line",
      },
      { url: "https://example.org/b", title: "Beta page", text: "Other excerpt" },
    ],
    truncated: false,
    ...extra,
  }),
  ok: true,
});
const page = (lines: number, extra: Record<string, unknown> = {}) => ({
  id: "f1",
  name: "web.fetch",
  input: JSON.stringify({ url: "https://docs.example/guide" }),
  output: JSON.stringify({
    sourceUrl: "https://docs.example/guide",
    text: `# Guide\n\n${Array.from({ length: lines }, (_, i) => `- point ${i + 1}`).join("\n")}`,
    truncated: false,
    contentType: "text/markdown; charset=utf-8",
    ...extra,
  }),
  ok: true,
});

describe("web search card", () => {
  it("shows every result and copies an address on press", async () => {
    const m = await mount([search()], open);
    const frame = m.view.frame();
    expect(frame).toContain("2 results");
    expect(frame).toContain("1. Alpha page");
    expect(frame).toContain("2. Beta page");
    expect(frame).toContain("https://example.org/a");
    expect(frame).toContain("First excerpt line");
    expect(frame).not.toContain("third excerpt line");
    await m.view.user.press(m.view.getByRole("button", { name: /example\.org\/b/u }));
    await m.settle();
    expect(copied).toEqual(["https://example.org/b"]);
    expect(m.view.frame()).toContain("sent to clipboard");
    expect(m.view.frame()).not.toMatch(/\bcopied\b/u);
  });

  it("also reads a result wrapped in the tool's envelope", async () => {
    const tool = search();
    const m = await mount([{ ...tool, output: JSON.stringify({ result: tool.output }) }], open);
    expect(m.view.frame()).toContain("Alpha page");
  });

  it("follows its settings", async () => {
    const m = await mount([search({ truncated: true })], {
      tools: { collapsedWeb: false },
      search: {
        showUrl: false,
        numbered: false,
        snippetLines: 0,
        maxResults: 1,
        resultsLabel: "found {n}",
        copyLabel: "yank",
        truncatedLabel: "partial list",
      },
    });
    const frame = m.view.frame();
    expect(frame).toContain("found 2");
    expect(frame).toContain("Alpha page");
    expect(frame).not.toContain("Beta page");
    expect(frame).not.toContain("1.");
    expect(frame).not.toContain("example.org/a");
    expect(frame).not.toContain("First excerpt");
    expect(frame).toContain("yank");
    expect(frame).toContain("1 more not shown");
    expect(frame).toContain("partial list");
  });

  it("falls back to the plain output for an error message", async () => {
    const m = await mount(
      [{ ...search(), output: "Network refused; not retried", ok: false }],
      open,
    );
    expect(m.view.frame()).toContain("Network refused; not retried");
  });
});

describe("web fetch card", () => {
  it("renders the page as Markdown, shows its details and expands", async () => {
    const m = await mount([page(12)], open);
    const frame = m.view.frame();
    expect(frame).toContain("https://docs.example/guide");
    expect(frame).toContain("text/markdown, ");
    expect(frame).toContain("Guide");
    expect(frame).not.toContain("# Guide");
    expect(frame).toContain("point 1");
    expect(frame).not.toContain("point 12");
    expect(frame).toContain("show 6 more lines");
    await m.view.user.press(m.view.getByRole("button", { name: /show 6 more/u }));
    await m.settle();
    expect(m.view.frame()).toContain("show less");
    await m.view.user.press(m.view.getByRole("button", { name: /show less/u }));
    await m.settle();
    expect(m.view.frame()).not.toContain("point 12");
  });

  it("copies the address on press", async () => {
    const m = await mount([page(2)], open);
    await m.view.user.press(m.view.getByRole("button", { name: /guide.*copy/u }));
    expect(copied).toEqual(["https://docs.example/guide"]);
  });

  it("follows its settings", async () => {
    const m = await mount([page(30, { truncated: true, statusCode: 200 })], {
      tools: { collapsedWeb: false },
      search: {
        fetchMarkdown: false,
        fetchPreviewRows: 2,
        fetchShowUrl: false,
        fetchMoreLabel: "{n} hidden",
        fetchTruncatedLabel: "clipped",
        fetchStatusLabel: "code {status}",
      },
    });
    const frame = m.view.frame();
    expect(frame).toContain("# Guide");
    expect(frame).not.toContain("point 1");
    expect(frame).toContain("30 hidden");
    expect(frame).toContain("clipped");
    expect(frame).toContain("code 200");
    expect(frame.split("https://docs.example/guide")).toHaveLength(2); // the header's summary only
  });
});

describe("web results from the search-fetch plugin", () => {
  const found = {
    sourceUrl: "https://html.duckduckgo.com/html/?q=rust",
    engine: "duckduckgo",
    results: [
      {
        title: "Rust Programming Language",
        url: "https://rust-lang.org/",
        snippet: "A language empowering everyone",
        engine: "duckduckgo",
      },
    ],
    truncated: false,
  };

  it("lists title, address, excerpt and the engine, and hides the engine on request", async () => {
    const call = { ...search(), output: JSON.stringify(found) };
    const shown = await mount([call], open);
    const frame = shown.view.frame();
    expect(frame).toContain("1. Rust Programming Language");
    expect(frame).toContain("https://rust-lang.org/");
    expect(frame).toContain("A language empowering everyone");
    expect(frame).toContain("duckduckgo");
    await unmountCards();
    const quiet = await mount([call], {
      tools: { collapsedWeb: false },
      search: { showEngine: false },
    });
    expect(quiet.view.frame()).toContain("Rust Programming Language");
    expect(quiet.view.frame()).not.toContain("duckduckgo");
  });

  it("says which bytes of a long page it shows and where the next page starts", async () => {
    const paged = page(2, {
      format: "markdown",
      offset: 12000,
      nextOffset: 24000,
      totalBytes: 31000,
    });
    const m = await mount([paged], open);
    expect(m.view.frame()).toContain("bytes 12000-24000 of 31000, more at offset 24000");
    await unmountCards();
    const last = await mount([page(2, { offset: 24000, totalBytes: 31000 })], {
      tools: { collapsedWeb: false },
      search: { fetchPageLabel: "{from}..{to}/{total}" },
    });
    const frame = last.view.frame();
    expect(frame).toContain("24000..31000/31000");
    expect(frame).not.toContain("more at offset");
  });

  it("draws a single page without a range", async () => {
    const m = await mount([page(2, { offset: 0, totalBytes: 40 })], open);
    expect(m.view.frame()).not.toContain("bytes 0");
  });
});
