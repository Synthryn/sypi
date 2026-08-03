import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ThemeModuleType from "../src/modes/interactive/theme/theme.ts";

type ThemeModule = typeof ThemeModuleType;

function loadThemeModule(): Promise<ThemeModule> {
  vi.resetModules();
  return import("../src/modes/interactive/theme/theme.ts");
}

function readTheme(name: string): string {
  return readFileSync(
    new URL(`../src/modes/interactive/theme/${name}.json`, import.meta.url),
    "utf-8",
  );
}

describe("build theme environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("falls back to bundled themes when embedded JSON is malformed", async () => {
    vi.stubEnv("SYPI_BUILD_DARK_THEME", "not JSON");
    vi.stubEnv("SYPI_BUILD_LIGHT_THEME", readTheme("light"));

    const { getThemeByName } = await loadThemeModule();

    expect(getThemeByName("dark")?.name).toBe("dark");
  });

  it("falls back to bundled themes when an embedded theme is structurally invalid", async () => {
    vi.stubEnv("SYPI_BUILD_DARK_THEME", JSON.stringify({ name: "dark", colors: {} }));
    vi.stubEnv("SYPI_BUILD_LIGHT_THEME", readTheme("light"));

    const { getThemeByName } = await loadThemeModule();

    expect(getThemeByName("dark")?.name).toBe("dark");
  });

  it("uses validated embedded themes for compiled binaries", async () => {
    vi.stubEnv(
      "SYPI_BUILD_DARK_THEME",
      readTheme("dark").replace('"name": "dark"', '"name": "embedded-dark"'),
    );
    vi.stubEnv(
      "SYPI_BUILD_LIGHT_THEME",
      readTheme("light").replace('"name": "light"', '"name": "embedded-light"'),
    );

    const { getThemeByName } = await loadThemeModule();

    expect(getThemeByName("dark")?.name).toBe("embedded-dark");
    expect(getThemeByName("light")?.name).toBe("embedded-light");
  });

  it("loads full embedded theme collections for compiled binaries", async () => {
    vi.stubEnv(
      "SYPI_BUILD_THEMES",
      JSON.stringify({
        synthryn: JSON.parse(readTheme("synthryn")),
        "synthryn-16": JSON.parse(readTheme("synthryn-16")),
      }),
    );

    const { getAvailableThemes, getThemeByName } = await loadThemeModule();

    expect(getAvailableThemes()).toEqual(["synthryn", "synthryn-16"]);
    expect(getThemeByName("synthryn-16")?.name).toBe("synthryn-16");
  });

  it("ships every generated SyPi palette as a built-in theme", async () => {
    const { getAvailableThemes, getThemeByName } = await loadThemeModule();

    const names = getAvailableThemes();
    expect(names).toContain("sypi-axis");
    expect(names).toContain("sypi-axis-light");
    expect(names.filter((name) => name.startsWith("sypi-"))).toHaveLength(48);
    expect(getThemeByName("sypi-axis")?.name).toBe("sypi-axis");
  });

  it("does not expose nonexistent paths for embedded themes", async () => {
    vi.stubEnv("SYPI_BUILD_DARK_THEME", readTheme("dark"));
    vi.stubEnv("SYPI_BUILD_LIGHT_THEME", readTheme("light"));

    const { getAvailableThemesWithPaths } = await loadThemeModule();

    expect(getAvailableThemesWithPaths()).toEqual(
      expect.arrayContaining([
        { name: "dark", path: undefined },
        { name: "light", path: undefined },
      ]),
    );
  });
});
