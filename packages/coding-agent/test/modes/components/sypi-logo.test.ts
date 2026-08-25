import {
  getImageDimensions,
  resetCapabilitiesCache,
  setCapabilities,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { PhotonImage } from "@silvia-odwyer/photon-node";
import { afterEach, describe, expect, it } from "vitest";
import {
  getSyPiLogoPng,
  preloadSyPiLogo,
} from "../../../src/modes/interactive/assets/sypi-logo.ts";
import { SyPiLogoComponent } from "../../../src/modes/interactive/components/sypi-logo.ts";

afterEach(() => {
  resetCapabilitiesCache();
});

function decodedPngHeader(base64: string): Buffer {
  return Buffer.from(base64, "base64");
}

function alphaBounds(base64: string): { left: number; top: number; right: number; bottom: number } {
  const image = PhotonImage.new_from_byteslice(Buffer.from(base64, "base64"));
  try {
    const width = image.get_width();
    const height = image.get_height();
    const pixels = image.get_raw_pixels();
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (pixels[(y * width + x) * 4 + 3] === 0) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    return { left, top, right, bottom };
  } finally {
    image.free();
  }
}

describe("sypi logo asset", () => {
  it("loads the bundled gem mark as base64 png", () => {
    const image = getSyPiLogoPng();

    expect(image).toBeDefined();
    expect(image?.mimeType).toBe("image/png");
    const header = decodedPngHeader(image?.base64 ?? "");
    expect([header[0], header[1], header[2], header[3]]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("reports the mark's raster dimensions", () => {
    const image = getSyPiLogoPng();

    expect(getImageDimensions(image?.base64 ?? "", "image/png")).toEqual({
      widthPx: 448,
      heightPx: 512,
    });
  });

  it("keeps symmetric transparent margins around the official mark", () => {
    const image = getSyPiLogoPng();

    expect(alphaBounds(image?.base64 ?? "")).toEqual({
      left: 10,
      top: 10,
      right: 437,
      bottom: 501,
    });
  });

  it("preloads idempotently and agrees with the sync read", async () => {
    const preloaded = await preloadSyPiLogo();
    await preloadSyPiLogo();

    expect(preloaded?.base64).toBe(getSyPiLogoPng()?.base64);
  });
});

describe("sypi logo component", () => {
  const ANSI_SGR_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
  const TRUECOLOR_BACKGROUND_RE = new RegExp(
    `${String.fromCharCode(27)}\\[48;2;\\d+;\\d+;\\d+m`,
    "gu",
  );
  const BACKGROUND_RESET_RE = new RegExp(`${String.fromCharCode(27)}\\[39;49m`, "gu");

  it("draws the high-resolution terminal gem without image support", () => {
    const previousTerm = process.env.TERM;
    process.env.TERM = "xterm";
    setCapabilities({ images: null, trueColor: false, hyperlinks: false });
    const component = new SyPiLogoComponent();

    try {
      const lines = component.render(80);
      expect(lines.length).toBe(16);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(80);
      const art = lines.map((line) => line.replace(ANSI_SGR_RE, "")).join("\n");
      expect(art).toContain("████"); // the solid gem silhouette
      expect(art).toMatch(/[▀▄]/u); // half blocks preserve two vertical samples per cell
      // oxlint-disable-next-line eslint/no-control-regex -- the assertion confirms no image protocol preamble
      expect(lines[0]).not.toMatch(/^\s*\u001b_G/);
    } finally {
      if (previousTerm === undefined) delete process.env.TERM;
      else process.env.TERM = previousTerm;
    }
  });

  it("keeps the official facet colors without a seam in the terminal raster", () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: false });

    const art = new SyPiLogoComponent().render(80).join("\n");

    expect(art).toContain("\u001b[38;2;74;68;153m");
    expect(art).toContain("\u001b[38;2;232;98;61m");
    expect(art).toContain("\u001b[38;2;27;24;64m");
    expect(art).toContain("\u001b[38;2;135;131;201m");
    expect(art).not.toContain("\u001b[38;2;247;245;240m");
    expect(art).toContain("\u001b[48;2;");
  });

  it("restores split-cell backgrounds without erasing the right edge", () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: false });

    const lines = new SyPiLogoComponent().render(80);
    const art = lines.join("\n");
    const backgrounds = art.match(TRUECOLOR_BACKGROUND_RE) ?? [];
    const backgroundResets = art.match(BACKGROUND_RESET_RE) ?? [];

    expect(backgrounds.length).toBeGreaterThan(0);
    expect(backgroundResets).toHaveLength(backgrounds.length);
    for (const line of lines) expect(line.endsWith(" ")).toBe(false);
  });

  it("keeps the canonical facet assignments on 16-color terminals", () => {
    const previousTerm = process.env.TERM;
    const previousNoColor = process.env.NO_COLOR;
    process.env.TERM = "xterm";
    delete process.env.NO_COLOR;
    setCapabilities({ images: null, trueColor: false, hyperlinks: false });

    try {
      const lines = new SyPiLogoComponent().render(80);
      const art = lines.join("\n");

      expect(art).toContain("\u001b[35m");
      expect(art).toContain("\u001b[91m");
      expect(art).toContain("\u001b[34m");
      expect(art).toContain("\u001b[95m");
      expect(art).not.toContain("\u001b[97m");
    } finally {
      if (previousTerm === undefined) delete process.env.TERM;
      else process.env.TERM = previousTerm;
      if (previousNoColor === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = previousNoColor;
    }
  });

  it("stays absent when the surface is narrower than the mark", () => {
    const component = new SyPiLogoComponent();

    expect(component.render(27)).toEqual([]);
  });

  it("falls back to uncolored density art when color is disabled", () => {
    const previous = process.env.NO_COLOR;
    process.env.NO_COLOR = "1";
    try {
      const component = new SyPiLogoComponent();
      const lines = component.render(28);

      expect(lines).toEqual([
        "             ▄▄",
        "           ▄%%++▄",
        "         ▄%%%%++++▄",
        "      ▄▄%%%%%%++++++▄▄",
        "    ▄%%%%%%%%%+++++++++▄",
        "    ###%%%%%%%+++++++%%%",
        "   ##########%+%%%%%%%%%%",
        "   #########..##%%%%%%%%%",
        "  #######.....#####%%%%%%%",
        "  ####........########%%%%",
        " ##...........###########%%",
        "  ▀...........###########▀",
        "     ▀........########▀",
        "        ▀.....#####▀",
        "          ▀▀..##▀▀",
        "             ▀▀",
      ]);
      expect(lines.every((line) => !line.includes("\u001b["))).toBe(true);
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
    const component = new SyPiLogoComponent();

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

  it("keeps mark canvases fixed-width and uses a restrained center glint", () => {
    const previous = process.env.NO_COLOR;
    process.env.NO_COLOR = "1";
    try {
      const component = new SyPiLogoComponent({ useImage: false, canvas: "mark" });
      const still = component.render(80);
      const glint = component.render(80, 1);
      const settled = component.render(80, 3);

      expect(still.every((line) => visibleWidth(line) === 28)).toBe(true);
      expect(glint.join("\n")).toContain("*");
      expect(settled.join("\n")).not.toContain("*");
    } finally {
      if (previous === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = previous;
    }
  });

  it("draws a centered kitty sequence with reserved rows", () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const component = new SyPiLogoComponent();

    const lines = component.render(80);
    expect(lines.length).toBeGreaterThan(1);
    // oxlint-disable-next-line eslint/no-control-regex -- asserting the kitty ESC preamble requires matching the control byte
    expect(lines[0]).toMatch(/^\s+\u001b_G/);
    expect(lines.slice(1).every((line) => line === "")).toBe(true);
  });

  it("reserves rows before the iterm2 sequence", () => {
    setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: true });
    const component = new SyPiLogoComponent();

    const lines = component.render(80);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.slice(0, -1).every((line) => line === "")).toBe(true);
    // oxlint-disable-next-line eslint/no-control-regex -- asserting the iterm2 ESC preamble requires matching the control byte
    expect(lines[lines.length - 1]).toMatch(/\u001b\]1337;File=/);
  });

  it("keeps its cached output for the same width", () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const component = new SyPiLogoComponent();

    const first = component.render(80);
    expect(component.render(80)).toBe(first);
    expect(component.render(120)).not.toBe(first);
  });
});
