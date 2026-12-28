import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { sypiHome } from "../config/home.ts";
import { parseTailwindSnapshot, tailwindSnapshotKey } from "@synthryn/sytui";
import { tailwindThemeCss } from "./css.ts";
import { applyOverrides } from "./registry.ts";
import type { Theme } from "./tokens.ts";

/** Where the build writes the precompiled stylesheets: `tailwind/` next to the bundle's `chunks/`. */
const BUILD_DIRECTORY = fileURLToPath(new URL("../tailwind/", import.meta.url));

/**
 * The `tailwind` run option for `themeCss`: the stylesheet the build precompiled for exactly this
 * theme (the default one), named after its key. Any other theme (another built-in, a user theme,
 * token overrides, a source checkout) compiles at start once; `snapshotFile` has SyTUI keep that
 * sheet in the user's cache, so the next start of the same theme skips the compile. One file holds
 * the last such theme, which bounds the cache at one sheet.
 */
export function tailwindOptions(
  themeCss: string,
  directory = BUILD_DIRECTORY,
  cacheFile = join(sypiHome(), "cache", "tailwind.json"),
) {
  const file = join(directory, `${tailwindSnapshotKey({ theme: themeCss })}.json`);
  try {
    return { theme: themeCss, snapshot: parseTailwindSnapshot(readFileSync(file, "utf8")) };
  } catch {
    return { theme: themeCss, snapshotFile: cacheFile }; // no file for this key, or not a snapshot
  }
}

/** The `tailwind` run option for a theme with the user's token overrides on it. */
export const themeTailwind = (theme: Theme, overrides: Parameters<typeof applyOverrides>[1]) =>
  tailwindOptions(tailwindThemeCss(applyOverrides(theme, overrides)));
