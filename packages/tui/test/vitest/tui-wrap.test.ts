import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { span, wrapStyled } from "../../../../core/tui/index.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[39m";
const plain: Fg = (_color, text) => text;
const color: Fg = (role, text) => (role === "error" ? `${RED}${text}${RESET}` : text);

describe("styled text wrapping", () => {
  it("wraps at word boundaries within the width", () => {
    expect(wrapStyled("alpha beta gamma", 11, plain)).toEqual(["alpha beta", "gamma"]);
  });

  it("hard-splits a word longer than the width", () => {
    expect(wrapStyled("abcdefgh", 3, plain)).toEqual(["abc", "def", "gh"]);
  });

  it("repaints each fragment so colour survives a wrap", () => {
    expect(wrapStyled(span("error", "aa bb"), 3, color)).toEqual([
      `${RED}aa${RESET}`,
      `${RED}bb${RESET}`,
    ]);
  });

  it("returns one empty line for empty input", () => {
    expect(wrapStyled("", 10, plain)).toEqual([""]);
  });
});
