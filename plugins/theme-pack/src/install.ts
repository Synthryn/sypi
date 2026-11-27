import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { THEMES, type PackTheme } from "./themes.ts";

export interface InstallPlan {
  /** Themes whose file does not exist yet. */
  readonly install: readonly PackTheme[];
  /** Ids already installed with exactly this content. */
  readonly present: readonly string[];
  /** Ids whose file exists with other content; the user's file is never replaced. */
  readonly kept: readonly string[];
}

export const themeFile = (theme: PackTheme): string => `${JSON.stringify(theme, null, 2)}\n`;

export function planInstall(folder: string): InstallPlan {
  const install: PackTheme[] = [];
  const present: string[] = [];
  const kept: string[] = [];
  for (const theme of THEMES) {
    const file = join(folder, `${theme.id}.json`);
    if (!existsSync(file)) install.push(theme);
    else if (readFileSync(file, "utf8") === themeFile(theme)) present.push(theme.id);
    else kept.push(theme.id);
  }
  return { install, present, kept };
}

/** Writes each planned theme exclusively (`wx`): a file created since the preview is left alone. */
export function installThemes(folder: string, plan: InstallPlan): number {
  mkdirSync(folder, { recursive: true });
  let written = 0;
  for (const theme of plan.install) {
    try {
      writeFileSync(join(folder, `${theme.id}.json`), themeFile(theme), { flag: "wx" });
      written++;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return written;
}

/**
 * Where /themes installs by default. SyPi reads <home>/themes and keeps plugin state in
 * <home>/state/<key>; any other state layout has no known home, so the folder sits beside the
 * state and the user points the "User themes folder" setting at it.
 */
export function defaultThemesFolder(pluginStateDirectory: string): {
  readonly folder: string;
  readonly standard: boolean;
} {
  const state = dirname(pluginStateDirectory);
  return basename(state) === "state"
    ? { folder: join(dirname(state), "themes"), standard: true }
    : { folder: join(state, "themes"), standard: false };
}
