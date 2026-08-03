import { visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getThemeByName,
  initTheme,
  loadThemeFromPath,
  setTheme,
  THEME_SURFACE_ROLES,
  theme,
  type ThemeSurface,
} from "../src/modes/interactive/theme/theme.ts";

const THEME_PATH = new URL("../src/modes/interactive/theme/dark.json", import.meta.url);
const RESET = "\x1b[0m";
const BACKGROUND_RESET = "\x1b[49m";
const widths = [20, 80, 160] as const;

afterEach(() => {
  vi.unstubAllEnvs();
  initTheme("dark", false);
});

describe("theme semantic-surface contract", () => {
  it("assigns every named terminal region one owned background role", () => {
    vi.stubEnv("NO_COLOR", "");
    for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
      expect(THEME_SURFACE_ROLES[surface]).toMatch(/Bg$/u);
    }
    expect(THEME_SURFACE_ROLES.panel).not.toBe("userMessageBg");
    expect(THEME_SURFACE_ROLES.card).not.toBe("customMessageBg");
  });

  it("re-arms every named surface after nested resets at 20, 80, and 160 columns", () => {
    vi.stubEnv("NO_COLOR", "");
    for (const mode of ["truecolor", "256color", "16color"] as const) {
      const loaded = loadThemeFromPath(THEME_PATH.pathname, mode);
      for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
        const role = THEME_SURFACE_ROLES[surface];
        const background = loaded.getBgAnsi(role);
        for (const width of widths) {
          const rendered = loaded.surfaceFor(
            surface,
            `left${BACKGROUND_RESET}mid${RESET}right`,
            width,
          );
          expect(rendered.startsWith(background), `${mode}/${surface}/${width}`).toBe(true);
          expect(rendered).toContain(`${BACKGROUND_RESET}${background}mid`);
          expect(rendered).toContain(`${RESET}${background}right`);
          expect(rendered.endsWith(BACKGROUND_RESET)).toBe(true);
          expect(visibleWidth(rendered), `${mode}/${surface}/${width}`).toBe(width);
        }
      }
    }
  });

  it("repaints every surface for preview, then restores original surface on cancel", () => {
    vi.stubEnv("NO_COLOR", "");
    initTheme("dark", false);
    const initial = new Map<ThemeSurface, string>();
    for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
      initial.set(surface, theme.surfaceFor(surface, "preview", 20));
    }

    expect(setTheme("light", false).success).toBe(true);
    for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
      expect(theme.surfaceFor(surface, "preview", 20)).not.toBe(initial.get(surface));
    }

    expect(setTheme("dark", false).success).toBe(true);
    for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
      expect(theme.surfaceFor(surface, "preview", 20)).toBe(initial.get(surface));
    }
  });

  it("keeps width and text structure when NO_COLOR suppresses all theme escapes", () => {
    vi.stubEnv("NO_COLOR", "1");
    initTheme("dark", false);
    const monochrome = getThemeByName("dark");
    if (monochrome === undefined) throw new Error("dark theme did not load");
    expect(monochrome.getColorMode()).toBe("none");
    for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
      const rendered = monochrome.surfaceFor(surface, "selected: keyboard or pointer", 20);
      // oxlint-disable-next-line eslint/no-control-regex -- asserting color escapes are absent requires matching the ESC control byte
      expect(rendered).not.toMatch(/\u001b\[(?:3\d|9\d|38;|4\d|10\d|48;)/u);
      expect(rendered).toContain("selected:");
      expect(visibleWidth(rendered)).toBe(20);
    }
  });
});
