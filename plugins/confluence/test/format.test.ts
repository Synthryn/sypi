import { describe, expect, it } from "vitest";
import { fromAdf } from "../src/adf.ts";
import { toMarkdown } from "../src/markdown.ts";
import { fromStorage } from "../src/storage.ts";
import { toStorage } from "../src/toStorage.ts";
import { ADF, STORAGE } from "./fixtures.ts";

const md = (storage: string) => toMarkdown(fromStorage(storage));

describe("storage format to Markdown", () => {
  const out = md(STORAGE);

  it("maps headings, marks, links and entities", () => {
    expect(out).toContain("# Release roadmap");
    expect(out).toContain(
      "Plan with **bold**, *italic*, `code` and a [link](https://example.com/x) & entities — done.",
    );
  });

  it("maps nested lists, numbered lists and tasks", () => {
    expect(out).toContain("- Ship search\n  - Spaces list\n- Ship pages");
    expect(out).toContain("1. First\n2. Second");
    expect(out).toContain("- [x] Write docs\n- [ ] Tag release");
  });

  it("keeps code macros as fenced code with their language, and CDATA as written", () => {
    expect(out).toContain('```python\nif a < b and c > d:\n    print("ok")\n```');
    const code = fromStorage(STORAGE).find((segment) => segment.kind === "code");
    expect(code).toEqual({
      kind: "code",
      language: "python",
      text: 'if a < b and c > d:\n    print("ok")',
    });
  });

  it("maps a table with a header row, escaping the bar and filling the short row", () => {
    expect(out).toContain("| Name | Score |\n| --- | --- |\n| Ana | 9 \\| 10 |\n| Bo |  |");
    const table = fromStorage(STORAGE).find((segment) => segment.kind === "table");
    expect(table).toMatchObject({ header: true, columns: ["Name", "Score"] });
  });

  it("draws panels as quotes with their title and an expand as its title and body", () => {
    expect(out).toContain("> **Info — Heads up**\n>\n> Freeze is on **Friday**.");
    expect(out).toContain("**More detail**\n\nHidden words.");
  });

  it("names macros it cannot show instead of dropping them", () => {
    expect(out).toContain("[Unsupported Confluence macro: toc]");
    expect(out).toContain("[Unsupported Confluence macro: drawio]");
  });

  it("maps page links, mentions, statuses, images, quotes and rules", () => {
    expect(out).toContain("[Design notes](page:Design notes)");
    expect(out).toContain("@Ana Lopez");
    expect(out).toContain("status [IN PROGRESS].");
    expect(out).toContain("![Diagram](attachment:arch.png)");
    expect(out).toContain("> Quoted line");
    expect(out.trimEnd().endsWith("---")).toBe(true);
  });

  it("keeps the words of a page that was cut mid-markup", () => {
    expect(md("<h2>Top</h2><p>Half a <strong>par")).toBe("## Top\n\nHalf a **par**");
    expect(md("<p>one</p><ul><li>a<li>b")).toContain("- a");
  });

  it("reads text outside any block as a paragraph, and an empty page as nothing", () => {
    expect(md("plain <b>words</b>")).toBe("plain **words**");
    expect(md("")).toBe("");
  });

  it("keeps an unknown macro's body after its placeholder", () => {
    expect(
      md(
        '<ac:structured-macro ac:name="mystery"><ac:rich-text-body><p>inside</p></ac:rich-text-body></ac:structured-macro>',
      ),
    ).toBe("[Unsupported Confluence macro: mystery]\n\ninside");
  });
});

describe("Atlassian document format to Markdown", () => {
  const out = toMarkdown(fromAdf(ADF));

  it("maps text, marks, links, mentions and line breaks", () => {
    expect(out).toContain("## Meeting notes");
    expect(out).toContain("Agreed **firmly** on [docs](https://example.com/docs)\n@Ana");
  });

  it("maps lists, tasks, code, panels and tables", () => {
    expect(out).toContain("- Alpha\n  1. Nested\n- Beta");
    expect(out).toContain("- [x] Ship");
    expect(out).toContain("```js\nconst a = 1;\n```");
    expect(out).toContain("> **Warning**\n>\n> Careful");
    expect(out).toContain("| Key | Value |\n| --- | --- |\n| a | 1 |");
  });

  it("names extensions and nodes it cannot show", () => {
    expect(out).toContain("[Unsupported Confluence macro: roadmap]");
    expect(out).toContain("[Unsupported Confluence node: blockCard]");
  });

  it("says so for a document that is not JSON", () => {
    expect(toMarkdown(fromAdf("{not json"))).toContain("could not be read");
  });
});

describe("Markdown to storage format", () => {
  it("escapes markup in text and keeps inline marks", () => {
    expect(toStorage("Hello **b** *i* `c` ~~s~~ <tag> & [l](https://x.y)")).toBe(
      '<p>Hello <strong>b</strong> <em>i</em> <code>c</code> <span style="text-decoration: line-through;">s</span> &lt;tag&gt; &amp; <a href="https://x.y">l</a></p>',
    );
  });

  it("does not make a link out of a javascript: address", () => {
    expect(toStorage("[x](javascript:alert(1))")).not.toContain("<a ");
  });

  it("makes headings, rules, quotes and line breaks", () => {
    expect(toStorage("## Goals\n\nline one\nline two\n\n---\n\n> quoted")).toBe(
      "<h2>Goals</h2><p>line one<br />line two</p><hr /><blockquote><p>quoted</p></blockquote>",
    );
  });

  it("nests lists by indentation and keeps bullets apart from numbers", () => {
    expect(toStorage("- a\n  - b\n- c\n\n1. one\n2. two")).toBe(
      "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul><ol><li>one</li><li>two</li></ol>",
    );
  });

  it("makes to-dos into tasks with ids that depend only on the words", () => {
    const made = toStorage("- [x] done\n- [ ] todo");
    expect(made).toBe(toStorage("- [x] done\n- [ ] todo"));
    expect(made).toMatch(
      /^<ac:task-list><ac:task><ac:task-id>\d+<\/ac:task-id><ac:task-status>complete<\/ac:task-status><ac:task-body>done<\/ac:task-body><\/ac:task><ac:task><ac:task-id>\d+<\/ac:task-id><ac:task-status>incomplete/u,
    );
  });

  it("wraps code in the code macro, maps the language, and survives ]]> in the code", () => {
    expect(toStorage("```ts\nlet a = 1 < 2;\n```")).toBe(
      '<ac:structured-macro ac:name="code" ac:schema-version="1"><ac:parameter ac:name="language">javascript</ac:parameter><ac:plain-text-body><![CDATA[let a = 1 < 2;]]></ac:plain-text-body></ac:structured-macro>',
    );
    expect(toStorage("```\nx ]]> y\n```")).toContain("<![CDATA[x ]]]]><![CDATA[> y]]>");
    expect(toStorage("```cobol\nx\n```")).not.toContain("ac:parameter");
  });

  it("makes a table with a header row", () => {
    expect(toStorage("| A | B |\n| - | - |\n| 1 | 2 |")).toBe(
      "<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>",
    );
  });

  it("makes page links and pictures from the forms the reader writes", () => {
    expect(toStorage("[Design](page:ENG/Design notes)")).toContain(
      '<ac:link><ri:page ri:space-key="ENG" ri:content-title="Design notes" />',
    );
    expect(toStorage("![alt](https://x.y/i.png)")).toContain(
      '<ri:url ri:value="https://x.y/i.png" />',
    );
  });

  it("reads back as the Markdown it was made from", () => {
    const source = [
      "# Title",
      "Some **bold** and `code`.",
      "- a\n  - b",
      "1. one\n2. two",
      "- [x] done",
      "```python\nprint(1)\n```",
      "| A | B |\n| --- | --- |\n| 1 | 2 |",
      "> quoted",
    ].join("\n\n");
    expect(md(toStorage(source))).toBe(source);
  });
});
