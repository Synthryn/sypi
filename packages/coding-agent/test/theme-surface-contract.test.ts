import { visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { paint, renderHud } from "../src/core/tui/statusline/hud-render.ts";
import {
  getThemeByName,
  DEFAULT_THEME,
  initTheme,
  loadThemeFromPath,
  setTheme,
  THEME_SURFACE_ROLES,
  theme,
  type ThemeSurface,
} from "../src/modes/interactive/theme/theme.ts";

const THEME_PATH = new URL("../src/modes/interactive/theme/dark.json", import.meta.url);
const SYNTHRYN_THEME_PATH = new URL(
  "../src/modes/interactive/theme/synthryn.json",
  import.meta.url,
);
const NORD_THEME_PATH = new URL("../src/modes/interactive/theme/nord.json", import.meta.url);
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
          expect(rendered).toContain(`${RESET}${background}${loaded.getFgAnsi("text")}right`);
          expect(rendered.endsWith(BACKGROUND_RESET)).toBe(true);
          expect(visibleWidth(rendered), `${mode}/${surface}/${width}`).toBe(width);
        }
      }
    }
  });

  it("anchors plain text to the theme instead of the terminal default", () => {
    vi.stubEnv("NO_COLOR", "");
    const loaded = loadThemeFromPath(THEME_PATH.pathname, "truecolor");
    const background = loaded.getBgAnsi("panelBg");
    const text = loaded.getFgAnsi("text");
    const warning = loaded.getFgAnsi("warning");
    const rendered = loaded.surface("panelBg", loaded.fg("warning", "warn") + " plain", 20);

    expect(rendered.startsWith(`${background}${text}`)).toBe(true);
    expect(rendered).toContain(`${warning}warn${text} plain`);
    expect(rendered.endsWith("\x1b[39m\x1b[49m")).toBe(true);
  });

  it("restores an enclosing semantic foreground after nested colors and resets", () => {
    vi.stubEnv("NO_COLOR", "");
    const loaded = loadThemeFromPath(THEME_PATH.pathname, "truecolor");
    const accent = loaded.getFgAnsi("accent");
    const warning = loaded.getFgAnsi("warning");
    const text = loaded.getFgAnsi("text");
    const nested = loaded.fg(
      "accent",
      `before ${loaded.fg("warning", "warn")} after ${RESET}reset`,
    );

    expect(nested).toContain(`${warning}warn${accent} after`);
    expect(nested).toContain(`${RESET}${accent}reset`);
    expect(nested.endsWith(text)).toBe(true);
  });

  it("paints the statusline with the supplied active theme", () => {
    vi.stubEnv("NO_COLOR", "");
    const state = {
      modelName: "test-model",
      profile: "personal",
      usage: [],
      branch: "main",
    };
    const synthryn = loadThemeFromPath(SYNTHRYN_THEME_PATH.pathname, "truecolor");
    const nord = loadThemeFromPath(NORD_THEME_PATH.pathname, "truecolor");
    const render = (loaded: typeof synthryn): string => {
      const line = paint(renderHud(state, 0, 80), loaded)[0] ?? "";
      return loaded.surface("footerBg", line, 80);
    };
    const synthrynLine = render(synthryn);
    const nordLine = render(nord);

    expect(
      synthrynLine.startsWith(`${synthryn.getBgAnsi("footerBg")}${synthryn.getFgAnsi("text")}`),
    ).toBe(true);
    expect(synthrynLine).toContain(`${synthryn.getFgAnsi("accent")}test-model`);
    expect(nordLine.startsWith(`${nord.getBgAnsi("footerBg")}${nord.getFgAnsi("text")}`)).toBe(
      true,
    );
    expect(nordLine).toContain(`${nord.getFgAnsi("accent")}test-model`);
    expect(nordLine).not.toBe(synthrynLine);
  });

  it("re-arms the canvas after a mixed foreground/background cell", () => {
    vi.stubEnv("NO_COLOR", "");
    const loaded = loadThemeFromPath(THEME_PATH.pathname, "truecolor");
    const background = loaded.getBgAnsi("panelBg");
    const text = loaded.getFgAnsi("text");
    const rendered = loaded.surface("panelBg", "gem\x1b[39;49mnext", 12);

    expect(rendered).toContain(`\x1b[39;49m${background}${text}next`);
  });

  it("rejects light selections without changing the painted surface", () => {
    vi.stubEnv("NO_COLOR", "");
    initTheme(DEFAULT_THEME, false);
    const initial = new Map<ThemeSurface, string>();
    for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
      initial.set(surface, theme.surfaceFor(surface, "preview", 20));
    }

    expect(setTheme("light", false).success).toBe(false);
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

  it("treats every non-empty NO_COLOR value as color disabled", () => {
    vi.stubEnv("NO_COLOR", "0");
    initTheme("dark", false);
    const loaded = getThemeByName("dark");
    if (loaded === undefined) throw new Error("dark theme did not load");
    expect(loaded.getColorMode()).toBe("none");
    expect(loaded.getBgAnsi("canvasBg")).toBe("");
  });
});
