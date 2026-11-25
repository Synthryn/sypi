import { describe, expect, it } from "vitest";
import { graphemes } from "./graphemes.ts";

describe("graphemes", () => {
  it("splits plain text and box drawing one character at a time", () => {
    expect(graphemes("ab ─│")).toEqual(["a", "b", " ", "─", "│"]);
  });

  it("keeps combining marks, emoji sequences and CRLF together", () => {
    expect(graphemes("e\u0301x")).toEqual(["e\u0301", "x"]);
    expect(graphemes("\u{1F468}\u200D\u{1F469}!")).toEqual(["\u{1F468}\u200D\u{1F469}", "!"]);
    expect(graphemes("\u2764\uFE0F")).toEqual(["\u2764\uFE0F"]);
    expect(graphemes("a\r\nb")).toEqual(["a", "\r\n", "b"]);
  });
});
