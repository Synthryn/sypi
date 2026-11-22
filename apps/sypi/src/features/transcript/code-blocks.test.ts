import { describe, expect, it } from "vitest";
import { codeBlocks } from "./code-blocks.ts";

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
});
