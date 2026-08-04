/**
 * Stage the bundled core extension kit into the coding-agent package build.
 *
 * The legacy kit lives at the repository root (`extensions/` + the `core/`
 * helpers it imports relatively). The product ships without an npm or path
 * install step, so this script copies the core set (see
 * DEFAULT_CORE_EXTENSION_NAMES) next to the compiled output. `npm run build`
 * runs this via copy-assets; `build-binaries.ts` then embeds the staged kit
 * into compiled binaries.
 *
 * The kit is made relocatable before staging:
 *
 * - `core/` is copied beside `extensions/` so the `../../core/*` imports keep
 *   their relative shape.
 * - The root `core/` fork reaches back into the product source with
 *   `packages/coding-agent/src/core/*` imports (repo-layout-relative). A
 *   bounded mirror of the needed product modules (`core-mirror/`) is staged
 *   inside the kit, and those import specifiers are rewritten to point at it,
 *   so the kit loads from any deployment (checkout, npm package, or a binary
 *   that materialized the embedded copy).
 *
 * Usage: `tsx scripts/bundle-extensions.ts` (run by the package build).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CORE_EXTENSION_NAMES } from "../packages/coding-agent/src/core/package-manager.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE_SRC = join(ROOT, "packages", "coding-agent", "src");
const EXTENSIONS_DIR = join(ROOT, "extensions");
const KIT_CORE_DIR = join(ROOT, "core");
const TARGET_DIR = join(ROOT, "packages", "coding-agent", "dist", "bundled-extensions");
const MIRROR_DIR = join(TARGET_DIR, "core-mirror");

/**
 * Product core modules the root kit imports through `packages/coding-agent/
 * src/core/*`. The whole `tui/` and `sandbox/` directories ride along so the
 * reachable list-surface and sandbox closures resolve; unloaded extras are
 * inert. Each entry lands under the mirror at the same path the staged kit's
 * rewritten specifier (or a mirrored file's own relative import) needs.
 */
const MIRROR_SOURCES = [
  { from: join(PACKAGE_SRC, "core", "tui"), to: join(MIRROR_DIR, "tui") },
  { from: join(PACKAGE_SRC, "core", "sandbox"), to: join(MIRROR_DIR, "sandbox") },
  { from: join(PACKAGE_SRC, "core", "paths.ts"), to: join(MIRROR_DIR, "paths.ts") },
  { from: join(PACKAGE_SRC, "core", "state-paths.ts"), to: join(MIRROR_DIR, "state-paths.ts") },
  { from: join(PACKAGE_SRC, "core", "card.ts"), to: join(MIRROR_DIR, "card.ts") },
  { from: join(PACKAGE_SRC, "core", "abort.ts"), to: join(MIRROR_DIR, "abort.ts") },
  {
    from: join(PACKAGE_SRC, "core", "cheap-query-readers.ts"),
    to: join(MIRROR_DIR, "cheap-query-readers.ts"),
  },
  { from: join(PACKAGE_SRC, "core", "sqlite.ts"), to: join(MIRROR_DIR, "sqlite.ts") },
  { from: join(PACKAGE_SRC, "core", "write-intent.ts"), to: join(MIRROR_DIR, "write-intent.ts") },
  { from: join(PACKAGE_SRC, "core", "profile.ts"), to: join(MIRROR_DIR, "profile.ts") },
  {
    from: join(PACKAGE_SRC, "core", "profile-config.ts"),
    to: join(MIRROR_DIR, "profile-config.ts"),
  },
  { from: join(PACKAGE_SRC, "core", "atomic-state.ts"), to: join(MIRROR_DIR, "atomic-state.ts") },
  {
    from: join(PACKAGE_SRC, "core", "subagent-facade.ts"),
    to: join(MIRROR_DIR, "subagent-facade.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "subagent-host-policy.ts"),
    to: join(MIRROR_DIR, "subagent-host-policy.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "subagent-roster-files.ts"),
    to: join(MIRROR_DIR, "subagent-roster-files.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "subagent-roster-seed.ts"),
    to: join(MIRROR_DIR, "subagent-roster-seed.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "subagent-roster-preferences.ts"),
    to: join(MIRROR_DIR, "subagent-roster-preferences.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "subagent-roster-policy.ts"),
    to: join(MIRROR_DIR, "subagent-roster-policy.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "subagent-auth-policy.ts"),
    to: join(MIRROR_DIR, "subagent-auth-policy.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "subagent-handoff.ts"),
    to: join(MIRROR_DIR, "subagent-handoff.ts"),
  },
  {
    from: join(PACKAGE_SRC, "core", "roster-inspection.ts"),
    to: join(MIRROR_DIR, "roster-inspection.ts"),
  },
  { from: join(PACKAGE_SRC, "config.ts"), to: join(MIRROR_DIR, "config.ts") },
  {
    from: join(PACKAGE_SRC, "core", "catalog", "index.json"),
    to: join(MIRROR_DIR, "catalog", "index.json"),
  },
  {
    from: join(PACKAGE_SRC, "core", "package-manifest.ts"),
    to: join(MIRROR_DIR, "core", "package-manifest.ts"),
  },
  { from: join(PACKAGE_SRC, "utils", "paths.ts"), to: join(MIRROR_DIR, "utils", "paths.ts") },
  {
    from: join(PACKAGE_SRC, "utils", "frontmatter.ts"),
    to: join(MIRROR_DIR, "utils", "frontmatter.ts"),
  },
  {
    from: join(PACKAGE_SRC, "utils", "child-process.ts"),
    to: join(MIRROR_DIR, "utils", "child-process.ts"),
  },
];

function fail(message: string): never {
  throw new Error(`bundle-extensions: ${message}`);
}

/** Files not needed at runtime; keep them out of the shipped kit. */
const RUNTIME_SKIP = /(?:\.md|\.test\.ts)$/u;

function copyDirectory(source: string, target: string): void {
  if (!existsSync(source)) return;
  mkdirSync(dirname(target), { recursive: true });
  if (statSync(source).isDirectory()) {
    cpSync(source, target, {
      recursive: true,
      force: true,
      filter: (src) => !RUNTIME_SKIP.test(src),
    });
  } else if (!RUNTIME_SKIP.test(source)) {
    cpSync(source, target, { force: true });
  }
}

/** Rewrite repo-relative product imports inside one staged core/ subtree. */
function rewriteCoreImports(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const entryPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteCoreImports(entryPath);
      continue;
    }
    if (!entry.name.endsWith(".ts")) continue;
    const content = readFileSync(entryPath, "utf-8");
    const rewritten = content.replaceAll("packages/coding-agent/src/core/", "../core-mirror/");
    if (rewritten !== content) {
      writeFileSync(entryPath, rewritten);
    }
  }
}

function main(): void {
  if (!existsSync(join(EXTENSIONS_DIR, "package.json"))) {
    fail(`the legacy kit ${EXTENSIONS_DIR} is missing - run from the repository root`);
  }
  rmSync(TARGET_DIR, { recursive: true, force: true });
  mkdirSync(TARGET_DIR, { recursive: true });

  const staged: string[] = [];
  for (const name of DEFAULT_CORE_EXTENSION_NAMES) {
    const source = join(EXTENSIONS_DIR, name);
    if (!existsSync(source) || !statSync(source).isDirectory()) {
      fail(`core extension ${name} is missing from the legacy kit`);
    }
    copyDirectory(source, join(TARGET_DIR, name));
    staged.push(name);
  }

  // The kit's package.json declares the extension-api range the loader checks
  // before importing any entry module.
  copyDirectory(join(EXTENSIONS_DIR, "package.json"), join(TARGET_DIR, "package.json"));
  // Relative `../../core/*` imports from `extensions/<name>/` resolve to the
  // repository root `core/`; the same relative shape must exist in the staged
  // kit, so the whole helper tree rides along.
  copyDirectory(KIT_CORE_DIR, join(TARGET_DIR, "core"));
  // Product modules the root core imports repo-relatively, staged under the
  // same shape so the rewritten specifiers resolve in any deployment. The
  // extension catalog seed rides along: sypi-ext resolves it with the same
  // repo-relative specifier, and the rewrite below points it at the mirror.
  for (const source of MIRROR_SOURCES) {
    if (!existsSync(source.from)) {
      fail(`product core module ${source.from} is missing`);
    }
    copyDirectory(source.from, source.to);
  }
  // Rewrite repo-relative product imports in every staged kit module (the
  // root core fork and the extension dirs) to the core mirror.
  rewriteCoreImports(TARGET_DIR);

  console.log(
    `bundle-extensions: staged ${staged.length} core extensions (${staged.join(", ")}) ` +
      `plus package.json, core/, and the core-mirror closure into ${TARGET_DIR}`,
  );
}

main();
