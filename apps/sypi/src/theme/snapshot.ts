import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseTailwindSnapshot, tailwindSnapshotKey } from "sytui";

/** Where the build writes the precompiled stylesheets: `tailwind/` next to the bundle's `chunks/`. */
const BUILD_DIRECTORY = fileURLToPath(new URL("../tailwind/", import.meta.url));

/**
 * The `tailwind` run option for `themeCss`: the stylesheet the build precompiled for exactly this
 * theme, named after its key. Without one (a user theme, token overrides, a source checkout) the
 * option carries the theme alone and SyTUI compiles the stylesheet at start, as it always did.
 */
export function tailwindOptions(themeCss: string, directory = BUILD_DIRECTORY) {
  const file = join(directory, `${tailwindSnapshotKey({ theme: themeCss })}.json`);
  try {
    return { theme: themeCss, snapshot: parseTailwindSnapshot(readFileSync(file, "utf8")) };
  } catch {
    return { theme: themeCss }; // no file for this key, or one that is not a snapshot
  }
}
