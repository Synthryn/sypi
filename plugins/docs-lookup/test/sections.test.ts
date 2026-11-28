import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { htmlToMarkdown } from "../src/html.ts";
import { jsonString } from "../src/remote.ts";
import { pick, search, sectionsOf, splitMarkdown, type Doc } from "../src/sections.ts";

const doc = (text: string, language = "markdown", id = "readme"): Doc => ({
  id,
  label: "README",
  language,
  text,
  origin: "x",
  truncated: false,
});

it("splits Markdown at its headings, but not at a # inside a fenced code block", () => {
  const pieces = splitMarkdown(
    "Intro\n\n# One\n\ntext\n\n```sh\n# comment\n```\n\n## Two\n\nmore",
    "Overview",
  );
  expect(pieces.map((p) => p.title)).toEqual(["Overview", "One", "Two"]);
  expect(pieces[1]?.text).toContain("# comment");
});

it("splits reStructuredText headings underlined with = and -", () => {
  const pieces = splitMarkdown("Title\n=====\n\nbody\n\nPart\n----\n\nmore", "Overview");
  expect(pieces.map((p) => p.title)).toEqual(["Overview", "Title", "Part"]);
});

it("gives every section a unique id, the second of a title with a suffix", () => {
  const sections = sectionsOf([doc("# Usage\n\na\n\n# Usage\n\nb")]);
  expect(sections.map((s) => s.id)).toEqual(["readme/usage", "readme/usage-2"]);
});

it("ranks a title match over a body match, and sections with every word over ones with some", () => {
  const sections = sectionsOf([
    doc(
      "# Install\n\nrun parse once\n\n# Parsing\n\nthe parse function reads data\n\n# Misc\n\nparse only",
    ),
  ]);
  const hits = search(sections, "parse function", 80);
  expect(hits.map((h) => h.section.title)).toEqual(["Parsing", "Install", "Misc"]);
  expect(hits[0]?.snippet).toContain("parse function");
  expect(search(sections, "nothing here", 80)).toEqual([]);
});

it("finds a section by id, title or a unique piece, and lists candidates when several match", () => {
  const sections = sectionsOf([doc("# Error handling\n\na\n\n# Errors in streams\n\nb")]);
  expect(pick(sections, "readme/error-handling")).toMatchObject({
    found: { title: "Error handling" },
  });
  expect(pick(sections, "errors in streams")).toMatchObject({
    found: { title: "Errors in streams" },
  });
  expect(pick(sections, "handling")).toMatchObject({ found: { title: "Error handling" } });
  expect(pick(sections, "error")).toMatchObject({ candidates: [{}, {}] });
});

it("reads a string from JSON that was cut off inside it", () => {
  const cut =
    '{"info":{"summary":"S","description":"line one\\nline \\"two\\" \\u00e9 and then the rest is cu';
  expect(jsonString(cut, "description")).toBe('line one\nline "two" é and then the rest is cu');
  expect(jsonString('{"info":{"version":"1.2"}}', "version")).toBe("1.2");
});

it("turns a documentation page into headed text with fenced code and list items", () => {
  const text = htmlToMarkdown(
    "<html><head><style>p{}</style></head><body><nav>menu</nav><main><h1>Crate <b>x</b></h1><p>Use <code>f()</code> &amp; more.</p><pre><code>let a = 1;\n</code></pre><ul><li>one</li><li>two</li></ul><script>bad()</script></main><footer>f</footer>",
  );
  expect(text).toBe("# Crate x\n\nUse `f()` & more.\n\n```\nlet a = 1;\n```\n\n- one\n- two");
});

it("reads a page that was cut mid-tag", () => {
  expect(htmlToMarkdown("<main><h2>Title</h2><p>text <a href='http")).toBe("## Title\n\ntext");
});

it("splits a declaration file into one section per exported declaration", () => {
  const sections = sectionsOf([
    doc(
      "/** Doc for a. */\nexport declare function a(): void;\nexport interface B {\n  x: number;\n}\nexport type C = B;",
      "ts",
      "types",
    ),
  ]);
  expect(sections.map((s) => s.title)).toEqual(["function a", "interface B", "type C"]);
  expect(sections[0]?.text).toContain("Doc for a.");
  expect(sections[1]?.text).toContain("x: number");
});

it("refuses a malformed configuration and unknown keys, and keeps defaults for none", () => {
  expect(configuration(null).readChars).toBe(6000);
  expect(() => configuration({ readChars: 5 })).toThrow(
    "readChars must be a whole number from 500 to 12000",
  );
  expect(() => configuration({ nope: 1 })).toThrow("unknown nope");
  expect(() => configuration({ source: "web" })).toThrow("source must be");
  expect(() => configuration({ includeTypes: "yes" })).toThrow("true or false");
  expect(() => configuration({ destinations: [{ destinationId: "a" }] })).toThrow(
    "needs destinationId",
  );
});

it("accepts registry mirrors, keeping the public address for the others, and refuses odd ones", () => {
  const config = configuration({ registries: { pypi: "https://mirror.example/simple//" } });
  expect(config.registries.pypi).toBe("https://mirror.example/simple/");
  expect(config.registries.npm).toBe("https://registry.npmjs.org/");
  expect(() => configuration({ registries: { npm: "ftp://x" } })).toThrow("registries.npm must be");
  expect(() => configuration({ registries: { gems: "https://x" } })).toThrow(
    "registries.gems is unknown",
  );
});
