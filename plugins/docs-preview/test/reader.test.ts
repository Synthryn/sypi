import { afterEach, describe, expect, it } from "vitest";
import { DOCS } from "./fixture.ts";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

describe("/reader reader", () => {
  it("lists the docs with the README first, filters, and opens a document with its title", async () => {
    const run = app(project(DOCS));
    await run.command();
    expect(run.choice("docs-list")?.options.map((option) => option.id)).toEqual([
      "README.md",
      "docs/api.md",
      "docs/guide.md",
    ]);
    expect(run.choice("docs-list")?.options[0]?.label).toBe("Demo project — README.md");
    await run.type("gui");
    expect(run.choice("docs-list")?.options.map((option) => option.id)).toEqual(["docs/guide.md"]);
    await run.type("zzz");
    expect(run.texts().join("\n")).toContain('No document matches "zzz"');
    expect(run.fallback()).toBe("Docs: 0 documents");
    await run.command("guide");
    expect(run.of("group")[0]?.label).toBe("docs/guide.md");
    expect(run.fallback()).toBe("Docs: docs/guide.md — Guide");
  });

  it("draws headings, lists with tasks, a table, code, a picture and numbered links", async () => {
    const run = app(project(DOCS));
    await run.command("README.md");
    const text = run.texts().join("\n");
    expect(text).toContain("◆ Demo project");
    expect(text).toContain("Welcome to the demo. See the guide [1] and the install section [2].");
    expect(text).toContain("•\u0020first item with api [3]");
    expect(text).toContain("\u2003\u2003• nested item");
    expect(text).toContain("✓ done task");
    expect(text).toContain("○ open task");
    expect(run.of("table")[0]).toMatchObject({
      columns: [
        { label: "Name", align: "left" },
        { label: "Value", align: "right" },
      ],
      rows: [
        ["a", "1"],
        ["b", "two [3]"],
      ],
    });
    expect(run.of("code")[0]).toMatchObject({ language: "ts", text: "const x = 1;" });
    expect(run.of("image")[0]).toMatchObject({ path: "docs/img/logo.png", alt: "Logo" });
    expect(run.choice("links")?.options.map((option) => option.label)).toEqual([
      "[1] guide → docs/guide.md",
      "[2] install section → docs/guide.md#install",
      "[3] api → docs/api.md",
      "[5] missing → docs/nope.md (docs/nope.md not found)",
    ]);
    expect(run.texts().find((line) => line.startsWith("External links"))).toContain(
      "[4] the site — https://example.com/page",
    );
    expect(run.buttons()).toContain("client:copy:https://example.com/page");
  });

  it("lists the headings as contents and jumps to one", async () => {
    const run = app(
      project({
        "README.md": [
          "# A",
          "",
          ...Array.from({ length: 30 }, (_, at) => `## Part ${at}\n\ntext ${at}\n`),
        ].join("\n"),
      }),
      {
        blocksShown: 6,
      },
    );
    await run.command("README.md");
    expect(run.choice("toc")?.options).toHaveLength(30);
    expect(run.texts()).toContain("… and 1 more headings");
    expect(run.texts().join("\n")).not.toContain("text 20");
    await run.pick("toc", "toc:41");
    expect(run.texts().join("\n")).toContain("◇ Part 20");
    expect(run.choice("toc")?.selectedId).toBe("toc:41");
    await run.press("contents");
    expect(run.choice("toc")).toBeUndefined();
  });

  it("pages a long document with Next and Previous", async () => {
    const run = app(
      project({
        "README.md": Array.from({ length: 10 }, (_, at) => `paragraph ${at}\n`).join("\n"),
      }),
      {
        blocksShown: 4,
      },
    );
    await run.command("README.md");
    expect(run.texts().filter((line) => line.startsWith("paragraph"))).toEqual([
      "paragraph 0",
      "paragraph 1",
      "paragraph 2",
      "paragraph 3",
    ]);
    expect(run.buttons()).not.toContain("prev");
    await run.press("next");
    await run.press("next");
    expect(run.texts().filter((line) => line.startsWith("paragraph"))).toEqual([
      "paragraph 8",
      "paragraph 9",
    ]);
    expect(run.buttons()).not.toContain("next");
    await run.press("prev");
    expect(run.texts().filter((line) => line.startsWith("paragraph"))[0]).toBe("paragraph 4");
  });

  it("follows relative links and anchors with Back and Forward, and opens other files in the editor", async () => {
    const run = app(
      project({
        ...DOCS,
        "src/code.ts": "export {};\n",
        "docs/more.md": "# More\n\n[code](../src/code.ts) [gone](nope.md)\n",
      }),
    );
    await run.command("README.md");
    await run.pick("links", "link:2");
    expect(run.of("group")[0]?.label).toBe("docs/guide.md");
    expect(run.texts().join("\n")).toContain("◇ Install");
    expect(run.choice("toc")?.selectedId).toMatch(/^toc:/u);
    expect(run.buttons()).toContain("back");
    expect(run.buttons()).not.toContain("forward");
    await run.press("back");
    expect(run.of("group")[0]?.label).toBe("README.md");
    expect(run.buttons()).toContain("forward");
    await run.press("forward");
    expect(run.of("group")[0]?.label).toBe("docs/guide.md");
    await run.command("docs/more.md");
    await run.pick("links", "link:1");
    expect(run.kinds("workspace.open")[0]).toMatchObject({ path: "src/code.ts" });
    await run.pick("links", "link:2");
    expect(run.texts()[0]).toBe("Broken link: docs/nope.md not found.");
  });

  it("goes back to the page it left, not the top of the document", async () => {
    const lines = [
      "# T",
      ...Array.from({ length: 12 }, (_, at) => `para ${at}\n`),
      "[g](docs/guide.md)\n",
    ];
    const run = app(project({ ...DOCS, "README.md": lines.join("\n") }), { blocksShown: 5 });
    await run.command("README.md");
    await run.press("next");
    await run.press("next");
    await run.pick("links", "link:1");
    await run.press("back");
    expect(run.texts().join("\n")).toContain("para 9");
    expect(run.texts().join("\n")).not.toContain("para 0");
  });

  it("follows the settings: glyphs, link numbers, rows, images and code lines", async () => {
    const run = app(project(DOCS), {
      headingGlyphs: ["#", "##", "###", "####", "#####", "######"],
      bulletGlyph: "-",
      linkNumbers: false,
      tableRows: 3,
    });
    await run.command("README.md");
    expect(run.texts().join("\n")).toContain("# Demo project");
    expect(run.texts().join("\n")).toContain(
      "Welcome to the demo. See the guide and the install section.",
    );
    expect(run.texts().join("\n")).toContain("- first item with api");
    run.nextConfig({ showImages: false, codeLines: 5 });
    await run.command("README.md");
    expect(run.of("image")).toHaveLength(0);
    expect(run.texts().join("\n")).toContain("[image: Logo — not drawn]");
  });

  it("falls back to plain text when the client draws no tables, code or pictures", async () => {
    const run = app(project(DOCS), null, {
      drawn: { badges: false, table: false, code: false, image: false, progress: false },
    });
    await run.command("README.md");
    expect(run.of("table")).toHaveLength(0);
    expect(run.of("image")).toHaveLength(0);
    const text = run.texts().join("\n");
    expect(text).toContain("Name  Value");
    expect(text).toContain("```ts\nconst x = 1;\n```");
  });

  it("clips a long code block and a long table", async () => {
    const code = ["```", ...Array.from({ length: 100 }, (_, at) => `line ${at}`), "```"].join("\n");
    const table = ["| n |", "| - |", ...Array.from({ length: 40 }, (_, at) => `| ${at} |`)].join(
      "\n",
    );
    const run = app(project({ "README.md": `${code}\n\n${table}\n` }));
    await run.command("README.md");
    expect(run.of("code")[0]?.text.split("\n")).toHaveLength(60);
    expect(run.texts()).toContain("… 40 more lines");
    expect(run.of("table")[0]?.rows).toHaveLength(30);
    expect(run.texts()).toContain("… 10 more rows");
  });

  it("refuses to draw a picture that leaves the workspace and never reads past it", async () => {
    const run = app(project({ "README.md": "![x](../secret.png)\n\n[o](../../etc/hosts)\n" }));
    await run.command("README.md");
    expect(run.of("image")).toHaveLength(0);
    await run.pick("links", "link:1");
    expect(run.texts()[0]).toBe("../../etc/hosts points outside the workspace.");
  });
});
