import { describe, expect, it } from "vitest";
import {
  vimStep,
  type VimRegister,
} from "../../../../../apps/sypi/src/features/composer/vim-edit.ts";

const none: VimRegister = { text: "", linewise: false };

/** Types `keys` over `draft` with the caret at `at`; returns the draft and register. */
function run(draft: string, at: number, keys: string, start: VimRegister = none) {
  let text = draft;
  let pending = "";
  let register = start;
  let insert = false;
  for (const key of keys) {
    const step = vimStep(text, at, key, pending, register);
    pending = step.pending;
    if (step.edit !== undefined) {
      text = step.edit.draft;
      register = step.edit.register ?? register;
      insert = step.edit.insert === true;
    }
  }
  return { text, register, pending, insert };
}

describe("vimStep", () => {
  it("x deletes the character under the caret, standing on the last one at the end", () => {
    expect(run("hello", 1, "x").text).toBe("hllo");
    expect(run("hello", 5, "x").text).toBe("hell");
    expect(run("hello", 1, "3x").text).toBe("ho");
  });

  it("dw, de, db and d$ take their motion; cw keeps the space and starts typing", () => {
    expect(run("one two three", 4, "dw").text).toBe("one three");
    expect(run("one two three", 4, "de").text).toBe("one  three");
    expect(run("one two three", 8, "db").text).toBe("one three");
    expect(run("one two three", 4, "d$").text).toBe("one ");
    const change = run("one two three", 4, "cw");
    expect(change.text).toBe("one  three");
    expect(change.insert).toBe(true);
    expect(run("one two three", 0, "2dw").text).toBe("three");
  });

  it("dd removes a line, the last one without leaving a blank, and D the rest of the line", () => {
    expect(run("a\nb\nc", 2, "dd").text).toBe("a\nc");
    expect(run("a\nb\nc", 4, "dd").text).toBe("a\nb");
    expect(run("a\nb\nc", 0, "2dd").text).toBe("c");
    expect(run("hello world", 5, "D").text).toBe("hello");
    expect(run("a\nb", 0, "cc").text).toBe("\nb");
  });

  it("p and P put the register back: after or before for text, below or above for lines", () => {
    const yanked = run("one two", 0, "yw");
    expect(yanked.text).toBe("one two");
    expect(yanked.register.text).toBe("one ");
    expect(run("ab", 0, "p", { text: "X", linewise: false }).text).toBe("aXb");
    expect(run("ab", 0, "P", { text: "X", linewise: false }).text).toBe("Xab");
    const line = run("a\nb", 0, "yyp");
    expect(line.text).toBe("a\na\nb");
    expect(run("a\nb", 2, "yyP").text).toBe("a\nb\nb");
  });

  it("o and O open a line and start typing; J joins; r replaces", () => {
    expect(run("a\nb", 0, "o")).toMatchObject({ text: "a\n\nb", insert: true });
    expect(run("a\nb", 2, "O")).toMatchObject({ text: "a\n\nb", insert: true });
    expect(run("a\n  b", 0, "J").text).toBe("a b");
    expect(run("cat", 0, "rb").text).toBe("bat");
  });

  it("keeps the typed prefix pending until the command is complete, and drops an unknown target", () => {
    expect(run("a b", 0, "d").pending).toBe("d");
    expect(run("a b", 0, "2d").pending).toBe("2d");
    expect(run("a b", 0, "d2").pending).toBe("d2");
    expect(run("a b", 0, "dz")).toMatchObject({ pending: "", text: "a b" });
    expect(run("a b", 0, "dw").pending).toBe("");
  });

  it("wide characters count as one character", () => {
    expect(run("日本語", 0, "x").text).toBe("本語");
    expect(run("a👨‍👩‍👧b", 1, "x").text).toBe("ab");
  });
});
