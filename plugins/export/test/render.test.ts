import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffLines } from "../src/diff.ts";
import { markdownToHtml } from "../src/markdown.ts";
import { render } from "../src/render.ts";
import { buildItems, callsIn, type StoredRow } from "../src/session.ts";
import { parseRequest } from "../src/target.ts";

const meta = { title: "T", exportedAt: new Date("2026-11-26T10:00:00Z"), sessionId: "s1" };
const row = (
  kind: StoredRow["kind"],
  content: unknown,
  extra: Partial<StoredRow> = {},
): StoredRow => ({
  kind,
  effectId: null,
  contentJson: JSON.stringify(content),
  opaqueJson: null,
  ...extra,
});

describe("session items", () => {
  const rows: StoredRow[] = [
    row("user-message", { text: "fix it" }),
    row(
      "assistant-message",
      { text: "" },
      {
        opaqueJson: JSON.stringify([
          { type: "tool_use", id: "c1", name: "read", input: { path: "a.ts" } },
        ]),
      },
    ),
    row(
      "tool-result",
      { status: "completed", operation: "read", text: "one\ntwo\nthree\n" },
      { effectId: "c1" },
    ),
    row(
      "assistant-message",
      { text: "" },
      {
        opaqueJson: JSON.stringify([
          {
            type: "tool_use",
            id: "c2",
            name: "edit",
            input: { path: "a.ts", expectedRevision: "r", replacement: "one\n2\nthree\n" },
          },
        ]),
      },
    ),
    row("tool-result", { status: "completed", operation: "edit" }, { effectId: "c2" }),
    row("assistant-message", { text: "Changed line two." }),
  ];

  it("joins calls to results and turns an edit after a read into a line diff", () => {
    const items = buildItems(rows);
    expect(items.map((item) => item.kind)).toEqual(["message", "tool", "tool", "message"]);
    const edit = items[2];
    expect(edit).toMatchObject({ kind: "tool", name: "edit", target: "a.ts" });
    expect(edit?.kind === "tool" ? edit.diff : "").toBe(" one\n-two\n+2\n three\n ");
  });

  it("finds calls in Chat Completions and Google shapes", () => {
    expect(
      callsIn({ tool_calls: [{ id: "x", function: { name: "n", arguments: '{"q":1}' } }] }),
    ).toEqual([{ id: "x", name: "n", input: { q: 1 } }]);
    expect(callsIn({ functionCall: { id: "y", name: "m", args: { a: 1 } } })).toHaveLength(1);
  });

  it("limits a diff to hunks with context", () => {
    const before = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
    const after = before.replace("l15", "changed");
    const diff = diffLines(before, after).split("\n");
    expect(diff).toContain("-l15");
    expect(diff).toContain("+changed");
    expect(diff.length).toBeLessThan(12);
  });
});

describe("a package tool call", () => {
  it("is named by its package and tool, with its arguments and text, not an alias", () => {
    const [tool] = buildItems([
      row(
        "assistant-message",
        { text: "" },
        {
          opaqueJson: JSON.stringify([
            {
              type: "function_call",
              id: "item-1",
              call_id: "call-1",
              name: "t_h",
              arguments: '{"path":"a"}',
            },
          ]),
        },
      ),
      row(
        "tool-result",
        {
          operation: "plugin-tool",
          provenance: { key: { packageId: "git", contributionId: "git.status" } },
          status: "completed",
          value: { text: "## main\n", truncated: false },
        },
        { effectId: "call-1" },
      ),
    ]);
    expect(tool).toMatchObject({ kind: "tool", name: "git.status", output: "## main\n" });
    expect(tool).toMatchObject({ summary: "path: a" });
  });
});

describe("rendering", () => {
  const items = buildItems([
    row("user-message", { text: "key sk-abcdefghijklmnopqrstuvwx0123 <b>" }),
    row("assistant-message", {
      text: "```js\nconst a = 'x'; // hi\n```\n[bad](javascript:alert(1)) [ok](https://example.com)",
    }),
  ]);

  it("masks secrets and escapes markup in both formats", () => {
    const html = render("html", items, meta);
    const md = render("md", items, meta);
    expect(html.redactions).toBe(1);
    for (const { content } of [html, md])
      expect(content).not.toContain("sk-abcdefghijklmnopqrstuvwx0123");
    expect(html.content).toContain("&lt;b&gt;");
    expect(html.content).toContain('<span class="t-comment">// hi</span>');
    expect(html.content).toContain('href="https://example.com"');
    expect(html.content).not.toContain('javascript:alert(1)"');
  });

  it("shows the export time readably and counts entries in the singular", () => {
    const one = buildItems([row("user-message", { text: "hi" })]);
    const { content } = render("html", one, meta);
    expect(content).toContain("Nov 26, 2026, 10:00 AM UTC");
    expect(content).toContain("1 entry");
    expect(content).toContain('datetime="2026-11-26T10:00:00.000Z"');
  });

  it("keeps tool calls collapsible in HTML and Markdown", () => {
    const tool = buildItems([
      row("tool-result", { status: "failed", text: "boom ``` end" }, { effectId: "z" }),
    ]);
    expect(render("html", tool, meta).content).toContain(
      '<details class="tool"><summary class="failed">',
    );
    const md = render("md", tool, meta).content;
    expect(md).toContain("<details>");
    expect(md).toContain("````");
  });

  it("renders lists, headings and quotes", () => {
    const out = markdownToHtml("# Title\n\n- a\n- b\n\n1. x\n\n> q");
    expect(out).toContain("<h3>Title</h3>");
    expect(out).toContain("<ul><li>a</li><li>b</li></ul>");
    expect(out).toContain("<ol><li>x</li></ol>");
    expect(out).toContain("<blockquote><p>q</p></blockquote>");
  });
});

describe("request parsing", () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-export-args-")));
  const now = new Date("2026-11-26T10:11:12Z");

  it("defaults to HTML under the workspace and infers the format from the extension", () => {
    expect(parseRequest("", workspace, now, "abcdef123456")).toEqual({
      format: "html",
      path: join(workspace, "sypi-exports", "session-20261126T101112-abcdef12.html"),
    });
    expect(parseRequest("out/x.md", workspace, now, "s")).toMatchObject({ format: "md" });
    expect(parseRequest("out/x --format=md", workspace, now, "s")).toEqual({
      format: "md",
      path: join(workspace, "out", "x.md"),
    });
  });

  it("refuses unknown formats, options, conflicts, escapes and symlinked escapes", () => {
    for (const bad of [
      "--format pdf",
      "--bogus",
      "a.md --format html",
      "../x.md",
      "/etc/x.md",
      "a b",
    ])
      expect(() => parseRequest(bad, workspace, now, "s"), bad).toThrow(/.+/u);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-export-out-")));
    mkdirSync(join(workspace, "d"));
    symlinkSync(outside, join(workspace, "d", "link"));
    expect(() => parseRequest("d/link/x.md", workspace, now, "s")).toThrow("inside the workspace");
  });
});

describe("a secret file read in the session", () => {
  const tool = (operation: string, path: string, value: Record<string, unknown>, id: string) => [
    row(
      "assistant-message",
      { text: "" },
      { opaqueJson: JSON.stringify([{ type: "tool_use", id, name: operation, input: value }]) },
    ),
    row(
      "tool-result",
      { status: "completed", operation, path, text: value["content"] ?? "" },
      { effectId: id },
    ),
  ];
  const before = "SMTP_LOGIN=blue-harbor-42\nPIN=482913\n";
  const items = buildItems([
    ...tool("read", ".env", { path: ".env", content: before }, "a"),
    ...tool("write", ".env", { path: ".env", content: `${before}HOST=quiet-river-7\n` }, "b"),
  ]);

  it("has every value masked in the file and the preview, output and diff alike", () => {
    for (const format of ["html", "md"] as const) {
      const out = render(format, items, meta);
      const written = out.content + JSON.stringify(out.items);
      for (const value of ["blue-harbor-42", "482913", "quiet-river-7"])
        expect(written).not.toContain(value);
      expect(written).toContain("SMTP_LOGIN=");
      // The read's output, and the write's output and diff; its summary holds no file text.
      expect(out.redactions).toBe(3);
    }
  });

  it("still masks a secret where it later appears bare", () => {
    const out = render(
      "md",
      buildItems([
        ...tool("read", "a.sh", { path: "a.sh", content: "API_TOKEN=zq81hfa0c7de\n" }, "a"),
        row("assistant-message", { text: "it is zq81hfa0c7de" }),
      ]),
      meta,
    );
    expect(out.content).not.toContain("zq81hfa0c7de");
  });
});
