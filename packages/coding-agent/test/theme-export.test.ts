import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveExportSurfaceColors } from "../src/modes/interactive/theme/export-colors.ts";
import {
  getResolvedThemeColors,
  getThemeExportColors,
  isLightTheme,
} from "../src/modes/interactive/theme/theme.ts";

type ThemeFile = {
  name: string;
  canvas?: "dark" | "light";
  vars?: Record<string, string | number>;
  colors: Record<string, string | number>;
  export?: {
    pageBg?: string | number;
    cardBg?: string | number;
    infoBg?: string | number;
  };
};

describe("getThemeExportColors", () => {
  let tempRoot: string;
  let previousAgentDir: string | undefined;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "sypi-theme-export-"));
    previousAgentDir = process.env.SYPI_CODING_AGENT_DIR;
    process.env.SYPI_CODING_AGENT_DIR = join(tempRoot, "agent");
    mkdirSync(join(process.env.SYPI_CODING_AGENT_DIR, "themes"), { recursive: true });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
    if (previousAgentDir === undefined) {
      delete process.env.SYPI_CODING_AGENT_DIR;
    } else {
      process.env.SYPI_CODING_AGENT_DIR = previousAgentDir;
    }
  });

  it("resolves export variable references using the same syntax as colors", () => {
    const darkTheme = JSON.parse(
      readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
    ) as ThemeFile;

    const customTheme: ThemeFile = {
      ...darkTheme,
      name: "custom-export-vars",
      vars: {
        ...darkTheme.vars,
        pageBgVar: "#112233",
        pageBgAlias: "pageBgVar",
        infoBgVar: "#445566",
        cardBgVar: "#223344",
      },
      export: {
        pageBg: "pageBgAlias",
        cardBg: "cardBgVar",
        infoBg: "infoBgVar",
      },
    };

    const agentDir = process.env.SYPI_CODING_AGENT_DIR;
    if (agentDir === undefined) throw new Error("SYPI_CODING_AGENT_DIR not set");
    writeFileSync(
      join(agentDir, "themes", "custom-export-vars.json"),
      JSON.stringify(customTheme, null, 2),
    );

    expect(getThemeExportColors("custom-export-vars")).toEqual({
      pageBg: "#112233",
      cardBg: "#223344",
      infoBg: "#445566",
    });
  });

  it("resolves recursive vars and converts 256-color export values to hex", () => {
    const darkTheme = JSON.parse(
      readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
    ) as ThemeFile;

    const customTheme: ThemeFile = {
      ...darkTheme,
      name: "custom-export-recursive",
      vars: {
        ...darkTheme.vars,
        deepPageBg: "#abcdef",
        pageBgAlias: "deepPageBg",
        cardBgAnsi: 24,
      },
      export: {
        pageBg: "pageBgAlias",
        cardBg: "cardBgAnsi",
        infoBg: "",
      },
    };

    const agentDir = process.env.SYPI_CODING_AGENT_DIR;
    if (agentDir === undefined) throw new Error("SYPI_CODING_AGENT_DIR not set");
    writeFileSync(
      join(agentDir, "themes", "custom-export-recursive.json"),
      JSON.stringify(customTheme, null, 2),
    );

    expect(getThemeExportColors("custom-export-recursive")).toEqual({
      pageBg: "#abcdef",
      cardBg: "#005f87",
      infoBg: undefined,
    });
  });

  it("refuses a theme name that escapes the custom themes directory", () => {
    const darkTheme = JSON.parse(
      readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
    ) as ThemeFile;

    // A perfectly loadable theme file placed one level above the themes
    // directory: only the name check keeps it out of reach.
    writeFileSync(
      join(tempRoot, "outside.json"),
      JSON.stringify({ ...darkTheme, name: "outside" }, null, 2),
    );

    for (const name of ["../../outside", join("..", "..", "outside")]) {
      expect(() => getResolvedThemeColors(name)).toThrow("cannot address a path");
    }
  });

  it("resolves a light theme's default text color from its declared canvas, not its name", () => {
    const darkTheme = JSON.parse(
      readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
    ) as ThemeFile;

    // Most light themes are not literally named "light" (sypi-ripple-light,
    // sypi-zenith-light, etc). A name check would send this theme's empty
    // "text" through the dark default and leave it unreadable on a light
    // canvas, so this deliberately picks a name that a `=== "light"` check
    // would still classify as dark.
    const customTheme: ThemeFile = {
      ...darkTheme,
      name: "custom-canvas-light-polarity",
      canvas: "light",
      vars: {
        ...darkTheme.vars,
        text: "",
      },
    };

    const agentDir = process.env.SYPI_CODING_AGENT_DIR;
    if (agentDir === undefined) throw new Error("SYPI_CODING_AGENT_DIR not set");
    writeFileSync(
      join(agentDir, "themes", "custom-canvas-light-polarity.json"),
      JSON.stringify(customTheme, null, 2),
    );

    expect(getResolvedThemeColors("custom-canvas-light-polarity")["text"]).toBe("#000000");
    expect(isLightTheme("custom-canvas-light-polarity")).toBe(true);
  });

  it("keeps the dark default text color for a dark theme named to look light", () => {
    const darkTheme = JSON.parse(
      readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
    ) as ThemeFile;

    // Mirror image of the case above: a name containing "light" but a
    // canvas of "dark" must not be classified as light either.
    const customTheme: ThemeFile = {
      ...darkTheme,
      name: "custom-not-actually-light",
      canvas: "dark",
      vars: {
        ...darkTheme.vars,
        text: "",
      },
    };

    const agentDir = process.env.SYPI_CODING_AGENT_DIR;
    if (agentDir === undefined) throw new Error("SYPI_CODING_AGENT_DIR not set");
    writeFileSync(
      join(agentDir, "themes", "custom-not-actually-light.json"),
      JSON.stringify(customTheme, null, 2),
    );

    expect(getResolvedThemeColors("custom-not-actually-light")["text"]).toBe("#e5e5e7");
    expect(isLightTheme("custom-not-actually-light")).toBe(false);
  });
});

function writeTheme(theme: ThemeFile): void {
  const agentDir = process.env.SYPI_CODING_AGENT_DIR;
  if (agentDir === undefined) throw new Error("SYPI_CODING_AGENT_DIR not set");
  writeFileSync(join(agentDir, "themes", `${theme.name}.json`), JSON.stringify(theme, null, 2));
}

function darkThemeFile(): ThemeFile {
  return JSON.parse(
    readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
  ) as ThemeFile;
}

describe("resolveExportSurfaceColors", () => {
  let tempRoot: string;
  let previousAgentDir: string | undefined;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "sypi-export-surface-"));
    previousAgentDir = process.env.SYPI_CODING_AGENT_DIR;
    process.env.SYPI_CODING_AGENT_DIR = join(tempRoot, "agent");
    mkdirSync(join(process.env.SYPI_CODING_AGENT_DIR, "themes"), { recursive: true });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
    if (previousAgentDir === undefined) {
      delete process.env.SYPI_CODING_AGENT_DIR;
    } else {
      process.env.SYPI_CODING_AGENT_DIR = previousAgentDir;
    }
  });

  it("prefers what a theme states over what its user-message colour implies", () => {
    writeTheme({
      ...darkThemeFile(),
      name: "surface-stated",
      export: { pageBg: "#101010", cardBg: "#202020", infoBg: "#303030" },
    });

    expect(resolveExportSurfaceColors("surface-stated")).toEqual({
      pageBg: "#101010",
      cardBg: "#202020",
      infoBg: "#303030",
    });
  });

  it("derives each surface a theme leaves unstated from its own user-message colour", () => {
    const base = darkThemeFile();
    writeTheme({
      ...base,
      name: "surface-derived",
      vars: { ...base.vars, userMsgBg: "#204060" },
      export: { cardBg: "#abcdef" },
    });

    // A stated surface stands; the rest are read off the same colour the
    // transcript already uses, so an export never lands on a foreign shade.
    expect(resolveExportSurfaceColors("surface-derived")).toEqual({
      pageBg: "rgb(22, 45, 67)",
      cardBg: "#abcdef",
      infoBg: "rgb(52, 79, 96)",
    });
  });

  it("falls back to the built-in dark surfaces when the base colour is unreadable", () => {
    const base = darkThemeFile();
    const theme: ThemeFile = {
      ...base,
      name: "surface-bare",
      vars: { ...base.vars, userMsgBg: "#fff" },
    };
    delete theme.export;
    writeTheme(theme);

    // A shorthand hex is a valid theme value but carries no channels this
    // derivation can read, and a transparent export would be unreadable
    // rather than merely unthemed.
    expect(resolveExportSurfaceColors("surface-bare")).toEqual({
      pageBg: "rgb(24, 24, 30)",
      cardBg: "rgb(30, 30, 36)",
      infoBg: "rgb(60, 55, 40)",
    });
  });
});
