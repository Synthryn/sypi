import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { apply, diffText, replaceText, steps } from "../src/replace.ts";
import { compile } from "../src/search.ts";
import { cleanup, project, read, settings } from "./helpers.ts";

afterEach(cleanup);

const re = (pattern: string, regex = false) =>
  compile({ pattern, regex, caseSensitive: false, wholeWord: false, include: "", exclude: "" });
const edit = (text: string, pattern: string, replacement: string, regex = false) =>
  replaceText(re(pattern, regex), text, { text: replacement, literal: !regex }, 2000);
const after = (text: string, pattern: string, replacement: string, regex = false) =>
  edit(text, pattern, replacement, regex).rawAfter.join("\n");

describe("replacing text", () => {
  it("plain text takes the replacement as typed", () => {
    expect(after("a.b a.b\n", "a.b", "$1$&")).toBe("$1$& $1$&\n");
  });

  it("a regular expression expands groups, named groups and the whole match", () => {
    expect(after("2024-05-06\n", "(\\d+)-(\\d+)-(\\d+)", "$3/$2/$1", true)).toBe("06/05/2024\n");
    expect(after("k=v\n", "(?<key>\\w)=(\\w)", "$<key>:$2 [$&] $$", true)).toBe("k:v [k=v] $\n");
    expect(after("ab\n", "a", "$'|$`|$9", true)).toBe("b||$9b\n");
  });

  it("keeps Windows line endings and leaves empty matches and no-op replacements alone", () => {
    const crlf = edit("a x\r\nb\r\n", "x", "y");
    expect(crlf.rawAfter.join("\n")).toBe("a y\r\nb\r\n");
    expect(crlf.changes).toEqual([{ line: 1, before: "a x", after: "a y" }]);
    expect(edit("abc\n", "x*", "-", true).matches).toBe(0);
    expect(edit("abc\n", "b", "b").matches).toBe(0);
  });

  it("the diff shows each change with a line of context and merges close ones", () => {
    const text = ["one", "two ZZ", "three", "four", "five", "six", "seven ZZ", "eight"].join("\n");
    expect(diffText(edit(text, "ZZ", "Y"), 10_000)).toBe(
      [
        "@@ -1,3 +1,3 @@",
        " one",
        "-two ZZ",
        "+two Y",
        " three",
        "@@ -6,3 +6,3 @@",
        " six",
        "-seven ZZ",
        "+seven Y",
        " eight",
      ].join("\n"),
    );
  });

  it("a diff over its budget ends with how many changed lines are left", () => {
    const text = Array.from({ length: 40 }, (_, i) => `line ${i} x`).join("\n\n\n\n");
    const diff = diffText(edit(text, "x", "y"), 400);
    expect(diff).toMatch(/… \d+ more changed lines$/u);
    expect(Buffer.byteLength(diff)).toBeLessThan(500);
  });
});

const line = (i: number) => `row ${i} needle ${"p".repeat(100)}`;

describe("the writes", () => {
  it("a small change is one write", () => {
    const text = "alpha\nbeta x\ngamma\n";
    const planned = steps(text, edit(text, "x", "y"));
    expect(planned).toHaveLength(1);
    expect(planned?.[0]?.patch).toEqual({ oldText: "x", newText: "y" });
  });

  it("a change too spread out for one write is split, last lines first, each from the last digest", async () => {
    const text = `${Array.from({ length: 400 }, (_, i) => line(i)).join("\n")}\n`;
    const root = project({ "big.txt": text });
    const writes: { expectedDigest: string | null; oldText?: string }[] = [];
    const done = await apply(
      root,
      ["big.txt"],
      re("needle"),
      { text: "NEEDLE", literal: true },
      settings(),
      async (spec) => {
        writes.push(spec as never);
        const s = spec as unknown as { path: string; oldText: string; newText: string };
        const now = readFileSync(s.path, "utf8");
        writeFileSync(
          s.path,
          now.replace(s.oldText, () => s.newText),
        );
        return { status: "written" };
      },
    );
    expect(done).toMatchObject({ files: 1, matches: 400, notes: [] });
    expect(writes.length).toBeGreaterThan(1);
    expect(new Set(writes.map((w) => w.expectedDigest)).size).toBe(writes.length);
    expect(read(root, "big.txt")).toBe(text.replaceAll("needle", "NEEDLE"));
  });
});

const files = () => project({ "a.txt": "x\n", "b.txt": "x\n", "c.txt": "x\n" });
const refuseB = (done: string[]) => async (spec: { kind: string; path?: string }) => {
  if (spec.path?.endsWith("b.txt")) throw new Error("denied");
  done.push(String(spec.path));
  return { status: "written" };
};

describe("approvals", () => {
  const run = (root: string, approvals: string, done: string[]) =>
    apply(
      root,
      ["a.txt", "b.txt", "c.txt"],
      re("x"),
      { text: "y", literal: true },
      settings({ approvals }),
      refuseB(done) as never,
    );

  it("with file approvals a refusal stops the rest", async () => {
    const done: string[] = [];
    const result = await run(files(), "file", done);
    expect(done.map((p) => p.slice(-5))).toEqual(["a.txt"]);
    expect(result.files).toBe(1);
    expect(result.notes[0]).toMatch(/^b\.txt was not written \(denied\)/u);
  });

  it("with batch approvals a refusal skips only that file", async () => {
    const done: string[] = [];
    const result = await run(files(), "batch", done);
    expect(done.map((p) => p.slice(-5))).toEqual(["a.txt", "c.txt"]);
    expect(result.files).toBe(2);
  });

  it("a file that changed since the search is reported, not written", async () => {
    const root = files();
    writeFileSync(join(root, "a.txt"), "nothing here\n");
    const done: string[] = [];
    const result = await run(root, "batch", done);
    expect(result.notes[0]).toMatch(/^a\.txt no longer has a match/u);
  });
});
