import { describe, expect, it } from "vitest";
import { chipCommits } from "../../../../../apps/sypi/src/features/transcript/address-links.ts";
import { ansiSpans } from "../../../../../apps/sypi/src/features/tool-cards/ansi-spans.ts";

describe("commit chips", () => {
  it("turns a bare commit id into inline code and leaves code, links, paths and words alone", () => {
    expect(chipCommits("fixed in 1a5be5817 today")).toBe("fixed in `1a5be5817` today");
    expect(chipCommits("see `1a5be5817` and [x](http://a/1a5be5817) and src/1a5be5817")).toBe(
      "see `1a5be5817` and [x](http://a/1a5be5817) and src/1a5be5817",
    );
    expect(chipCommits("number 12345678 and word deadbeef")).toBe(
      "number 12345678 and word deadbeef",
    );
    expect(chipCommits("abc1234")).toBe("`abc1234`");
  });
});

describe("shell colours", () => {
  it("styles coloured runs and drops every other escape", () => {
    const pieces = ansiSpans("a \u001b[31merr\u001b[0m b\u001b[2K\u001b]0;t\u0007", true);
    expect(pieces.map((piece) => piece.text)).toEqual(["a ", "err", " b"]);
    expect(pieces[1]?.className).toBe("text-danger");
    expect(pieces[0]?.className).toBe("");
  });
  it("shows plain text with the codes removed when colours are off", () => {
    expect(ansiSpans("\u001b[1;32mok\u001b[0m", false)).toEqual([{ text: "ok", className: "" }]);
  });
  it("skips the operands of 256-colour and truecolour codes", () => {
    const [piece] = ansiSpans("\u001b[38;2;1;2;3mx", true);
    expect(piece).toEqual({ text: "x", className: "" });
  });
});
