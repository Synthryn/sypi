/**
 * Stage the bundled core extension kit into the coding-agent package build.
 *
 * The bundled core set IS the `packages/extensions/core/` tier of
 * self-contained, npm-shaped extension packages. The tier directory is the
 * taxonomy — there is no name list to keep in sync, so the shipped set and
 * the tier cannot drift. Each staged package carries its own package.json,
 * entry module, and declared dependencies, and its imports resolve through
 * the loader's virtual modules (compiled binary) or aliases (Node/dev), so
 * the legacy kit's product-core mirror and import rewriting are gone.
 *
 * One runtime dependency rides along: sypi-web's entry imports `unpdf`
 * statically, and a compiled binary has no node_modules to resolve it from,
 * so the package is staged inside the kit's own node_modules.
 *
 * `npm run build` runs this via copy-assets; `build-binaries.ts` then embeds
 * the staged kit into compiled binaries.
 *
 * Usage: `tsx scripts/bundle-extensions.ts` (run by the package build).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_API_VERSION } from "../packages/coding-agent/src/extension-api.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CORE_TIER_DIR = join(ROOT, "packages", "extensions", "core");
const TARGET_DIR = join(ROOT, "packages", "coding-agent", "dist", "bundled-extensions");

function fail(message: string): never {
  throw new Error(`bundle-extensions: ${message}`);
}

/**
 * The kit-root manifest's extension-api range: the same both-ends family the
 * staged per-package manifests declare, with `<` at the next minor after the
 * current version. Computed rather than written down so the range always
 * admits the build that staged the kit — the earlier
 * `>=0.2 <${EXTENSION_API_VERSION}` bound excluded its own current version.
 */
export function kitRootExtensionApiRange(version: string = EXTENSION_API_VERSION): string {
  const [major, minor] = version.split(".");
  if (major === undefined || minor === undefined || !/^\d+$/u.test(minor)) {
    fail(`extension api version ${version} is not major.minor`);
  }
  return `>=${version} <${major}.${Number(minor) + 1}`;
}

/**
 * Files not needed at runtime; keep them out of the shipped kit. Package-root
 * LICENSE/THIRD-PARTY-NOTICES travel in the npm tarball, and the kit rides
 * inside a host artifact that carries its own notice, so the copies would be
 * dead weight and duplicate notices.
 */
const SKIP_RUNTIME = /(?:\.test\.ts|LICENSE|THIRD-PARTY-NOTICES)$/u;

/**
 * Runtime markdown: `SKILL.md` files only, plus any `.md` inside a package's
 * `skills/` tree — a skill's companion files (the create-extension template's
 * README) are skill payload that install.ts seeds into the user skills root,
 * so they must ride the embedded kit like the SKILL.md itself. Every other
 * `.md` (package-root README.md etc.) stays dead weight in a host artifact
 * that carries its own docs.
 */
function isRuntimeMarkdown(src: string): boolean {
  if (!src.endsWith(".md")) return false;
  if (src.endsWith("SKILL.md")) return false;
  return !src.includes(`${sep}skills${sep}`);
}
/** Tier-local test infrastructure and vendored test pins; never shipped. */
const SKIP_DIRS = new Set(["node_modules"]);

/**
 * Every caller stages something the kit ships, so an absent source is a broken
 * kit rather than an optional extra: skipping it would produce a build that
 * reports success and a kit whose imports dangle wherever it is materialized.
 */
function copyDirectory(source: string, target: string): void {
  if (!existsSync(source)) fail(`${source} is missing - the staged kit would ship without it`);
  mkdirSync(dirname(target), { recursive: true });
  if (statSync(source).isDirectory()) {
    cpSync(source, target, {
      recursive: true,
      force: true,
      filter: (src) =>
        !SKIP_RUNTIME.test(src) &&
        !isRuntimeMarkdown(src) &&
        !SKIP_DIRS.has(src.split(sep).at(-1) ?? src),
    });
  } else if (!SKIP_RUNTIME.test(source) && !isRuntimeMarkdown(source)) {
    cpSync(source, target, { force: true });
  }
}

/**
 * Every declared extension entry of one package: the package's own manifest
 * picks its entries, so compiled (`index.js`) and nested (`tasks/index.js`,
 * `runtime/index.js`) entries all resolve, not just `index.ts`. A package
 * that declares more than one real entry point needs every one staged, or
 * the commands and tools the later entries register never reach a
 * deployment that reads this kit.
 *
 * The tier directory is the shipped set, so a member that declares nothing, or
 * declares an entry that is not on disk, is a staging error: dropping it would
 * ship a kit missing a package while the build reported success.
 */
export function declaredEntries(packageDir: string): string[] {
  const manifestPath = join(packageDir, "package.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error: unknown) {
    fail(
      `${manifestPath} is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const extensions =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { sypi?: { extensions?: unknown } }).sypi?.extensions
      : undefined;
  if (!Array.isArray(extensions) || extensions.length === 0) {
    fail(`${manifestPath} declares no sypi.extensions entry - every tier member ships one`);
  }
  const entries = extensions.filter(
    (candidate): candidate is string => typeof candidate === "string",
  );
  if (entries.length !== extensions.length) {
    fail(`${manifestPath} declares a non-string sypi.extensions entry`);
  }
  const missing = entries.filter((entry) => !existsSync(join(packageDir, entry)));
  if (missing.length > 0) {
    fail(`${manifestPath} declares ${missing.join(", ")} but the file(s) are not there`);
  }
  return entries;
}

function main(): void {
  if (!existsSync(CORE_TIER_DIR)) {
    fail(`the core extension tier ${CORE_TIER_DIR} is missing - run from the repository root`);
  }
  rmSync(TARGET_DIR, { recursive: true, force: true });
  mkdirSync(TARGET_DIR, { recursive: true });

  const staged: string[] = [];
  const entries: string[] = [];
  for (const name of readdirSync(CORE_TIER_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !SKIP_DIRS.has(entry.name))
    .map((entry) => entry.name)
    .toSorted()) {
    const packageEntries = declaredEntries(join(CORE_TIER_DIR, name));
    copyDirectory(join(CORE_TIER_DIR, name), join(TARGET_DIR, name));
    staged.push(name);
    for (const entry of packageEntries) entries.push(`${name}/${entry}`);
  }

  // sypi-web's entry imports `unpdf` statically; stage the package (it has no
  // transitive dependencies) so the import resolves in deployments with no
  // node_modules — a compiled binary that materialized the embedded kit.
  copyDirectory(join(ROOT, "node_modules", "unpdf"), join(TARGET_DIR, "node_modules", "unpdf"));

  // The kit root manifest declares the shipped set: the loader's
  // manifest-driven collection resolves every staged entry, and the
  // deployment checks (dist layout, binary materializer) treat a package.json
  // here as "a kit is present".
  writeFileSync(
    join(TARGET_DIR, "package.json"),
    `${JSON.stringify(
      {
        name: "sypi-bundled-core",
        version: "0.0.0",
        private: true,
        license: "MIT",
        type: "module",
        sypi: {
          extensionApi: kitRootExtensionApiRange(),
          extensions: entries,
        },
      },
      null,
      2,
    )}\n`,
  );

  console.log(
    `bundle-extensions: staged ${staged.length} core packages (${staged.join(", ")}) ` +
      `into ${TARGET_DIR}`,
  );
}

// Import-safe for the boundary test that asserts the kit-root range; the
// package build still executes this file directly (via tsx in copy-assets).
if (import.meta.main) main();
