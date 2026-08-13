/**
 * Cross-compile the shipped CLI for every supported platform. The coding-agent
 * package build produces the JavaScript bundle once; this driver embeds the
 * startup metadata and themes, then compiles it once per requested target.
 *
 * Named `sypi-<platform>-<arch>` so a release can carry all five side by side,
 * with `process.platform`/`process.arch` as the naming vocabulary an installer
 * already speaks. Pass target names to build a subset; pass `--release` to
 * make a missing vendored tool fatal instead of a warning. The nightly workflow
 * uses `SYPI_BUILD_VERSION` to build under a version other than the manifest's,
 * so development binaries cannot report a stable
 * version.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { requireSypiProductPackageMetadata } from "../packages/coding-agent/src/core/package-manifest.ts";
import {
  COMPILED_BINARY_TARGETS,
  writeCompiledBinaryManifest,
} from "../tooling/release/compiled-binary-manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const PACKAGE = join(ROOT, "packages", "coding-agent");
const VENDOR_BIN = join(PACKAGE, "vendor", "bin");
const VENDOR_LIB = join(PACKAGE, "vendor", "lib");
/** Staging for the search binaries, named as the runtime looks them up. */
const EMBED_DIR = join(PACKAGE, "dist", "embedded");

function readBuiltinThemes(): string {
  const themesDir = join(PACKAGE, "src", "modes", "interactive", "theme");
  return JSON.stringify(
    Object.fromEntries(
      readdirSync(themesDir)
        .filter((file) => file.endsWith(".json") && file !== "theme-schema.json")
        .toSorted()
        .map((file) => {
          const content = readFileSync(join(themesDir, file), "utf8");
          return [JSON.parse(content).name as string, JSON.parse(content)];
        }),
    ),
  );
}

/** HTML export runtime files a standalone binary must carry. */
const EXPORT_HTML_ASSETS = [
  {
    name: "export-html-template-html.asset",
    source: ["src", "core", "export-html", "template.html"],
  },
  {
    name: "export-html-template-css.asset",
    source: ["src", "core", "export-html", "template.css"],
  },
  { name: "export-html-template-js.asset", source: ["src", "core", "export-html", "template.js"] },
  {
    name: "export-html-marked-min-js.asset",
    source: ["src", "core", "export-html", "vendor", "marked.min.js"],
  },
  {
    name: "export-html-highlight-min-js.asset",
    source: ["src", "core", "export-html", "vendor", "highlight.min.js"],
  },
] as const;

/** Interactive image assets a standalone binary must carry. */
const INTERACTIVE_IMAGE_ASSETS = [
  {
    name: "interactive-clankolas-png.asset",
    source: ["src", "modes", "interactive", "assets", "clankolas.png"],
  },
  {
    name: "startup-sypi-logo-png.asset",
    source: ["src", "modes", "interactive", "assets", "sypi-logo.png"],
  },
] as const;

/**
 * The bundled core extension kit staged by copy-assets. Bun keys embedded
 * files by basename, so each file is staged under a flat name that encodes the
 * kit-relative path with `__`; the runtime decodes it back when materializing.
 *
 * Every staged file gets an `.asset` suffix so the existing
 * `--loader=.asset:file` mapping embeds it as a file instead of a code
 * entrypoint (the kit's `.ts`/`.js`/`.json` sources must not be compiled into
 * the binary). Bun then exposes it as `<name>-<hash>.asset`; the runtime
 * materializer strips both the staging suffix and the content hash.
 */
const BUNDLED_EXTENSIONS_DIR = "bundled-extensions";
const BUNDLED_EXTENSIONS_EMBED_PREFIX = "bundled-extensions__";
const BUNDLED_EXTENSIONS_EMBED_SUFFIX = ".asset";

/** Attribution is an executable surface, so it rides inside every binary. */
const THIRD_PARTY_NOTICES_ASSET = "third-party-notices.asset";

/**
 * The extension catalog seed. Inside a binary the runtime cannot read the
 * file beside its module output, so without this asset a compiled build sees
 * an empty catalog: no /extensions picker entries, no default core set, no
 * integrity pins.
 */
const CATALOG_INDEX_ASSET = "catalog-index-json.asset";

/** Bundled entrypoints the host build leaves in `dist/`, compiled into each binary. */
const ENTRYPOINTS = ["./dist/bun/cli.js", "./src/utils/image-resize-worker.ts"] as const;

/** Vendored binaries embedded per target, matched at runtime by this name prefix. */
// `find` and `grep` are core, so their binaries ride in every target. ast-grep
// serves one optional extension and weighs seven times both of these together,
// so it is pinned in the manifest and fetched when that extension is chosen -
// a core-only install pays nothing for a tool it will never run.
const EMBEDDED_TOOLS = ["fd", "rg"] as const;

/**
 * Optional extension libraries are embedded only when present. Core SQLite
 * storage uses the system library; `libsqlite3` and `vec0` only enable optional
 * SQLite extensions and vector search.
 */
const OPTIONAL_EMBEDDED_LIBRARIES = ["libsqlite3", "vec0"] as const;

/** Optional native payload names for one release target. */
export function optionalLibrariesForTarget(targetName: string): readonly string[] {
  return targetName.startsWith("darwin-")
    ? OPTIONAL_EMBEDDED_LIBRARIES
    : OPTIONAL_EMBEDDED_LIBRARIES.filter((library) => library !== "libsqlite3");
}

interface Target {
  /** `<platform>-<arch>` in Node's vocabulary; the released binary's suffix. */
  readonly name: string;
  /** Bun's own target triple. */
  readonly triple: string;
  readonly extension?: string;
}

const TARGETS: readonly Target[] = COMPILED_BINARY_TARGETS.map((target) => ({
  name: target.name,
  triple: target.triple,
  ...(target.name === "win32-x64" ? { extension: ".exe" } : {}),
}));

function run(command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): void {
  execFileSync(command, [...args], { cwd, stdio: "inherit", env });
}

function outfile(target: Target): string {
  return `dist/sypi-${target.name}${target.extension ?? ""}`;
}

/**
 * Copy this target's vendored binaries into the staging directory under the name
 * the runtime asks Bun for, and return them as extra compile inputs. Bun embeds
 * every non-JS input and exposes it on `Bun.embeddedFiles` under
 * `<basename>-<hash>`, which is why the basename carries the target.
 *
 * Missing binaries are not fatal (unless `--release` is set): the build still
 * produces a working product, one that searches in-process until a system
 * binary appears. Fetch them with `npm run vendor:binaries -- --all`.
 */
function embeddedInputs(target: Target, release: boolean): string[] {
  const source = join(VENDOR_BIN, target.name);
  const inputs: string[] = [];
  for (const tool of EMBEDDED_TOOLS) {
    const fileName = tool + (target.extension ?? "");
    const from = join(source, fileName);
    if (!existsSync(from)) {
      if (release) {
        throw new Error(`binaries: release build of ${target.name} is missing vendored ${tool}`);
      }
      console.warn(`binaries: ${target.name} has no vendored ${tool} - compiling without it`);
      continue;
    }
    const staged = join(EMBED_DIR, `${tool}-${target.name}${target.extension ?? ""}`);
    copyFileSync(from, staged);
    inputs.push(`./${join("dist", "embedded", `${tool}-${target.name}${target.extension ?? ""}`)}`);
  }
  return inputs;
}

/** Stage HTML export assets under stable names for Bun's embedded-file lookup. */
function exportHtmlInputs(): string[] {
  const inputs: string[] = [];
  for (const asset of EXPORT_HTML_ASSETS) {
    copyFileSync(join(PACKAGE, ...asset.source), join(EMBED_DIR, asset.name));
    inputs.push(`./${join("dist", "embedded", asset.name)}`);
  }
  return inputs;
}

/** Stage interactive image assets under stable names for Bun's embedded-file lookup. */
function interactiveImageInputs(): string[] {
  const inputs: string[] = [];
  for (const asset of INTERACTIVE_IMAGE_ASSETS) {
    copyFileSync(join(PACKAGE, ...asset.source), join(EMBED_DIR, asset.name));
    inputs.push(`./${join("dist", "embedded", asset.name)}`);
  }
  return inputs;
}

/** Stage the canonical repository notice so copied binaries retain attribution. */
function thirdPartyNoticesInput(): string {
  copyFileSync(join(ROOT, "THIRD-PARTY-NOTICES"), join(EMBED_DIR, THIRD_PARTY_NOTICES_ASSET));
  return `./${join("dist", "embedded", THIRD_PARTY_NOTICES_ASSET)}`;
}

/** Stage the catalog seed the package build copied into dist. */
function catalogIndexInput(): string {
  copyFileSync(
    join(PACKAGE, "dist", "core", "catalog", "index.json"),
    join(EMBED_DIR, CATALOG_INDEX_ASSET),
  );
  return `./${join("dist", "embedded", CATALOG_INDEX_ASSET)}`;
}

/**
 * Stage the bundled core extension kit under flat names Bun can embed. The kit
 * ships in the binary so the CLI loads the core extensions without an npm or
 * path install step; a kit is absent only when the package build has not run.
 *
 * Absent is not fatal for a development build, which still produces a working
 * CLI, but a release binary without the kit ships no core extensions at all —
 * the same reasoning that makes a missing vendored search binary fatal there.
 */
function bundledExtensionInputs(release: boolean): string[] {
  const kitDir = join(PACKAGE, "dist", BUNDLED_EXTENSIONS_DIR);
  if (!existsSync(kitDir) || !statSync(kitDir).isDirectory()) {
    if (release) {
      throw new Error(
        `binaries: release build is missing the bundled extension kit at ${kitDir} - run npm run build:packages`,
      );
    }
    console.log("binaries: no bundled extension kit staged - compiling without it");
    return [];
  }
  const inputs: string[] = [];
  const stage = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const source = join(dir, entry.name);
      if (entry.isDirectory()) {
        stage(source);
        continue;
      }
      const relPath = relative(kitDir, source).split(sep).join("__");
      const name = `${BUNDLED_EXTENSIONS_EMBED_PREFIX}${relPath}${BUNDLED_EXTENSIONS_EMBED_SUFFIX}`;
      copyFileSync(source, join(EMBED_DIR, name));
      inputs.push(`./${join("dist", "embedded", name)}`);
    }
  };
  stage(kitDir);
  return inputs;
}

function librarySuffix(target: Target): string {
  if (target.name.startsWith("darwin-")) return ".dylib";
  return target.name.startsWith("win32-") ? ".dll" : ".so";
}

/** macOS rejects a Mach-O whose inherited Bun signature no longer matches. */
function signDarwinBinary(target: Target, output: string): void {
  if (!target.name.startsWith("darwin-")) return;
  if (process.platform !== "darwin") {
    throw new Error(
      `cannot sign ${target.name} on ${process.platform}; build release binaries on macOS`,
    );
  }
  run("codesign", ["--force", "--sign", "-", "--timestamp=none", output], ROOT);
  run("codesign", ["--verify", "--deep", "--strict", output], ROOT);
}

/**
 * Stage optional extension libraries when present. Their absence never blocks
 * a core release.
 */
function libraryInputs(target: Target): string[] {
  const source = join(VENDOR_LIB, target.name);
  const suffix = librarySuffix(target);
  const inputs: string[] = [];
  for (const library of optionalLibrariesForTarget(target.name)) {
    const from = join(source, library + suffix);
    if (!existsSync(from)) {
      console.log(`binaries: ${target.name} has no optional vendored ${library}`);
      continue;
    }
    const name = `${library}-${target.name}${suffix}`;
    copyFileSync(from, join(EMBED_DIR, name));
    inputs.push(`./${join("dist", "embedded", name)}`);
  }
  return inputs;
}

function main(): void {
  const hostOnly = process.argv.includes("--host");
  const release = process.argv.includes("--release");
  const requested = process.argv
    .slice(2)
    .filter((argument) => argument !== "--host" && argument !== "--release");
  const unknown = requested.filter((name) => !TARGETS.some((t) => t.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `unknown target(s) ${unknown.join(", ")} - known targets are ${TARGETS.map((t) => t.name).join(", ")}`,
    );
  }
  const current = TARGETS.find((target) => target.name === `${process.platform}-${process.arch}`);
  let targets: readonly Target[];
  if (hostOnly) {
    if (current === undefined) {
      throw new Error(`unsupported host target ${process.platform}-${process.arch}`);
    }
    targets = [current];
  } else {
    targets =
      requested.length > 0 ? TARGETS.filter((target) => requested.includes(target.name)) : TARGETS;
  }

  // Refresh the JavaScript bundle every target compiles from. The package
  // build is freshness-aware, so already-fresh nightly outputs are reused.
  console.log("binaries: building the host bundle and assets");
  run(npm, ["run", "build:packages"], ROOT);

  let packageMetadata = requireSypiProductPackageMetadata(
    readFileSync(join(PACKAGE, "package.json"), "utf8"),
  );
  const versionOverride = process.env["SYPI_BUILD_VERSION"];
  if (versionOverride !== undefined) {
    if (!/^\d+\.\d+\.\d+[0-9A-Za-z.-]*$/u.test(versionOverride)) {
      throw new Error(`binaries: SYPI_BUILD_VERSION ${versionOverride} is not a semver version`);
    }
    packageMetadata = { ...packageMetadata, version: versionOverride };
  }
  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    SYPI_BUILD_PACKAGE_METADATA: JSON.stringify(packageMetadata),
    SYPI_BUILD_THEMES: readBuiltinThemes(),
  };

  mkdirSync(EMBED_DIR, { recursive: true });
  const exportAssets = exportHtmlInputs();
  const interactiveImages = interactiveImageInputs();
  const thirdPartyNotices = thirdPartyNoticesInput();
  const catalogIndex = catalogIndexInput();
  const bundledExtensions = bundledExtensionInputs(release);
  // The compiler leaves a scratch file the size of the binary in its working
  // directory on every successful run, so it is given one outside the tree and
  // every path it is handed is absolute. Basenames are unchanged, which is what
  // `Bun.embeddedFiles` keys on.
  const scratch = mkdtempSync(join(tmpdir(), "sypi-compile-"));
  try {
    for (const target of targets) {
      const out = hostOnly ? `dist/sypi${target.extension ?? ""}` : outfile(target);
      console.log(`binaries: compiling ${target.name}`);
      const inputs = [
        ...ENTRYPOINTS,
        ...exportAssets,
        ...interactiveImages,
        thirdPartyNotices,
        catalogIndex,
        ...bundledExtensions,
        ...embeddedInputs(target, release),
        ...libraryInputs(target),
      ];
      run(
        "bun",
        [
          "build",
          "--compile",
          `--target=${target.triple}`,
          "--loader=.asset:file",
          // ssh2 treats cpu-features as optional, but Bun resolves its native
          // require even when the runtime catch would safely disable it.
          "--external=cpu-features",
          "--env=SYPI_BUILD_*",
          ...inputs.map((input) => resolve(PACKAGE, input)),
          "--outfile",
          join(PACKAGE, out),
        ],
        scratch,
        buildEnv,
      );
      const abs = join(PACKAGE, out);
      if (!existsSync(abs)) throw new Error(`${out} was not written`);
      signDarwinBinary(target, abs);
      console.log(`binaries: wrote ${out} (${(statSync(abs).size / 1e6).toFixed(1)} MB)`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(EMBED_DIR, { recursive: true, force: true });
  }

  run(npm, ["--prefix", PACKAGE, "run", "copy-binary-assets"], ROOT);
  if (!hostOnly && requested.length === 0) {
    const version = packageMetadata.version;
    const manifest = writeCompiledBinaryManifest(join(PACKAGE, "dist"), version);
    console.log(
      `binaries: wrote deterministic compiled artifact manifest (${manifest.length} bytes)`,
    );
  }

  // The remaining optional assets use the package layout. Their package.json
  // makes tests resolve dist/ as the package root, so restore dev layout before
  // running the ordinary gate.
  console.log(
    "binaries: dist/ is now in release layout - " +
      "npm --prefix packages/coding-agent run clean && npm run build:packages restores it",
  );
}

if (import.meta.main) main();
