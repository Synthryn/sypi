/**
 * Regenerate the derived theme files and the published theme schema. The suite
 * asserts both match their sources, so this script is how a recipe or the role
 * vocabulary reaches disk - hand-editing a derived theme is a test failure.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLibrary } from "../packages/extensions/core/sypi-theme/recipes.ts";
import { themeGalleryCatalog } from "../packages/extensions/core/sypi-theme/library.ts";
import { themeSchema } from "../packages/extensions/core/sypi-theme/schema.ts";

const DOMAIN = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "extensions",
  "core",
  "sypi-theme",
);
const THEMES_DIR = join(DOMAIN, "themes");
const CORE_THEMES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "coding-agent",
  "src",
  "modes",
  "interactive",
  "theme",
);

mkdirSync(THEMES_DIR, { recursive: true });
mkdirSync(CORE_THEMES_DIR, { recursive: true });
for (const theme of buildLibrary()) {
  writeFileSync(join(THEMES_DIR, `${theme.name}.json`), `${JSON.stringify(theme, null, 2)}\n`);
  writeFileSync(
    join(CORE_THEMES_DIR, `${theme.name}.json`),
    `${JSON.stringify({ ...theme, $schema: "./theme-schema.json" }, null, 2)}\n`,
  );
  console.log(`themes: wrote ${theme.name}`);
}
writeFileSync(join(DOMAIN, "gallery.json"), `${JSON.stringify(themeGalleryCatalog(), null, 2)}\n`);
console.log("themes: wrote gallery.json");
writeFileSync(join(DOMAIN, "theme.schema.json"), `${JSON.stringify(themeSchema(), null, 2)}\n`);
console.log("themes: wrote theme.schema.json");
