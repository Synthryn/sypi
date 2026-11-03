import { describe, expect, it } from "vitest";
import { codeBlockAt, isUnifiedPatch, splitMarkdownBlocks } from "./markdown-blocks.ts";

describe("splitMarkdownBlocks", () => {
  it("separates closed fences from the prose around them, numbering blocks in order", () => {
    const source = "Intro\n\n```ts\nconst a = 1;\n```\nMiddle\n~~~\nplain\n~~~\nEnd";
    expect(splitMarkdownBlocks(source)).toEqual([
      { kind: "markdown", text: "Intro\n" },
      { kind: "code", language: "ts", code: "const a = 1;", index: 0 },
      { kind: "markdown", text: "Middle" },
      { kind: "code", language: "", code: "plain", index: 1 },
      { kind: "markdown", text: "End" },
    ]);
  });

  it("keeps an unclosed fence as prose so a streaming answer stays whole", () => {
    const source = "Writing:\n```ts\nconst a =";
    expect(splitMarkdownBlocks(source)).toEqual([{ kind: "markdown", text: source }]);
  });

  it("closes a fence only with a marker at least as long, never a shorter one inside it", () => {
    const source = "````md\n```\ninner\n```\n````";
    expect(splitMarkdownBlocks(source)).toEqual([
      { kind: "code", language: "md", code: "```\ninner\n```", index: 0 },
    ]);
  });

  it("reads the language as the info string's first word, lowercased", () => {
    const [block] = splitMarkdownBlocks("```TypeScript title=a.ts\nx\n```");
    expect(block).toMatchObject({ kind: "code", language: "typescript" });
  });
});

describe("codeBlockAt", () => {
  it("returns exactly the fenced text of the indexed block", () => {
    const source = "```a\nfirst\n```\ntext\n```b\nsecond\nline\n```";
    expect(codeBlockAt(source, 1)).toBe("second\nline");
    expect(codeBlockAt(source, 2)).toBeUndefined();
  });
});

describe("isUnifiedPatch", () => {
  it("accepts diff and patch fences only when they carry hunk headers", () => {
    expect(isUnifiedPatch("diff", "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y")).toBe(true);
    expect(isUnifiedPatch("patch", "@@ -1 +1 @@\n-x\n+y")).toBe(true);
    expect(isUnifiedPatch("diff", "-x\n+y")).toBe(false);
    expect(isUnifiedPatch("ts", "@@ -1 +1 @@")).toBe(false);
  });
});
