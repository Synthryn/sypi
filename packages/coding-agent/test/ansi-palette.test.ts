import { describe, expect, it } from "vitest";
import { ansiToHtml } from "../src/core/export-html/ansi-to-html.ts";
import {
  ansi256ToHex,
  rgbToCss,
  truecolorBg,
  truecolorFg,
} from "../src/modes/interactive/theme/ansi-palette.ts";

describe("the ANSI palette", () => {
  it("answers the same colour wherever an index is read", () => {
    // HTML export used to carry its own copy of this table. One drifting entry
    // would have made an exported transcript disagree with the terminal it
    // came from, which is why there is now only one.
    expect(ansi256ToHex(1)).toBe("#800000");
    expect(ansi256ToHex(9)).toBe("#ff0000");
    expect(ansiToHtml("\x1b[31mred\x1b[0m")).toContain(`color:${ansi256ToHex(1)}`);
    expect(ansiToHtml("\x1b[91mred\x1b[0m")).toContain(`color:${ansi256ToHex(9)}`);
    expect(ansiToHtml("\x1b[48;5;24m \x1b[0m")).toContain(`background-color:${ansi256ToHex(24)}`);
  });

  it("walks the colour cube and the greyscale ramp by arithmetic", () => {
    expect(ansi256ToHex(16)).toBe("#000000");
    expect(ansi256ToHex(24)).toBe("#005f87");
    expect(ansi256ToHex(231)).toBe("#ffffff");
    expect(ansi256ToHex(232)).toBe("#080808");
    expect(ansi256ToHex(255)).toBe("#eeeeee");
  });

  it("rejects an index no terminal defines", () => {
    expect(() => ansi256ToHex(-1)).toThrow("Invalid ANSI color index");
  });

  it("encodes a 24-bit triple the one way, for a terminal and for CSS", () => {
    expect(truecolorFg(100, 200, 255)).toBe("\x1b[38;2;100;200;255m");
    expect(truecolorBg(100, 200, 255)).toBe("\x1b[48;2;100;200;255m");
    expect(rgbToCss(100, 200, 255)).toBe("rgb(100,200,255)");
    expect(ansiToHtml("\x1b[38;2;100;200;255mx\x1b[0m")).toContain(
      `color:${rgbToCss(100, 200, 255)}`,
    );
  });
});
