import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import {
  extensionFor,
  linksIn,
  pathsIn,
  plainText,
  proseOf,
} from "../../../../../apps/sypi/src/features/context-menu/text.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("plainText", () => {
  it("drops markdown markers but keeps the words, link text and code", () => {
    const markdown =
      "# Title\n\nSome **bold** and _soft_ text with `code` and [a link](https://x.dev/y).\n\n> quoted\n\n```ts\nconst a = 1;\n```";
    expect(plainText(markdown)).toBe(
      "Title\n\nSome bold and soft text with code and a link.\n\nquoted\n\nconst a = 1;",
    );
  });

  it.each([
    [
      "python names and comments",
      "```python",
      '# setup\nclass A:\n    def __init__(self, *args, **kwargs):\n        self.x = args\n\nif __name__ == "__main__":\n    A()',
    ],
    [
      "shell comment and backticks",
      "```bash",
      "# build\n#!/bin/sh\necho `date` > out\ncat < in > out",
    ],
    ["a markdown sample", "````md", "# Title\n> quote\n[a](b.md)\n```js\nx\n```"],
    ["index calls and products", "```js", "const r = handlers[name](event);\nconst p = 2 * a * b;"],
    ["globs and variables", "```sh", "rm -rf **/dist **/build\necho $__a__b"],
    ["leading spaces", "```py", "    indented = 1\n        more = 2"],
    ["trailing blanks", "```txt", "keep two  \n\n"],
  ])("keeps fenced code as written: %s", (_, fence, code) => {
    const mark = /^`+/u.exec(fence)?.[0] ?? "";
    expect(plainText(`Run **this**:\n\n${fence}\n${code}\n${mark}\n\nThen _stop_.`)).toBe(
      `Run this:\n\n${code}\n\nThen stop.`,
    );
  });

  it("keeps inline code as written, inside emphasis too", () => {
    expect(plainText("**Use `rm **/a **/b`** or ``a ` b`` and `__init__`")).toBe(
      "Use rm **/a **/b or a ` b and __init__",
    );
  });
});

describe("proseOf", () => {
  it("removes fenced blocks so a link inside code is not offered", () => {
    const text = "see https://a.dev\n```sh\ncurl https://b.dev\n```\nand https://c.dev";
    expect(linksIn(proseOf(text), 10)).toEqual(["https://a.dev", "https://c.dev"]);
  });
});

describe("linksIn", () => {
  it("finds each address once, without trailing punctuation, up to the limit", () => {
    const text =
      "Go to https://a.dev/x, then (https://b.dev/y). https://a.dev/x again; http://c.dev/z!";
    expect(linksIn(text, 10)).toEqual(["https://a.dev/x", "https://b.dev/y", "http://c.dev/z"]);
    expect(linksIn(text, 2)).toEqual(["https://a.dev/x", "https://b.dev/y"]);
    expect(linksIn(text, 0)).toEqual([]);
  });
});

describe("pathsIn", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sypi-paths-"));
  temporaryRoots.push(workspace);
  mkdirSync(join(workspace, "src"));
  writeFileSync(join(workspace, "src", "app.ts"), "x");
  writeFileSync(join(workspace, "package.json"), "{}");

  it("offers only files that exist, with the line when one is written", () => {
    const text =
      "Edit src/app.ts:12 and package.json, not src/gone.ts or version 1.2.3 or example.com.";
    expect(pathsIn(text, workspace, 10)).toEqual([
      { written: "src/app.ts:12", path: "src/app.ts", line: 12 },
      { written: "package.json", path: "package.json", line: undefined },
    ]);
  });

  it("stops at the limit", () => {
    expect(pathsIn("src/app.ts package.json", workspace, 1)).toHaveLength(1);
  });
});

describe("extensionFor", () => {
  it("maps fence languages to file extensions and falls back to txt", () => {
    expect(extensionFor("TypeScript")).toBe("ts");
    expect(extensionFor("py")).toBe("py");
    expect(extensionFor("")).toBe("txt");
    expect(extensionFor("not a language")).toBe("txt");
  });
});

describe("plainText and code without a fence of its own", () => {
  it("copies indented code, quoted code and escapes as written", () => {
    expect(plainText("Run:\n\n    echo **a** __b__\n\ndone")).toBe(
      "Run:\n\necho **a** __b__\n\ndone",
    );
    expect(plainText("> Run **this**:\n> ```sh\n> # keep\n> rm **/a\n> ```")).toBe(
      "Run this:\n# keep\nrm **/a",
    );
    expect(plainText("a \\*star\\* and `\\*b`")).toBe("a *star* and \\*b");
  });
});
