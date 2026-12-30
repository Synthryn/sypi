import { afterEach, describe, expect, it } from "vitest";
import { mount, rowWith, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const call = (output: unknown, name = "reader_formats") => ({
  id: "r1",
  name,
  input: "{}",
  output: JSON.stringify(output),
  ok: true,
});
const open = { tools: { collapsedOther: false } };
const file = (path: string) => ({ path, size: 10, dir: false });

const hit = (path: string, startLine: number, text: string) => ({
  path,
  startLine,
  endLine: startLine,
  text,
  captures: { A: "log" },
});

describe("a package's JSON result", () => {
  it("draws a refusal as its message with the status, leaving out flags that are off", async () => {
    const m = await mount(
      [
        call({
          refused: true,
          signal: null,
          status: "refused",
          text: "No migration tool found.",
          timedOut: false,
          truncated: false,
          attempts: 2,
        }),
      ],
      open,
    );
    const frame = m.view.frame();
    expect(frame).toContain("refused");
    expect(frame).toContain("No migration tool found.");
    expect(frame).toContain("attempts");
    for (const noise of ["signal", "timedOut", "truncated"]) expect(frame).not.toContain(noise);
  });

  it("draws a reader result as a card: type, path, size, summary, truncation and metadata", async () => {
    const m = await mount(
      [
        call({
          kind: "pdf",
          path: "docs/spec.pdf",
          size: 2048,
          count: 12,
          summary: "PDF, 12 pages",
          text: "",
          truncated: true,
          meta: [{ key: "Title", value: "Spec" }],
          columns: [],
          rows: [],
          entries: [],
        }),
      ],
      open,
    );
    const frame = m.view.frame();
    for (const text of ["pdf", "docs/spec.pdf", "2.0 KiB", "PDF, 12 pages", "truncated", "Title"]) {
      expect(frame).toContain(text);
    }
    expect(frame).not.toContain('"summary"');
  });

  it("draws a status chip beside the type", async () => {
    const m = await mount(
      [
        call({
          type: "json",
          status: "404 Not Found",
          tone: "danger",
          path: "GET https://api.test/users/9",
          summary: "12 ms",
          text: "",
        }),
      ],
      open,
    );
    const frame = m.view.frame();
    expect(frame).toContain("404 Not Found");
    expect(frame).toContain("GET https://api.test/users/9");
    expect(frame).not.toContain('"status"');
  });

  it("draws columns and rows as a table whose columns line up", async () => {
    const m = await mount(
      [
        call({
          kind: "sqlite",
          path: "a.db",
          columns: ["id", "name"],
          rows: [
            ["1", "alpha"],
            ["22", "b"],
          ],
        }),
      ],
      open,
    );
    const rows = m.view.frame().split("\n");
    const at = (text: string) => rows.find((row) => row.includes(text))?.indexOf(text) ?? -1;
    expect(at("name")).toBeGreaterThan(0);
    expect(at("alpha")).toBe(at("name"));
    const small = rows.find((row) => row.includes("22"))?.indexOf("b");
    expect(small).toBe(at("name"));
  });

  it("draws archive entries as an indented tree and folds the rest behind a button", async () => {
    const entries = [
      { path: "src/", size: 0, dir: true },
      { path: "src/a.ts", size: 10, dir: false },
      { path: "src/b.ts", size: 20, dir: false },
    ];
    const m = await mount([call({ kind: "zip", path: "a.zip", entries })], {
      ...open,
      pluginViews: { resultRows: 2 },
    });
    const frame = m.view.frame();
    expect(frame).toContain("a.ts");
    expect(frame).not.toContain("b.ts");
    await toggle(m, /Show 1 more/u);
    expect(m.view.frame()).toContain("b.ts");
  });

  it("reads a JSON file's text as folding keys instead of a block of braces", async () => {
    const text = JSON.stringify({ users: [{ name: "ada" }], meta: { total: 3 } });
    const m = await mount([call({ kind: "json", path: "d.json", summary: "object", text })], open);
    const frame = m.view.frame();
    expect(frame).toContain("users");
    expect(frame).toContain("meta");
    expect(frame).not.toContain('"users"');
  });

  it("draws a command's unified diff with the diff view, not as plain lines", async () => {
    const text =
      "diff --git a/n.txt b/n.txt\n--- a/n.txt\n+++ b/n.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three";
    const m = await mount([call({ text, truncated: false }, "git_diff")], open);
    const frame = m.view.frame();
    expect(frame).toContain("three");
    expect(frame).not.toContain("diff --git");
  });

  it("shows the folders above files an archive lists without folder entries", async () => {
    const entries = [
      { path: "src/app.ts", size: 10, dir: false },
      { path: "src/lib/util.ts", size: 20, dir: false },
    ];
    const m = await mount([call({ kind: "zip", path: "a.zip", entries })], open);
    const frame = m.view.frame();
    expect(frame).toContain("src/");
    expect(frame).toContain("lib/");
    expect(frame.indexOf("src/")).toBeLessThan(frame.indexOf("app.ts"));
  });

  it("lists an archive folder by folder with no ./ root, whatever order it was packed in", async () => {
    const entries = [
      { path: "./", size: 0, dir: true },
      file("./src/lib/util.ts"),
      file("./README.md"),
      file("./src/app/main.ts"),
      { path: "./src/", size: 0, dir: true },
    ];
    const m = await mount([call({ kind: "tar", path: "a.tar", entries })], open);
    const rows = m.view.frame().split("\n");
    const at = (text: string) => rows.findIndex((row) => row.includes(text));
    const names = ["src/", "app/", "main.ts", "lib/", "util.ts", "README.md"];
    expect(names.map(at)).toEqual(names.map(at).toSorted((a, b) => a - b));
    expect(names.every((name) => at(name) > 0)).toBe(true);
    expect(rows.some((row) => row.includes("./"))).toBe(false);
    const column = (text: string) => rows[at(text)]?.indexOf(text) ?? -1;
    expect(column("main.ts")).toBeGreaterThan(column("app/"));
    expect(column("app/")).toBeGreaterThan(column("src/"));
    expect(column("README.md")).toBe(column("src/"));
  });

  it("draws search matches grouped by file, each snippet at its own line numbers", async () => {
    const m = await mount(
      [
        call(
          {
            language: "typescript",
            pattern: "$A.info($$$)",
            count: 3,
            files: 2,
            truncated: false,
            matches: [
              hit("src/a.ts", 12, "log.info('first')"),
              hit("src/a.ts", 40, "log.info('second')"),
              hit("src/b.ts", 7, "log.info('third')"),
            ],
          },
          "code_ast_search",
        ),
      ],
      open,
    );
    const frame = m.view.frame();
    expect(frame.split("src/a.ts")).toHaveLength(2);
    expect(frame).toContain("3 matches in 2 files");
    expect(frame).toContain("A = log");
    expect(rowWith(frame, "first")).toContain("12");
    expect(rowWith(frame, "second")).toContain("40");
    expect(frame.indexOf("src/a.ts")).toBeLessThan(frame.indexOf("third"));
    expect(frame).not.toContain('"matches"');
  });

  it("says why a search found nothing, and honours the count label setting", async () => {
    const m = await mount(
      [
        call(
          {
            language: "rust",
            pattern: "fn $A()",
            count: 0,
            matches: [],
            message: "Unsupported language: rust",
          },
          "code_ast_search",
        ),
      ],
      { ...open, search: { matchesLabel: "{n} hits / {files} files" } },
    );
    const frame = m.view.frame();
    expect(frame).toContain("Unsupported language: rust");
    expect(frame).toContain("0 hits / 0 files");
  });

  it("draws a command result as its command, exit chip, duration and output, hiding what is false or null", async () => {
    const output = {
      host: "lh",
      exitCode: 0,
      refused: false,
      command: "uname -a",
      signal: null,
      stdout: "Darwin box 25.2.0\n",
      stderr: "",
      truncated: false,
      timedOut: false,
      durationMs: 31,
    };
    const frame = (await mount([call(output, "ssh_exec")], open)).view.frame();
    for (const text of ["$ uname -a", "exit 0", "31ms", "Darwin box 25.2.0", "lh"])
      expect(frame).toContain(text);
    for (const noise of ["signal", "refused", "timedOut", "truncated", "false", "null"])
      expect(frame).not.toContain(noise);
  });

  it("draws a command line longer than one text element holds", async () => {
    const output = { exitCode: 0, command: `echo ${"word ".repeat(16_000)}`, stdout: "done\n" };
    const frame = (await mount([call(output, "ssh_exec")], open)).view.frame();
    expect(frame).toContain("$ echo word word");
  });

  it("marks a failed, timed-out or cut command result and shows its error output", async () => {
    const output = {
      host: "lh",
      exitCode: 2,
      refused: false,
      command: "make",
      signal: "SIGTERM",
      stdout: "",
      stderr: "boom\n",
      truncated: true,
      timedOut: true,
      durationMs: 5000,
    };
    const frame = (await mount([call(output, "ssh_exec")], open)).view.frame();
    for (const text of [
      "exit 2",
      "timed out",
      "signal SIGTERM",
      "5.0s",
      "boom",
      "output truncated",
    ])
      expect(frame).toContain(text);
  });

  it("a refused command shows why and no exit code", async () => {
    const output = {
      host: "lh",
      exitCode: null,
      refused: true,
      command: "",
      signal: null,
      stdout: "",
      stderr: "Host lh is not approved.",
      truncated: false,
      timedOut: false,
      durationMs: 0,
    };
    const frame = (await mount([call(output, "ssh_exec")], open)).view.frame();
    expect(frame).toContain("refused");
    expect(frame).toContain("Host lh is not approved.");
    expect(frame).not.toContain("exit ");
  });

  it("shows other JSON as folding key and value rows instead of a raw block", async () => {
    const m = await mount([call({ status: "ok", nested: { inner: { deep: 1 } } }, "ping")], open);
    const frame = m.view.frame();
    expect(frame).toContain("status");
    expect(frame).toContain("ok");
    expect(frame).toContain("nested");
    expect(frame).not.toContain('"status"');
    expect(frame).not.toContain("deep");
    expect(frame).toContain("inner");
    await toggle(m, /inner/u);
    expect(m.view.frame()).toContain("deep");
  });

  it("opens the records of a list so a diagnostic's message reads without a click", async () => {
    const m = await mount(
      [call({ ok: true, diagnostics: [{ level: "warning", message: "command denied" }] }, "ping")],
      open,
    );
    expect(m.view.frame()).toContain("command denied");
  });

  it("draws a command-style { text, truncated } result as its text, with a chip only when cut", async () => {
    const m = await mount(
      [call({ text: "## main\n M a.txt", truncated: false }, "git_status")],
      open,
    );
    const frame = m.view.frame();
    expect(frame).toContain("## main");
    expect(frame).toContain("M a.txt");
    expect(frame).not.toContain("truncated");
    expect(frame).not.toContain("false");
  });

  it("masks a secret in a JSON value and still draws the structured card", async () => {
    const m = await mount(
      [call({ status: "ok", snippet: 'const password = "hunter2value";' }, "ping")],
      open,
    );
    const frame = m.view.frame();
    expect(frame).toContain("snippet");
    expect(frame).not.toContain('"status"');
    expect(frame).not.toContain("hunter2value");
  });
});
