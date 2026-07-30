/**
 * Cross-compile the shipped CLI for every supported platform. The coding-agent
 * package's own `build:binary` produces the host binary and the assets that sit
 * beside it; this driver reuses that bundle and re-compiles it once per target.
 *
 * Named `sypi-<platform>-<arch>` so a release can carry all five side by side,
 * with `process.platform`/`process.arch` as the naming vocabulary an installer
 * already speaks. Pass target names to build a subset.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = join(ROOT, "packages", "coding-agent");
const VENDOR_BIN = join(PACKAGE, "vendor", "bin");
const VENDOR_LIB = join(PACKAGE, "vendor", "lib");
/** Staging for the search binaries, named as the runtime looks them up. */
const EMBED_DIR = join(PACKAGE, "dist", "embedded");

/** Bundled entrypoints the host build leaves in `dist/`, compiled into each binary. */
const ENTRYPOINTS = ["./dist/bun/cli.js", "./src/utils/image-resize-worker.ts"] as const;

/** Vendored binaries embedded per target, matched at runtime by this name prefix. */
// `find` and `grep` are core, so their binaries ride in every target. ast-grep
// serves one optional extension and weighs seven times both of these together,
// so it is pinned in the manifest and fetched when that extension is chosen -
// a core-only install pays nothing for a tool it will never run.
const EMBEDDED_TOOLS = ["fd", "rg"] as const;

/**
 * Loadable libraries embedded per target. `libsqlite3` is only consulted on
 * macOS, whose stock library refuses extensions; `vec0` is embedded everywhere
 * because the package that ships it resolves through a `node_modules` path that
 * a downloaded binary does not have.
 */
const EMBEDDED_LIBRARIES = ["libsqlite3", "vec0"] as const;

interface Target {
  /** `<platform>-<arch>` in Node's vocabulary; the released binary's suffix. */
  readonly name: string;
  /** Bun's own target triple. */
  readonly triple: string;
  readonly extension?: string;
}

const TARGETS: readonly Target[] = [
  { name: "darwin-arm64", triple: "bun-darwin-arm64" },
  { name: "darwin-x64", triple: "bun-darwin-x64" },
  { name: "linux-x64", triple: "bun-linux-x64" },
  { name: "linux-arm64", triple: "bun-linux-arm64" },
  { name: "win32-x64", triple: "bun-windows-x64", extension: ".exe" },
];

function run(command: string, args: readonly string[], cwd: string): void {
  execFileSync(command, [...args], { cwd, stdio: "inherit" });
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
 * Missing binaries are not fatal: the build still produces a working product,
 * one that searches in-process until a system binary appears. Fetch them with
 * `npm run vendor:binaries -- --all`.
 */
function embeddedInputs(target: Target): string[] {
  const source = join(VENDOR_BIN, target.name);
  const inputs: string[] = [];
  for (const tool of EMBEDDED_TOOLS) {
    const fileName = tool + (target.extension ?? "");
    const from = join(source, fileName);
    if (!existsSync(from)) {
      console.log(`binaries: ${target.name} has no vendored ${tool} - compiling without it`);
      continue;
    }
    const staged = join(EMBED_DIR, `${tool}-${target.name}${target.extension ?? ""}`);
    copyFileSync(from, staged);
    inputs.push(`./${join("dist", "embedded", `${tool}-${target.name}${target.extension ?? ""}`)}`);
  }
  return inputs;
}

function librarySuffix(target: Target): string {
  if (target.name.startsWith("darwin-")) return ".dylib";
  return target.name.startsWith("win32-") ? ".dll" : ".so";
}

/**
 * Stage this target's loadable libraries. Same contract as the search binaries:
 * a missing one costs a capability, never the build. Without `libsqlite3` a
 * macOS binary cannot load any extension; without `vec0` vector search falls
 * back to an in-memory scan.
 */
function libraryInputs(target: Target): string[] {
  const source = join(VENDOR_LIB, target.name);
  const suffix = librarySuffix(target);
  const inputs: string[] = [];
  for (const library of EMBEDDED_LIBRARIES) {
    if (library === "libsqlite3" && !target.name.startsWith("darwin-")) continue;
    const from = join(source, library + suffix);
    if (!existsSync(from)) {
      console.log(`binaries: ${target.name} has no vendored ${library} - compiling without it`);
      continue;
    }
    const name = `${library}-${target.name}${suffix}`;
    copyFileSync(from, join(EMBED_DIR, name));
    inputs.push(`./${join("dist", "embedded", name)}`);
  }
  return inputs;
}

function main(): void {
  const requested = process.argv.slice(2);
  const unknown = requested.filter((name) => !TARGETS.some((t) => t.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `unknown target(s) ${unknown.join(", ")} - known targets are ${TARGETS.map((t) => t.name).join(", ")}`,
    );
  }
  const targets =
    requested.length > 0 ? TARGETS.filter((t) => requested.includes(t.name)) : TARGETS;

  // The host build also refreshes the bundle every target compiles from, so it
  // runs even when only a cross target was asked for.
  console.log("binaries: building the host bundle and assets");
  run("npm", ["--prefix", PACKAGE, "run", "build:binary"], ROOT);

  mkdirSync(EMBED_DIR, { recursive: true });
  // The compiler leaves a scratch file the size of the binary in its working
  // directory on every successful run, so it is given one outside the tree and
  // every path it is handed is absolute. Basenames are unchanged, which is what
  // `Bun.embeddedFiles` keys on.
  const scratch = mkdtempSync(join(tmpdir(), "sypi-compile-"));
  try {
    for (const target of targets) {
      const out = outfile(target);
      console.log(`binaries: compiling ${target.name}`);
      const inputs = [...ENTRYPOINTS, ...embeddedInputs(target), ...libraryInputs(target)];
      run(
        "bun",
        [
          "build",
          "--compile",
          `--target=${target.triple}`,
          ...inputs.map((input) => resolve(PACKAGE, input)),
          "--outfile",
          join(PACKAGE, out),
        ],
        scratch,
      );
      const abs = join(PACKAGE, out);
      if (!existsSync(abs)) throw new Error(`${out} was not written`);
      console.log(`binaries: wrote ${out} (${(statSync(abs).size / 1e6).toFixed(1)} MB)`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(EMBED_DIR, { recursive: true, force: true });
  }

  // The asset copy puts a package.json beside the binaries, which is where each
  // one reads its version from. The suite resolves the package root from that
  // same file, so it reads dist/ as the package and every asset path gains a
  // second dist/ - the gate cannot run until the tree is back in dev layout.
  console.log(
    "binaries: dist/ is now in release layout - " +
      "npm --prefix packages/coding-agent run clean && npm run build:packages restores it",
  );
}

main();
