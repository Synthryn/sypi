import {
  getImageDimensions,
  resetCapabilitiesCache,
  setCapabilities,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import {
  getSynthrynLogoPng,
  preloadSynthrynLogo,
} from "../../../src/modes/interactive/assets/synthryn-logo.ts";
import { SynthrynLogoComponent } from "../../../src/modes/interactive/components/synthryn-logo.ts";

afterEach(() => {
  resetCapabilitiesCache();
});

function decodedPngHeader(base64: string): Buffer {
  return Buffer.from(base64, "base64");
}

describe("synthryn logo asset", () => {
  it("loads the bundled gem mark as base64 png", () => {
    const image = getSynthrynLogoPng();

    expect(image).toBeDefined();
    expect(image?.mimeType).toBe("image/png");
    const header = decodedPngHeader(image?.base64 ?? "");
    expect([header[0], header[1], header[2], header[3]]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("reports the mark's raster dimensions", () => {
    const image = getSynthrynLogoPng();

    expect(getImageDimensions(image?.base64 ?? "", "image/png")).toEqual({
      widthPx: 448,
      heightPx: 512,
    });
  });

  it("preloads idempotently and agrees with the sync read", async () => {
    const preloaded = await preloadSynthrynLogo();
    await preloadSynthrynLogo();

    expect(preloaded?.base64).toBe(getSynthrynLogoPng()?.base64);
  });
});

describe("synthryn logo component", () => {
  const ANSI_SGR_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");

  it("draws the ASCII gem without terminal image support", () => {
    const component = new SynthrynLogoComponent();

    const lines = component.render(80);
    expect(lines.length).toBe(12);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(80);
    const art = lines.map((line) => line.replace(ANSI_SGR_RE, "")).join("\n");
    expect(art).toContain("████"); // the solid gem silhouette
    // oxlint-disable-next-line eslint/no-control-regex -- the assertion confirms no image protocol preamble
    expect(lines[0]).not.toMatch(/^\s*\u001b_G/);
  });

  it("stays absent when the surface is narrower than the mark", () => {
    const component = new SynthrynLogoComponent();

    expect(component.render(20)).toEqual([]);
  });

  it("falls back to uncolored density art when color is disabled", () => {
    const previous = process.env.NO_COLOR;
    process.env.NO_COLOR = "1";
    try {
      const component = new SynthrynLogoComponent();
      const lines = component.render(80);
      const art = lines.join("\n");

      expect(lines.length).toBe(12);
      expect(art).not.toContain("\u001b[");
      expect(art).toContain("%+"); // the two top facets share the tip
      expect(art).toContain("####"); // deep indigo mid facets
    } finally {
      if (previous === undefined) {
        delete process.env.NO_COLOR;
      } else {
        process.env.NO_COLOR = previous;
      }
    }
  });

  it("animates the logo during live frames before settling to the image", () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const component = new SynthrynLogoComponent();

    const first = component.render(80, 0);
    const next = component.render(80, 1);
    const kittyPrefix = `${String.fromCharCode(27)}_G`;
    expect(first).not.toEqual(next);
    expect(first.join("\n").replace(ANSI_SGR_RE, "")).not.toBe(
      next.join("\n").replace(ANSI_SGR_RE, ""),
    );
    expect(first.join("\n")).not.toContain(kittyPrefix);
    expect(component.render(80)[0]).toContain(kittyPrefix);
  });

  it("draws a centered kitty sequence with reserved rows", () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const component = new SynthrynLogoComponent();

    const lines = component.render(80);
    expect(lines.length).toBeGreaterThan(1);
    // oxlint-disable-next-line eslint/no-control-regex -- asserting the kitty ESC preamble requires matching the control byte
    expect(lines[0]).toMatch(/^\s+\u001b_G/);
    expect(lines.slice(1).every((line) => line === "")).toBe(true);
  });

  it("reserves rows before the iterm2 sequence", () => {
    setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: true });
    const component = new SynthrynLogoComponent();

    const lines = component.render(80);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.slice(0, -1).every((line) => line === "")).toBe(true);
    // oxlint-disable-next-line eslint/no-control-regex -- asserting the iterm2 ESC preamble requires matching the control byte
    expect(lines[lines.length - 1]).toMatch(/\u001b\]1337;File=/);
  });

  it("keeps its cached output for the same width", () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const component = new SynthrynLogoComponent();

    const first = component.render(80);
    expect(component.render(80)).toBe(first);
    expect(component.render(120)).not.toBe(first);
  });
});
