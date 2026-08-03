import { describe, expect, it } from "vitest";
import { span } from "../src/core/tui/span.ts";
import { wrapStyled } from "../src/core/tui/wrap.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[39m";
const theme = {
  fg: (foreground: string, text: string): string =>
    foreground === "error" ? `${RED}${text}${RESET}` : text,
  bg: (_background: string, text: string): string => text,
};

describe("styled text wrapping", () => {
  it("wraps at word boundaries within the width", () => {
    expect(wrapStyled("alpha beta gamma", 11, theme)).toEqual(["alpha beta", "gamma"]);
  });

  it("hard-splits a word longer than the width", () => {
    expect(wrapStyled("abcdefgh", 3, theme)).toEqual(["abc", "def", "gh"]);
  });

  it("repaints each fragment so colour survives a wrap", () => {
    expect(wrapStyled(span("error", "aa bb"), 3, theme)).toEqual([
      `${RED}aa${RESET}`,
      `${RED}bb${RESET}`,
    ]);
  });

  it("returns one empty line for empty input", () => {
    expect(wrapStyled("", 10, theme)).toEqual([""]);
  });
});
