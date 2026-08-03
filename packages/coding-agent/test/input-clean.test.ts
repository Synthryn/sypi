import { describe, expect, it } from "vitest";
import {
  cleanInteractiveInput,
  compressInputFiller,
  INPUT_FILLER_WORDS,
  stripInputAnsi,
} from "../src/core/input-clean.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

describe("core input cleaning", () => {
  it("removes CSI and OSC escape sequences", () => {
    expect(stripInputAnsi(`${ESC}[31mred${ESC}[0m ${ESC}]0;title${BEL}text`)).toBe("red text");
  });

  it("keeps code spans while compressing surrounding prose", () => {
    expect(
      compressInputFiller("just run `npm just test` then\n```\nconst really = 1;\n```\nplease"),
    ).toBe("run `npm just test` then\n```\nconst really = 1;\n```\n");
  });

  it("removes each configured filler word as a whole word", () => {
    for (const word of INPUT_FILLER_WORDS) {
      expect(compressInputFiller(`x ${word} y`)).toBe("x y");
    }
    expect(compressInputFiller("the basic case")).toBe("the basic case");
  });

  it("always removes escapes and honors the filler setting", () => {
    const input = `${ESC}[32mjust${ESC}[0m ship it`;
    expect(cleanInteractiveInput(input, false)).toBe("just ship it");
    expect(cleanInteractiveInput(input, true)).toBe("ship it");
  });

  it("is idempotent", () => {
    const once = cleanInteractiveInput(`${ESC}[31mreally${ESC}[0m fix it`, true);
    expect(cleanInteractiveInput(once, true)).toBe(once);
  });
});
