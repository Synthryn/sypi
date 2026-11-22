import { objectSetting, textSetting } from "../registry.ts";
import { parseThemeSpec } from "../../theme/spec.ts";
import { DEFAULT_THEME_ID } from "../../theme/themes/builtin.ts";
import type { ThemeSpec } from "../../theme/tokens.ts";

export type ThemeOverrides = Omit<ThemeSpec, "id" | "name">;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const themeId = textSetting({
  id: "theme.id",
  default: DEFAULT_THEME_ID,
  description: "The active theme: a built-in or a user theme id.",
  ui: { tab: "Appearance", group: "Theme", label: "Theme" },
});

export const themeDirectory = textSetting({
  id: "theme.directory",
  default: "",
  empty: true,
  description: "Folder of user themes, one .json file per theme; empty means <home>/themes.",
  ui: { tab: "Appearance", group: "Theme", label: "User themes folder" },
  scopes: ["global", "live"],
  hot: false,
});

export const themeOverrides = objectSetting<ThemeOverrides>({
  id: "theme.overrides",
  default: {},
  description: "Token overrides laid over the active theme: colours, fonts, spacing, icons.",
  ui: { tab: "Appearance", group: "Theme", label: "Token overrides" },
  parse(value) {
    const parsed = parseThemeSpec({
      id: "overrides",
      name: "overrides",
      ...(isRecord(value) ? value : { invalid: 1 }),
    });
    if ("spec" in parsed) {
      const { id: _id, name: _name, ...patch } = parsed.spec;
      return { value: patch };
    }
    return { error: parsed.problems.join("; ") };
  },
});
