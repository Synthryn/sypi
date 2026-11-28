import { describe, expect, it } from "vitest";
import { cleanSummary, consolidate, fit, render, reportName, type Sub } from "../src/report.ts";
import { normalizeUrl, rewriteCitations, SourceIndex } from "../src/sources.ts";

const done = (id: number, question: string, answer: string, urls: string[]): Sub => ({
  id,
  round: 1,
  question,
  state: "done",
  finding: {
    answer,
    sources: urls.map((url, at) => ({ url, title: `Page ${at + 1} of ${id}`, quote: "" })),
  },
});

describe("normalizeUrl", () => {
  it("treats the same page written differently as one", () => {
    const same = [
      "https://www.Example.com/a/b/?utm_source=x&id=2&b=1#top",
      "https://example.com/a/b?b=1&id=2",
      "https://example.com:443/a/b/?id=2&b=1&fbclid=z",
    ];
    // The explicit default port is not stripped by the URL parser for another scheme, but https:443 is.
    expect(new Set(same.map(normalizeUrl)).size).toBe(1);
  });
  it("shows a source without its tracking parameters or fragment", () => {
    const index = new SourceIndex(5);
    index.add("https://a.test/x?id=2&utm_source=n&fbclid=1#top", "X", "");
    expect(index.list()[0]?.url).toBe("https://a.test/x?id=2");
  });
  it("keeps different pages apart and refuses what is not a web link", () => {
    expect(normalizeUrl("https://a.test/x")).not.toBe(normalizeUrl("https://a.test/y"));
    expect(normalizeUrl("https://a.test/x?id=1")).not.toBe(normalizeUrl("https://a.test/x?id=2"));
    expect(normalizeUrl("ftp://a.test/x")).toBeUndefined();
    expect(normalizeUrl("not a url")).toBeUndefined();
  });
});

describe("SourceIndex", () => {
  it("numbers sources in order, gives a repeated page its first number and stops at the cap", () => {
    const index = new SourceIndex(2);
    expect(index.add("https://a.test/1", "One", "")).toBe(1);
    expect(index.add("https://b.test/2", "Two", "")).toBe(2);
    expect(index.add("https://www.a.test/1/#x", "Again", "")).toBe(1);
    expect(index.add("https://c.test/3", "Three", "")).toBeUndefined();
    expect(index.list().map((source) => source.title)).toEqual(["One", "Two"]);
  });
});

describe("rewriteCitations", () => {
  it("maps numbers, merges lists and drops unknown ones with their space", () => {
    const map = new Map([
      [1, 4],
      [2, 3],
    ]);
    expect(rewriteCitations("A [1] and B [2, 1] but C [9] end [9, 2].", (n) => map.get(n))).toBe(
      "A [4] and B [3, 4] but C end [3].",
    );
  });
  it("leaves markdown links alone", () => {
    expect(rewriteCitations("see [1](https://x.test)", () => undefined)).toBe(
      "see [1](https://x.test)",
    );
  });
});

describe("consolidate", () => {
  const subs = [
    done(1, "Q1?", "First [1], also [2].", ["https://a.test/x", "https://b.test/y"]),
    done(2, "Q2?", "Second [1] and [2].", ["https://www.b.test/y/", "https://c.test/z"]),
  ];
  it("numbers across sub-questions, merging the page two of them cite", () => {
    const { sections, sources } = consolidate(subs, 10);
    expect(sources.map((source) => source.url)).toEqual([
      "https://a.test/x",
      "https://b.test/y",
      "https://c.test/z",
    ]);
    expect(sections.map((section) => section.answer)).toEqual([
      "First [1], also [2].",
      "Second [2] and [3].",
    ]);
  });
  it("drops citations to sources beyond the cap", () => {
    const { sections, sources } = consolidate(subs, 2);
    expect(sources).toHaveLength(2);
    expect(sections[1]?.answer).toBe("Second [2] and.");
  });
  it("names the sources of an answer that cites none", () => {
    const { sections } = consolidate(
      [done(1, "Q?", "Plain prose.", ["https://a.test/x", "https://b.test/y"])],
      10,
    );
    expect(sections[0]?.answer).toBe("Plain prose.\n\nSources: [1, 2]");
  });
  it("skips sub-questions without a finding", () => {
    const failed: Sub = { id: 3, round: 1, question: "Q3?", state: "failed", note: "boom" };
    expect(consolidate([failed, ...subs], 10).sections).toHaveLength(2);
  });
});

describe("render", () => {
  const subs: Sub[] = [
    done(1, "Q1?", "First [1].", ["https://a.test/x"]),
    { id: 2, round: 1, question: "Q2?", state: "failed", note: "no result" },
  ];
  const report = (stop?: "budget") =>
    render({
      question: "Why?",
      subs,
      consolidated: consolidate(subs, 10),
      summary: "In short [1].",
      stop,
    });
  it("writes the summary, the findings, what was not answered and the numbered sources", () => {
    const text = report();
    expect(text).toContain("# Research: Why?");
    expect(text).toContain("> Partial: 1 of 2 sub-questions answered.");
    expect(text).toContain("## Summary\n\nIn short [1].");
    expect(text).toContain("### 1. Q1?\n\nFirst [1].");
    expect(text).toContain("- Q2? (no result)");
    expect(text).toContain("1. [Page 1 of 1](https://a.test/x)");
  });
  it("says why a run stopped", () => {
    expect(report("budget")).toContain("(the time budget ran out)");
  });
});

describe("cleanSummary", () => {
  it("drops citations to sources that do not exist", () => {
    expect(cleanSummary("Yes [1], maybe [4], [0].", 2)).toBe("Yes [1], maybe,.");
  });
});

describe("fit", () => {
  it("keeps the source list whole and cuts the findings", () => {
    const text = `# R\n\n## Findings\n\n${"word ".repeat(400)}\n\n## Sources\n\n1. [A](https://a.test)\n`;
    const cut = fit(text, 600);
    expect(cut.length).toBeLessThanOrEqual(640);
    expect(cut).toContain("[…cut]");
    expect(cut).toContain("1. [A](https://a.test)");
    expect(fit("short", 600)).toBe("short");
  });
});

describe("reportName", () => {
  it("starts with the time so names sort by it, then the question's words", () => {
    const at = new Date("2026-03-04T05:06:07.890Z");
    expect(reportName("How do I: cache  fast?!", at)).toBe(
      "20260304-050607-how-do-i-cache-fast.md",
    );
    expect(reportName("???", at)).toBe("20260304-050607-research.md");
  });
});
