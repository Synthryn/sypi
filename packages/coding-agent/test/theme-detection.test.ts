import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type RgbColor, resetCapabilitiesCache, setCapabilities } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectTerminalBackgroundFromEnv,
  darkCanvas,
  selectBuiltinTheme,
  detectTerminalBackgroundTheme,
  getThemeByName,
  getAvailableThemesWithPaths,
  getThemeForRgbColor,
  loadThemeFromPath,
  lightCanvas,
  parseAutoThemeSetting,
  resolveThemeAppearance,
  resolveThemeSetting,
  themeIdentityName,
  THEME_SURFACE_ROLES,
  visibleThemeIdentities,
} from "../src/modes/interactive/theme/theme.ts";

afterEach(() => {
  resetCapabilitiesCache();
});

describe("detectTerminalBackgroundFromEnv", () => {
  it("uses the COLORFGBG background color index", () => {
    expect(detectTerminalBackgroundFromEnv({ env: { COLORFGBG: "0;15" } })).toMatchObject({
      theme: "light",
      source: "COLORFGBG",
      confidence: "high",
    });
    expect(detectTerminalBackgroundFromEnv({ env: { COLORFGBG: "15;0" } })).toMatchObject({
      theme: "dark",
      source: "COLORFGBG",
      confidence: "high",
    });
  });

  it("uses the last COLORFGBG field as the background", () => {
    expect(detectTerminalBackgroundFromEnv({ env: { COLORFGBG: "0;7;15" } }).theme).toBe("light");
  });

  it("defaults to dark without terminal background hints", () => {
    expect(detectTerminalBackgroundFromEnv({ env: {} })).toMatchObject({
      theme: "dark",
      source: "fallback",
      confidence: "low",
    });
  });
});

describe("detectTerminalBackgroundTheme", () => {
  it("uses the queried terminal background before environment hints", async () => {
    let queriedTimeoutMs: number | undefined;
    const detection = await detectTerminalBackgroundTheme({
      env: { COLORFGBG: "15;0" },
      timeoutMs: 250,
      ui: {
        async queryTerminalBackgroundColor({
          timeoutMs,
        }: {
          timeoutMs: number;
        }): Promise<RgbColor | undefined> {
          queriedTimeoutMs = timeoutMs;
          return { r: 250, g: 250, b: 250 };
        },
      },
    });

    expect(queriedTimeoutMs).toBe(250);
    expect(detection).toMatchObject({
      theme: "light",
      source: "terminal background",
      confidence: "high",
    });
  });

  it("falls back to environment hints when the terminal query returns no color", async () => {
    const detection = await detectTerminalBackgroundTheme({
      env: { COLORFGBG: "15;0" },
      timeoutMs: 250,
      ui: {
        async queryTerminalBackgroundColor(): Promise<RgbColor | undefined> {
          return undefined;
        },
      },
    });

    expect(detection).toMatchObject({
      theme: "dark",
      source: "COLORFGBG",
      confidence: "high",
    });
  });

  it("falls back to environment hints when the terminal query fails", async () => {
    const detection = await detectTerminalBackgroundTheme({
      env: { COLORFGBG: "0;15" },
      timeoutMs: 250,
      ui: {
        async queryTerminalBackgroundColor(): Promise<RgbColor | undefined> {
          throw new Error("terminal write failed");
        },
      },
    });

    expect(detection).toMatchObject({
      theme: "light",
      source: "COLORFGBG",
      confidence: "high",
    });
  });
});

describe("theme color mode", () => {
  it("rejects malformed names and unresolved semantic references before rendering", () => {
    const source = fileURLToPath(
      new URL("../src/modes/interactive/theme/dark.json", import.meta.url),
    );
    const root = mkdtempSync(join(tmpdir(), "sypi-theme-schema-"));
    try {
      const document = JSON.parse(readFileSync(source, "utf8")) as {
        name: string;
        canvas?: "dark" | "light";
        colors: Record<string, string>;
        export: Record<string, string>;
      };
      document.name = "";
      const blankName = join(root, "blank.json");
      writeFileSync(blankName, JSON.stringify(document));
      expect(() => loadThemeFromPath(blankName)).toThrow('Invalid theme "' + blankName + '"');

      document.name = "missing-canvas";
      delete (document as { canvas?: unknown }).canvas;
      const missingCanvas = join(root, "missing-canvas.json");
      writeFileSync(missingCanvas, JSON.stringify(document));
      expect(() => loadThemeFromPath(missingCanvas)).toThrow(
        'add "canvas": "dark" or "light" to normalize every surface to its family canvas',
      );
      document.canvas = "dark";

      document.name = "semantic-check";
      document.export.pageBg = "missingPaletteToken";
      const unresolved = join(root, "unresolved.json");
      writeFileSync(unresolved, JSON.stringify(document));
      expect(() => loadThemeFromPath(unresolved)).toThrow(
        "Variable reference not found: missingPaletteToken",
      );

      document.export.pageBg = "text";
      document.colors["inventedSurface"] = "text";
      const inventedRole = join(root, "invented-role.json");
      writeFileSync(inventedRole, JSON.stringify(document));
      expect(() => loadThemeFromPath(inventedRole)).toThrow("must not have additional properties");

      delete document.colors["inventedSurface"];
      (document as Record<string, unknown>)["inventedRootField"] = true;
      const inventedRoot = join(root, "invented-root.json");
      writeFileSync(inventedRoot, JSON.stringify(document));
      expect(() => loadThemeFromPath(inventedRoot)).toThrow("must not have additional properties");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses terminal capabilities", () => {
    setCapabilities({ images: null, trueColor: false, hyperlinks: false });
    const ansi256Theme = getThemeByName("dark");
    if (!ansi256Theme) throw new Error("dark theme not found");
    expect(ansi256Theme.getColorMode()).toBe("256color");
    // oxlint-disable-next-line eslint/no-control-regex -- asserting an ANSI 256-color code requires matching the ESC control byte
    expect(ansi256Theme.getFgAnsi("accent")).toMatch(/^\u001b\[38;5;\d+m$/);

    setCapabilities({ images: null, trueColor: true, hyperlinks: false });
    const truecolorTheme = getThemeByName("dark");
    if (!truecolorTheme) throw new Error("dark theme not found");
    expect(truecolorTheme.getColorMode()).toBe("truecolor");
    // oxlint-disable-next-line eslint/no-control-regex -- asserting a truecolor code requires matching the ESC control byte
    expect(truecolorTheme.getFgAnsi("accent")).toMatch(/^\u001b\[38;2;\d+;\d+;\d+m$/);
  });

  it("paints semantic surfaces across nested resets", () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: false });
    const loaded = getThemeByName("dark");
    if (!loaded) throw new Error("dark theme not found");
    const open = loaded.getBgAnsi("panelBg");
    const painted = loaded.surface("panelBg", `left\x1b[49mright\x1b[0mend`, 16);

    expect(painted.startsWith(open)).toBe(true);
    expect(painted).toContain(`\x1b[49m${open}right`);
    expect(painted).toContain(`\x1b[0m${open}end`);
    expect(painted.endsWith("\x1b[49m")).toBe(true);
  });

  it("quantizes one palette deterministically for 16, 256, and truecolor terminals", () => {
    const path = fileURLToPath(
      new URL("../src/modes/interactive/theme/dark.json", import.meta.url),
    );
    const ansi16 = loadThemeFromPath(path, "16color");
    const ansi256 = loadThemeFromPath(path, "256color");
    const truecolor = loadThemeFromPath(path, "truecolor");

    // oxlint-disable-next-line eslint/no-control-regex -- asserting ANSI 16/256/truecolor codes requires matching the ESC control byte
    expect(ansi16.getFgAnsi("accent")).toMatch(/^\u001b\[(?:3\d|9\d)m$/u);
    // oxlint-disable-next-line eslint/no-control-regex -- asserting ANSI 16/256/truecolor codes requires matching the ESC control byte
    expect(ansi16.getBgAnsi("canvasBg")).toMatch(/^\u001b\[(?:4\d|10\d)m$/u);
    // oxlint-disable-next-line eslint/no-control-regex -- asserting ANSI 16/256/truecolor codes requires matching the ESC control byte
    expect(ansi256.getFgAnsi("accent")).toMatch(/^\u001b\[38;5;\d+m$/u);
    // oxlint-disable-next-line eslint/no-control-regex -- asserting ANSI 16/256/truecolor codes requires matching the ESC control byte
    expect(truecolor.getFgAnsi("accent")).toMatch(/^\u001b\[38;2;\d+;\d+;\d+m$/u);
  });

  it("keeps a neutral 16-color conversion in the bright-black slot", () => {
    const path = fileURLToPath(
      new URL("../src/modes/interactive/theme/dark.json", import.meta.url),
    );
    const ansi16 = loadThemeFromPath(path, "16color");

    expect(ansi16.getFgAnsi("muted")).toBe("\x1b[90m");
  });

  it("uses one background for every terminal surface at its authored depth", () => {
    for (const { name, path } of getAvailableThemesWithPaths()) {
      if (path === undefined) throw new Error(`source theme ${name} has no path`);
      const mode = name.endsWith("-16")
        ? "16color"
        : name.endsWith("-256")
          ? "256color"
          : "truecolor";
      const loaded = loadThemeFromPath(path, mode);
      const backgrounds = new Set(
        Object.values(THEME_SURFACE_ROLES).map((role) => loaded.getBgAnsi(role)),
      );
      expect(backgrounds, `${name}/${mode}`).toHaveLength(1);
    }
  });

  it("uses one package-owned canvas for every family at every terminal depth", () => {
    const expectedByFamilyAndMode = new Map<string, string>();
    for (const { name, path } of getAvailableThemesWithPaths()) {
      if (path === undefined) throw new Error(`source theme ${name} has no path`);
      const source = JSON.parse(readFileSync(path, "utf8")) as { canvas: "dark" | "light" };
      const canvasHex = source.canvas === "dark" ? darkCanvas : lightCanvas;
      for (const mode of ["truecolor", "256color", "16color", "none"] as const) {
        const loaded = loadThemeFromPath(path, mode);
        const canvas = loaded.getBgAnsi("canvasBg");
        const familyKey = `${source.canvas}/${mode}`;
        expect(Object.values(THEME_SURFACE_ROLES).map((role) => loaded.getBgAnsi(role))).toEqual(
          Array(Object.keys(THEME_SURFACE_ROLES).length).fill(canvas),
        );
        const first = expectedByFamilyAndMode.get(familyKey);
        expectedByFamilyAndMode.set(familyKey, first ?? canvas);
        expect(canvas, `${name}/${mode}`).toBe(expectedByFamilyAndMode.get(familyKey));
      }
      const rgb = [1, 3, 5]
        .map((offset) => Number.parseInt(canvasHex.slice(offset, offset + 2), 16))
        .join(";");
      expect(loadThemeFromPath(path, "truecolor").getBgAnsi("canvasBg")).toContain(rgb);
    }
  });

  it("degrades every shipped theme through all terminal depths", () => {
    for (const { name, path } of getAvailableThemesWithPaths()) {
      if (path === undefined) throw new Error(`source theme ${name} has no path`);
      for (const mode of ["truecolor", "256color", "16color"] as const) {
        const loaded = loadThemeFromPath(path, mode);
        expect(loaded.getFgAnsi("accent"), `${name}/${mode}/accent`).not.toBe("");
        expect(loaded.getBgAnsi("canvasBg"), `${name}/${mode}/canvas`).not.toBe("");
      }
    }
  });
});

describe("theme detection from RGB", () => {
  it("classifies RGB colors by luminance", () => {
    expect(getThemeForRgbColor({ r: 8, g: 8, b: 8 })).toBe("dark");
    expect(getThemeForRgbColor({ r: 250, g: 250, b: 250 })).toBe("light");
  });
});

describe("shipped theme selection", () => {
  it("selects authored depth and background variants", () => {
    const available = [
      "synthryn",
      "synthryn-light",
      "synthryn-256",
      "synthryn-light-256",
      "synthryn-16",
      "synthryn-light-16",
    ];
    expect(selectBuiltinTheme({ COLORFGBG: "15;0" }, true, available)).toBe("synthryn");
    expect(selectBuiltinTheme({ COLORFGBG: "0;15" }, true, available)).toBe("synthryn-light");
    expect(selectBuiltinTheme({ TERM: "xterm-256color" }, false, available)).toBe("synthryn-256");
    expect(selectBuiltinTheme({ COLORFGBG: "0;15" }, false, available)).toBe("synthryn-light-16");
  });
});

describe("theme setting helpers", () => {
  it("parses and resolves automatic theme settings", () => {
    expect(parseAutoThemeSetting("light/dark")).toEqual({ lightTheme: "light", darkTheme: "dark" });
    expect(resolveThemeSetting("dark", "light")).toBe("dark");
    expect(resolveThemeSetting("light/dark", "light")).toBe("light");
    expect(resolveThemeSetting("light/dark", "dark")).toBe("dark");
    expect(resolveThemeSetting("light/dark/extra", "dark")).toBeUndefined();
  });

  it("separates appearance from identity and hides capability variants", () => {
    const available = [
      "synthryn",
      "synthryn-light",
      "synthryn-256",
      "synthryn-light-16",
      "synthryn-contrast",
      "synthryn-light-contrast",
    ];
    expect(visibleThemeIdentities(available)).toEqual(["synthryn", "synthryn-contrast"]);
    expect(themeIdentityName("synthryn-light-256")).toBe("synthryn");
    expect(resolveThemeAppearance("synthryn", "system", "light", available)).toBe("synthryn-light");
    expect(resolveThemeAppearance("synthryn", "dark", "light", available)).toBe("synthryn");
    expect(resolveThemeAppearance("synthryn-contrast", "light", "dark", available)).toBe(
      "synthryn-light-contrast",
    );
  });
});

describe("culled theme aliases", () => {
  it("maps culled identities to their kept twins", () => {
    expect(themeIdentityName("sypi-aerolith")).toBe("sypi-axis");
    expect(themeIdentityName("sypi-aerolith-light")).toBe("sypi-axis");
    expect(themeIdentityName("sypi-tide")).toBe("slate");
    expect(themeIdentityName("sypi-tide-light")).toBe("slate");
  });

  it("keeps live identities unchanged", () => {
    expect(themeIdentityName("sypi-axis")).toBe("sypi-axis");
    expect(themeIdentityName("sypi-axis-light")).toBe("sypi-axis");
    expect(themeIdentityName("synthryn")).toBe("synthryn");
    expect(themeIdentityName("parchment")).toBe("parchment");
  });

  it("resolves culled slugs to loadable themes", () => {
    expect(getThemeByName("sypi-aerolith")).toBeDefined();
    expect(getThemeByName("sypi-aerolith-light")).toBeDefined();
    expect(getThemeByName("sypi-tide")).toBeDefined();
    expect(getThemeByName("sypi-morrow")).toBeDefined();
  });
});
