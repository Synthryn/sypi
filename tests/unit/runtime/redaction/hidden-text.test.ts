import { describe, expect, it } from "vitest";

import {
  showForApproval,
  showHidden,
  showSmuggled,
  smuggledNote,
} from "../../../../packages/runtime/src/redaction/hidden-text.ts";

// A flag, a joined family, a keycap and a Han ideograph with a variant selector.
const SPELLED =
  "\u{1F1EB}\u{1F1F7} \u{1F468}\u200D\u{1F469}\u200D\u{1F467} 1\uFE0F\u20E3 \u845B\u{E0100}";

describe("hidden characters", () => {
  it("leaves flags, emoji sequences and Han variants as they are", () => {
    expect(showHidden(SPELLED)).toBe(SPELLED);
    expect(showSmuggled(SPELLED)).toBe(SPELLED);
    expect(smuggledNote(SPELLED)).toBeUndefined();
  });

  it("marks tag characters and stray selectors in file text and tells the model", () => {
    const text = "a\u{E0068}\u{E0069} \u263A\uFE01\ttab";
    expect(showSmuggled(text)).toContain("\u27E8U+E0068\u27E9\u27E8U+E0069\u27E9");
    expect(showSmuggled(text)).toContain("\u27E8U+FE01\u27E9\ttab");
    expect(smuggledNote(text)).toContain("3 invisible");
  });

  it("takes a Windows line end for a line end, and writes out any other carriage return", () => {
    expect(showForApproval("one\r\n\ttwo\r\n", "\n\t")).toBe("one\n\ttwo\n");
    expect(showForApproval("one\rtwo\r\r\n", "\n\t")).toBe(
      "one\u27E8U+000D\u27E9two\u27E8U+000D\u27E9\n",
    );
    // Where a line end is not expected, both of its characters are written out.
    expect(showForApproval("a\r\nb")).toBe("a\u27E8U+000D\u27E9\u27E8U+000A\u27E9b");
  });
});
