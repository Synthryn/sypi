/**
 * Stage the bundled core extension kit into the coding-agent package build.
 *
 * The bundled core set IS the `packages/extensions/core/` tier: 28
 * self-contained, npm-shaped extension packages (the 11 legacy ports plus
 * web/mcp/skills and the 14 modern packages). The tier directory is the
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
import { dirname, join, resolve, sep } from "node:path";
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

/** Files not needed at runtime; keep them out of the shipped kit. */
const RUNTIME_SKIP = /(?:\.md|\.test\.ts)$/u;
/** Tier-local test infrastructure and vendored test pins; never shipped. */
const SKIP_DIRS = new Set(["node_modules"]);

function copyDirectory(source: string, target: string): void {
  if (!existsSync(source)) return;
  mkdirSync(dirname(target), { recursive: true });
  if (statSync(source).isDirectory()) {
    cpSync(source, target, {
      recursive: true,
      force: true,
      filter: (src) => !RUNTIME_SKIP.test(src) && !SKIP_DIRS.has(src.split(sep).at(-1) ?? src),
    });
  } else if (!RUNTIME_SKIP.test(source)) {
    cpSync(source, target, { force: true });
  }
}

/**
 * The first declared extension entry of one package: the package's own
 * manifest picks its entry, so compiled (`index.js`) and nested
 * (`runtime/index.js`) entries resolve, not just `index.ts`.
 */
function declaredEntry(packageDir: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
      sypi?: { extensions?: unknown };
    };
    const extensions = manifest.sypi?.extensions;
    if (!Array.isArray(extensions)) return undefined;
    const entry = extensions.find(
      (candidate): candidate is string => typeof candidate === "string",
    );
    if (entry === undefined) return undefined;
    return existsSync(join(packageDir, entry)) ? entry : undefined;
  } catch {
    return undefined;
  }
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
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted()) {
    const entry = declaredEntry(join(CORE_TIER_DIR, name));
    if (entry === undefined) continue;
    copyDirectory(join(CORE_TIER_DIR, name), join(TARGET_DIR, name));
    staged.push(name);
    entries.push(`${name}/${entry}`);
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
const invoked = process.argv[1];
if (invoked !== undefined && resolve(invoked) === fileURLToPath(import.meta.url)) main();
