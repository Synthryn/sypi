import { expect, it } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { prepare, type Preparation } from "../src/text.ts";

const options: Preparation = { ...DEFAULTS, maxChars: 2000 };
const reply = [
  "# Result",
  "",
  "I fixed **three** things in [the parser](https://example.com/p) and `lex.ts`:",
  "",
  "- first the *tokenizer*",
  "- then ![diagram](a.png) the walker",
  "1. numbered item",
  "",
  "| file | change |",
  "| --- | --- |",
  "| a.ts | rename |",
  "",
  "```ts",
  "const a = 1;",
  "",
  "const b = 2;",
  "```",
  "See https://example.com/docs/very/long/path?x=1 for more.",
].join("\n");

it("reads Markdown as speech: no markup, links as their label, tables as rows, bare addresses as a word", () => {
  const { text, truncated } = prepare(reply, options);
  expect(truncated).toBe(false);
  expect(text).toBe(
    "Result. I fixed three things in the parser and lex.ts: first the tokenizer. then diagram the walker. numbered item. file, change. a.ts, rename. Code block, 2 lines of ts. See link for more.",
  );
});

it("a code block is summarized, skipped or read per setting, and the phrase is a setting", () => {
  const block = "Before.\n\n```py\nprint(1)\nprint(2)\n```\n\nAfter.";
  expect(prepare(block, options).text).toBe("Before. Code block, 2 lines of py. After.");
  expect(prepare(block, { ...options, codeBlocks: "skip" }).text).toBe("Before. After.");
  expect(prepare(block, { ...options, codeBlocks: "read" }).text).toBe(
    "Before. print(1). print(2). After.",
  );
  expect(prepare(block, { ...options, codePhrase: "{language} snippet." }).text).toBe(
    "Before. py snippet. After.",
  );
});

it("a block without a language drops the word cleanly, and an unterminated fence still counts", () => {
  expect(prepare("```\nx\n```", options).text).toBe("Code block, 1 lines of.");
  expect(prepare("Text.\n```sh\nls\npwd", options).text).toBe("Text. Code block, 2 lines of sh.");
});

it("keeps snake_case words, drops HTML comments and tags, unescapes punctuation", () => {
  const { text } = prepare(
    "Use my_snake_case_name now.\n<!-- hidden\nstill hidden -->\n<b>bold</b> and 2 \\* 3 \\> 1.",
    options,
  );
  expect(text).toBe("Use my_snake_case_name now. bold and 2 * 3 > 1.");
});

it("cuts at a sentence end when the text is longer than maxChars, and says so", () => {
  const long = "First sentence here. Second sentence here. Third sentence here.";
  const cut = prepare(long, { ...options, maxChars: 45 });
  expect(cut).toEqual({ text: "First sentence here. Second sentence here.", truncated: true });
  expect(prepare(long, { ...options, maxChars: 20 }).text).toBe("First sentence here.");
  expect(prepare("aaaa bbbb cccc dddd", { ...options, maxChars: 12 }).text).toBe("aaaa bbbb");
});

it("a reply that is only markup and nothing sayable comes out empty", () => {
  expect(prepare("---\n\n| --- | --- |\n<!-- note -->", options).text).toBe("");
});
