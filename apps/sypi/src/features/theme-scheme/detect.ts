import { execFile } from "node:child_process";
import type { ColorScheme } from "../../theme/tokens.ts";

/** The light or dark appearance now, or undefined when it cannot be told. */
export type SchemeSource = () => Promise<ColorScheme | undefined>;

/** `COLORFGBG` is `fg;bg` (or `fg;default;bg`) in ANSI palette indexes: 7 and 9-15 are light backgrounds. */
export function schemeFromColorFgBg(value: string | undefined): ColorScheme | undefined {
  const bg = Number(value?.split(";").at(-1));
  if (!Number.isInteger(bg) || bg < 0 || bg > 15) return undefined;
  return bg === 7 || bg > 8 ? "light" : "dark";
}

/** macOS keeps `AppleInterfaceStyle` only in dark mode: its absence means light. */
export const macAppearance: SchemeSource = () =>
  new Promise((resolve) => {
    execFile(
      "/usr/bin/defaults",
      ["read", "-g", "AppleInterfaceStyle"],
      { timeout: 2000 },
      (error, out) => {
        if (error === null) resolve(out.trim() === "Dark" ? "dark" : "light");
        else resolve(/does not exist/u.test(error.message) ? "light" : undefined);
      },
    );
  });

/** The system appearance on macOS, which changes while the app runs; elsewhere the terminal's own report, read once. */
export function systemScheme(
  platform = process.platform,
  env = process.env,
): {
  readonly source: SchemeSource;
  readonly polls: boolean;
} {
  if (platform === "darwin") return { source: macAppearance, polls: true };
  const once = schemeFromColorFgBg(env["COLORFGBG"]);
  return { source: () => Promise.resolve(once), polls: false };
}
