import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { blend, palette, THEME_IDS } from "../src/palette.ts";
import { scratch } from "./helpers.ts";

describe("palette", () => {
  it("knows SyPi's built-in themes by id, dark and light", () => {
    expect(THEME_IDS).toEqual(expect.arrayContaining(["synthryn", "paper", "midnight", "slate"]));
    expect(palette(configuration({ theme: "synthryn" }), undefined).scheme).toBe("dark");
    expect(palette(configuration({ theme: "paper" }), undefined).scheme).toBe("light");
    expect(palette(configuration({ theme: "paper" }), undefined).canvas).not.toBe(
      palette(configuration({ theme: "synthryn" }), undefined).canvas,
    );
  });

  it("lets the background and accent settings win over the theme", () => {
    const p = palette(
      configuration({ theme: "paper", background: "#010203", accent: "#0a0b0c" }),
      undefined,
    );
    expect(p.canvas).toBe("#010203");
    expect(p.accent).toBe("#0a0b0c");
    expect(p.ink).toBe(palette(configuration({ theme: "paper" }), undefined).ink);
  });

  it("reads a user theme file, over the theme it extends, flattening translucent borders", () => {
    const directory = scratch("themes");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "dawn.json"),
      JSON.stringify({
        id: "dawn",
        name: "Dawn",
        extends: "paper",
        colors: { canvas: "#ffffff", border: "#00000080", accent: "#336699" },
      }),
    );
    const p = palette(configuration({ theme: "dawn" }), directory);
    expect(p.canvas).toBe("#ffffff");
    expect(p.accent).toBe("#336699");
    expect(p.border).toBe("#7f7f7f");
    expect(p.ink).toBe(palette(configuration({ theme: "paper" }), undefined).ink);
    expect(p.scheme).toBe("light");
  });

  it("names the choices when the theme is unknown", () => {
    expect(() => palette(configuration({ theme: "nope" }), undefined)).toThrow(
      /synthryn.*none is recorded/u,
    );
    expect(() => palette(configuration({ theme: "nope" }), scratch("empty"))).toThrow(
      /Unknown theme "nope"/u,
    );
  });

  it("blends a translucent colour over an opaque one", () => {
    expect(blend("#ffffff80", "#000000")).toBe("#808080");
  });
});
