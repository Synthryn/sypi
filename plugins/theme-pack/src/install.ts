import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ICON_PACKS } from "./icon-packs.ts";
import { THEMES } from "./themes.ts";

/** One file the pack installs: `id` is its path under the themes folder, without `.json`. */
export interface PackItem {
  readonly id: string;
  readonly content: string;
}

export interface InstallPlan {
  /** Files that do not exist yet. */
  readonly install: readonly PackItem[];
  /** Ids already installed with exactly this content. */
  readonly present: readonly string[];
  /** Ids whose file exists with other content; the user's file is never replaced. */
  readonly kept: readonly string[];
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Themes sit in the folder itself; icon packs in its `icons` folder, which SyPi reads separately. */
export const ITEMS: readonly PackItem[] = [
  ...THEMES.map((theme) => ({ id: theme.id, content: json(theme) })),
  ...ICON_PACKS.map((pack) => ({ id: `icons/${pack.id}`, content: json(pack) })),
];

export function planInstall(folder: string): InstallPlan {
  const install: PackItem[] = [];
  const present: string[] = [];
  const kept: string[] = [];
  for (const item of ITEMS) {
    const file = join(folder, `${item.id}.json`);
    if (!existsSync(file)) install.push(item);
    else if (readFileSync(file, "utf8") === item.content) present.push(item.id);
    else kept.push(item.id);
  }
  return { install, present, kept };
}

/** Writes each planned file exclusively (`wx`): a file created since the preview is left alone. */
export function installThemes(folder: string, plan: InstallPlan): number {
  let written = 0;
  for (const item of plan.install) {
    const file = join(folder, `${item.id}.json`);
    mkdirSync(dirname(file), { recursive: true });
    try {
      writeFileSync(file, item.content, { flag: "wx" });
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
