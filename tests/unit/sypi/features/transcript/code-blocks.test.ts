import { describe, expect, it } from "vitest";
import {
  codeBlocks,
  commandOf,
  keepSegments,
  segments,
} from "../../../../../apps/sypi/src/features/transcript/code-blocks.ts";

const paths = (source: string) => codeBlocks(source).map((block) => block.path);

describe("codeBlocks", () => {
  it("returns exactly the fenced text of each closed block, in order", () => {
    const source = "```a\nfirst\n```\ntext\n~~~Ts\nsecond\n  line\n~~~";
    expect(codeBlocks(source)).toEqual([
      { language: "a", code: "first" },
      { language: "ts", code: "second\n  line" },
    ]);
  });

  it("leaves a fence still streaming alone, and a longer fence holds a shorter one", () => {
    expect(codeBlocks("```js\nopen")).toEqual([]);
    expect(codeBlocks("````md\n```\ninner\n```\n````")).toEqual([
      { language: "md", code: "```\ninner\n```" },
    ]);
  });

  it("takes the file a block names from its fence info, a lang:path word or the line above", () => {
    expect(paths("```ts path=src/a.ts\nx\n```")).toEqual(["src/a.ts"]);
    expect(paths('```ts title="src/my file.ts"\nx\n```')).toEqual(["src/my file.ts"]);
    expect(paths("```ts:./src/c.ts\nx\n```")).toEqual(["src/c.ts"]);
    expect(codeBlocks("```ts:src/c.ts\nx\n```")[0]?.language).toBe("ts");
    expect(paths("Update `src/d.ts`:\n```ts\nx\n```")).toEqual(["src/d.ts"]);
    expect(paths("**src/e.ts**\n\n```ts\nx\n```")).toEqual(["src/e.ts"]);
    expect(paths("File: src/f.ts\n```ts\nx\n```")).toEqual(["src/f.ts"]);
  });

  it("ignores names that are not files of the workspace", () => {
    expect(paths("```ts path=/etc/passwd\nx\n```")).toEqual([undefined]);
    expect(paths("```ts path=../up.ts\nx\n```")).toEqual([undefined]);
    expect(paths("Run it for the best result.\n```ts\nx\n```")).toEqual([undefined]);
    expect(paths("See `https://x.dev/a.html`:\n```ts\nx\n```")).toEqual([undefined]);
  });
});

describe("fences in lists", () => {
  it("finds a fence in a nested item and drops the fence's own indentation", () => {
    expect(codeBlocks("1. step\n\n   ```py\n   def a():\n       pass\n   ```")).toEqual([
      { language: "py", code: "def a():\n    pass" },
    ]);
    expect(codeBlocks("- a\n  - b\n\n    ```py\n    x = 1\n    ```")).toEqual([
      { language: "py", code: "x = 1" },
    ]);
  });

  it("leaves indented code alone, and does not end a block at an indented fence", () => {
    expect(codeBlocks("text\n\n    ```py\n    x\n    ```")).toEqual([]);
    expect(codeBlocks("- a\n\nafter\n\n    ```py\n    x\n    ```")).toEqual([]);
    expect(codeBlocks("```md\n    ```\nx\n```")).toEqual([{ language: "md", code: "    ```\nx" }]);
  });

  it("keeps the rest of the item as prose, not as indented code", () => {
    const parts = segments("- a\n  - b\n\n    ```py\n    x\n    ```\n    more\n  - c\n    d");
    expect(parts.map((part) => (part.kind === "prose" ? part.text : part.block.code))).toEqual([
      "- a\n  - b",
      "x",
      "more\n  - c\n    d",
    ]);
  });
});

describe("segments", () => {
  it("cuts a text into prose and closed blocks, leaving a streaming fence in the prose", () => {
    const parts = segments("intro\n```a\none\n```\nmid\n```b\ntwo\n```\n\n```c\nstill open");
    expect(parts.map((part) => (part.kind === "code" ? part.block.code : part.text))).toEqual([
      "intro",
      "one",
      "mid",
      "two",
      "```c\nstill open",
    ]);
    expect(parts.flatMap((part) => (part.kind === "code" ? [part.index] : []))).toEqual([1, 2]);
  });
});

describe("commandOf", () => {
  it("drops a leading prompt only when every line has one", () => {
    expect(commandOf("$ a\n$ b")).toBe("a\nb");
    expect(commandOf("$ a\nb")).toBe("$ a\nb");
    expect(commandOf("\n  ls -la\n")).toBe("ls -la");
  });
});

describe("lines that look like a link definition", () => {
  const code = "```sh\nls\n```";
  it.each([
    "[WARN]: disk nearly full",
    "[^1]: a footnote",
    "[^1]: https://a.dev/x",
    '[note]: "quoted" words',
  ])("stay where they were written: %s", (line) => {
    expect(segments(`- [ ] one\n\n${code}\n\n${line}`)[0]).toHaveProperty("text", "- [ ] one");
  });

  it.each([
    "[d]: https://a.dev/x",
    "[d]: <https://a.dev/x y>",
    '[d]: /docs "The docs"',
    "[d]: /docs 'The docs'  ",
    "[d]:/docs (The docs)",
  ])("reach every part when they define an address: %s", (line) => {
    const [first] = segments(`See [d].\n\n${code}\n\n${line}`);
    expect(first).toHaveProperty("text", `See [d].\n\n${line}`);
  });
});

describe("segments while streaming", () => {
  const open = "intro\n```ts\nconst a = 1;\nconst b";
  it("keeps an unclosed fence as prose when not streaming", () => {
    expect(segments(open).map((s) => s.kind)).toEqual(["prose"]);
  });

  it("draws an unclosed fence as a trailing code segment, so code reads as code as it arrives", () => {
    const parts = segments(open, true);
    expect(parts.map((s) => s.kind)).toEqual(["prose", "code"]);
    const code = parts[1];
    expect(code?.kind === "code" && code.unclosed).toBe(true);
    expect(code?.kind === "code" && code.block).toMatchObject({
      language: "ts",
      code: "const a = 1;\nconst b",
    });
  });

  it("marks closed fences as finished even while streaming", () => {
    const parts = segments("```a\nx\n```\n```b\ny", true);
    expect(parts.map((p) => p.kind === "code" && p.unclosed)).toEqual([false, true]);
    expect(codeBlocks("```a\nx\n```\n```b\ny")).toHaveLength(1);
  });
});

describe("keepSegments", () => {
  it("hands back the finished parts of a reply that grew, and new ones for what changed", () => {
    const start = "intro\n\n```ts\nconst a = 1;\n```\nafter";
    const before = segments(start, true);
    const kept = keepSegments(before, segments(`${start} and more`, true));
    expect(kept[0]).toBe(before[0]);
    expect(kept[1]).toBe(before[1]);
    expect(kept.at(-1)).toMatchObject({ kind: "prose", text: expect.stringContaining("and more") });
  });

  it("never keeps an open block once it grew or closed", () => {
    const open = segments("```ts\none", true);
    const grown = keepSegments(open, segments("```ts\none\ntwo", true));
    expect(grown[0]).toMatchObject({ block: { code: "one\ntwo" }, unclosed: true });
    const closed = keepSegments(grown, segments("```ts\none\ntwo\n```", true));
    expect(closed[0]).toMatchObject({ block: { code: "one\ntwo" }, unclosed: false });
  });
});

describe("a reply cut around its code", () => {
  it("counts a block inside a quote, in reading order", () => {
    const source = "```sh\none\n```\n> ```sh\n> two\n> ```\n```sh\nthree\n```";
    expect(codeBlocks(source).map((block) => block.code)).toEqual(["one", "two", "three"]);
  });

  it("keeps a reference link working when its address comes after a code block", () => {
    const [first] = segments("See [the docs][d].\n\n```sh\nls\n```\n\n[d]: https://a.dev/x");
    expect(first).toMatchObject({ kind: "prose" });
    expect(first).toHaveProperty("text", "See [the docs][d].\n\n[d]: https://a.dev/x");
  });
});
