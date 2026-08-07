/**
 * Put optional extension libraries into the vendor tree.
 *
 * `libsqlite3` is compiled here from the published amalgamation rather than
 * taken from the machine: macOS ships a library built without extension
 * support. Only the macOS targets need it — every other platform links a build
 * that already loads extensions. Its absence never blocks a core release.
 *
 * `vec0` is copied out of whichever platform packages are installed. It serves
 * an optional extension, so its absence never blocks a core release.
 *
 * The archive is pinned by version and digest, exactly as the search binaries
 * are. No digest means no build: an unverified download is an unreviewed
 * dependency, and this one is compiled into the product.
 *
 * External tools: `clang` compiles the amalgamation and `lipo` verifies the
 * universal binary slices, so the macOS targets require the Xcode command
 * line toolchain; `tar` unpacks the pinned archive.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR = join(ROOT, "packages", "coding-agent", "vendor");
const MANIFEST = join(VENDOR, "manifest.json");
const DOWNLOAD_TIMEOUT_MS = 180_000;

const SQLITE_MACHINES = {
  "darwin-arm64": "arm64",
  "darwin-x64": "x86_64",
} as const;

const REQUIRED_SQLITE_SYMBOLS = [
  "sqlite3_enable_load_extension",
  "sqlite3_load_extension",
  "sqlite3_libversion_number",
] as const;

const REQUIRED_COMPILE_OPTIONS = [
  "ENABLE_COLUMN_METADATA",
  "ENABLE_FTS5",
  "ENABLE_RTREE",
  "ENABLE_MATH_FUNCTIONS",
  "THREADSAFE=1",
  "DQS=0",
] as const;

/**
 * Extension loading is on by default in the amalgamation, so the flags here are
 * about matching what a modern application expects rather than enabling it:
 * the two full-text and geometry modules, the maths functions, and a build that
 * refuses double-quoted string literals so a typo'd column name is an error.
 */
const COMPILE_DEFINES = [
  "-DSQLITE_ENABLE_COLUMN_METADATA=1",
  "-DSQLITE_ENABLE_FTS5=1",
  "-DSQLITE_ENABLE_RTREE=1",
  "-DSQLITE_ENABLE_MATH_FUNCTIONS=1",
  "-DSQLITE_THREADSAFE=1",
  "-DSQLITE_DQS=0",
] as const;

interface SqliteSource {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  /** Vendor target name to the compiler's architecture name. */
  readonly targets: Record<string, string>;
}

function sqliteArchiveName(version: string): string | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (match === null) return undefined;
  const [, major, minor, patch] = match;
  if (major === undefined || minor === undefined || patch === undefined) return undefined;
  return `sqlite-amalgamation-${major}${minor.padStart(2, "0")}${patch.padStart(2, "0")}00.zip`;
}

export function readSqliteSource(manifest = MANIFEST): SqliteSource {
  const parsed = JSON.parse(readFileSync(manifest, "utf-8")) as {
    libraries?: { sqlite?: SqliteSource };
  };
  const source = parsed.libraries?.sqlite;
  if (source === undefined) throw new Error(`${manifest} has no libraries.sqlite entry`);
  const archiveName = sqliteArchiveName(source.version);
  let url: URL;
  try {
    url = new URL(source.url);
  } catch {
    throw new Error(`${manifest}: libraries.sqlite.url must be an absolute HTTPS URL`);
  }
  if (
    url.protocol !== "https:" ||
    archiveName === undefined ||
    basename(url.pathname) !== archiveName
  ) {
    throw new Error(
      `${manifest}: libraries.sqlite version and HTTPS amalgamation URL do not agree`,
    );
  }
  if (!/^[0-9a-f]{64}$/u.test(source.sha256)) {
    throw new Error(`${manifest}: libraries.sqlite.sha256 must be 64 lowercase hex characters`);
  }
  const targets = Object.entries(source.targets).toSorted(([left], [right]) =>
    left.localeCompare(right),
  );
  const expected = Object.entries(SQLITE_MACHINES).toSorted(([left], [right]) =>
    left.localeCompare(right),
  );
  if (
    targets.length !== expected.length ||
    targets.some(([target, machine], index) => {
      const pair = expected[index];
      return pair === undefined || target !== pair[0] || machine !== pair[1];
    })
  ) {
    throw new Error(
      `${manifest}: libraries.sqlite.targets must be the two supported macOS targets`,
    );
  }
  return source;
}

export function verifySqliteArchive(source: SqliteSource, archive: string): void {
  const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (digest !== source.sha256) {
    throw new Error(`the archive digest ${digest} does not match the pinned ${source.sha256}`);
  }
}

function librarySuffix(target: string): string {
  if (target.startsWith("darwin-")) return ".dylib";
  return target.startsWith("win32-") ? ".dll" : ".so";
}

function targetDir(target: string): string {
  const dir = join(VENDOR, "lib", target);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function download(url: string, destination: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} responded ${response.status}`);
  writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
}

/**
 * Compile one target. The install name is set to a loader-relative path because
 * the runtime opens the library by absolute path anyway, and an absolute name
 * baked in here would point at this build machine.
 */
function compile(source: string, target: string, machine: string, into: string): void {
  const output = join(into, `libsqlite3${librarySuffix(target)}`);
  const staged = `${output}.tmp`;
  try {
    execFileSync(
      "clang",
      [
        "-arch",
        machine,
        "-O2",
        "-fPIC",
        "-dynamiclib",
        ...COMPILE_DEFINES,
        "-install_name",
        "@rpath/libsqlite3.dylib",
        source,
        "-o",
        staged,
      ],
      { stdio: "inherit" },
    );
    verifyLibrary(staged, target, machine);
    renameSync(staged, output);
  } finally {
    rmSync(staged, { force: true });
  }
  console.log(`vendor: wrote ${target}/libsqlite3${librarySuffix(target)}`);
}

function commandOutput(command: string, args: readonly string[]): string {
  return execFileSync(command, [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** Refuse an artifact with wrong architecture, features, symbols, or host-only linkage. */
function verifyLibrary(output: string, target: string, machine: string): void {
  execFileSync("lipo", [output, "-verify_arch", machine], { stdio: "pipe" });

  const symbols = commandOutput("nm", ["-gU", output]);
  const missingSymbols = REQUIRED_SQLITE_SYMBOLS.filter(
    (symbol) => !symbols.includes(`_${symbol}`),
  );
  if (missingSymbols.length > 0) {
    throw new Error(`${target} libsqlite3 lacks symbols: ${missingSymbols.join(", ")}`);
  }

  const strings = commandOutput("strings", [output]);
  const missingOptions = REQUIRED_COMPILE_OPTIONS.filter((option) => !strings.includes(option));
  if (missingOptions.length > 0 || strings.includes("OMIT_LOAD_EXTENSION")) {
    throw new Error(
      `${target} libsqlite3 compile options are wrong: missing ${missingOptions.join(", ") || "none"}`,
    );
  }

  const installNames = commandOutput("otool", ["-D", output]);
  if (!installNames.split("\n").some((line) => line.trim() === "@rpath/libsqlite3.dylib")) {
    throw new Error(`${target} libsqlite3 has an unexpected install name`);
  }
  const dependencies = commandOutput("otool", ["-L", output]);
  const allowedDependencies = new Set(["@rpath/libsqlite3.dylib", "/usr/lib/libSystem.B.dylib"]);
  const unexpectedDependencies = dependencies
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" ")[0])
    .filter((dependency): dependency is string =>
      dependency === undefined || dependency === "" ? false : !allowedDependencies.has(dependency),
    );
  if (unexpectedDependencies.length > 0) {
    throw new Error(
      `${target} libsqlite3 links build-host libraries: ${unexpectedDependencies.join(", ")}`,
    );
  }
}

/**
 * Whether a library already in the vendor tree is one this build would accept.
 * Existence alone says nothing — a library compiled by an older manifest, or a
 * corrupt one, would otherwise be shipped unread — so the same architecture,
 * symbol, compile-option, and linkage checks a fresh build passes are re-run
 * here. They drive macOS binary tools, so on any other host the file cannot be
 * re-checked; a release is built on macOS, which is where the check counts.
 */
function verifiedPresent(target: string, machine: string | undefined): boolean {
  const output = join(VENDOR, "lib", target, `libsqlite3${librarySuffix(target)}`);
  if (!existsSync(output)) return false;
  if (machine === undefined || platform() !== "darwin") return true;
  try {
    verifyLibrary(output, target, machine);
    return true;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    console.log(`vendor: ${target}/libsqlite3 fails verification, rebuilding - ${detail}`);
    return false;
  }
}

async function buildSqlite(targets: readonly string[], force: boolean): Promise<void> {
  const source = readSqliteSource();
  const wanted = targets.filter((target) => target in source.targets);
  const pending = wanted.filter(
    (target) => force || !verifiedPresent(target, source.targets[target]),
  );
  if (pending.length === 0) {
    if (wanted.length > 0) console.log("vendor: libsqlite3 present for every requested target");
    return;
  }
  if (platform() !== "darwin") {
    throw new Error(
      `libsqlite3 is built for macOS targets and needs a macOS host, not ${platform()}`,
    );
  }

  const work = mkdtempSync(join(tmpdir(), "vendor-sqlite-"));
  try {
    const archive = join(work, "sqlite-amalgamation.zip");
    console.log(`vendor: downloading the sqlite ${source.version} amalgamation`);
    await download(source.url, archive);
    verifySqliteArchive(source, archive);
    execFileSync("tar", ["xf", archive, "-C", work], { stdio: "pipe" });
    const archiveRoot = join(work, basename(new URL(source.url).pathname, ".zip"));
    const amalgamation = join(archiveRoot, "sqlite3.c");
    if (!existsSync(amalgamation) || !existsSync(join(archiveRoot, "sqlite3.h"))) {
      throw new Error("the archive does not have the expected amalgamation layout");
    }
    for (const target of pending) {
      const machine = source.targets[target];
      if (machine === undefined) continue;
      console.log(`vendor: compiling libsqlite3 for ${target}`);
      compile(amalgamation, target, machine, targetDir(target));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** `sqlite-vec` names its platform packages with the OS spelled out for Windows. */
function vecPackage(target: string): string {
  const [os, machine] = target.split("-");
  return `sqlite-vec-${os === "win32" ? "windows" : String(os)}-${String(machine)}`;
}

function copyVec(targets: readonly string[], force: boolean): void {
  for (const target of targets) {
    const suffix = librarySuffix(target);
    const output = join(VENDOR, "lib", target, `vec0${suffix}`);
    if (existsSync(output) && !force) {
      console.log(`vendor: ${target}/vec0${suffix} present`);
      continue;
    }
    const from = join(ROOT, "node_modules", vecPackage(target), `vec0${suffix}`);
    if (!existsSync(from)) {
      console.log(
        `vendor: ${vecPackage(target)} is not installed - ${target} will search notes in memory`,
      );
      continue;
    }
    mkdirSync(targetDir(target), { recursive: true });
    copyFileSync(from, output);
    console.log(`vendor: wrote ${target}/vec0${suffix}`);
  }
}

const ALL_TARGETS = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
] as const;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // Before the target parse: `--verify`'s archive path is a bare argument, so
  // leaving it in the list makes it an unknown build target instead.
  const verify = argv.indexOf("--verify");
  if (verify !== -1) {
    const archive = argv[verify + 1];
    if (archive === undefined || archive.startsWith("--")) {
      throw new Error("--verify requires a local SQLite amalgamation archive path");
    }
    verifySqliteArchive(readSqliteSource(), resolve(archive));
    console.log("vendor: sqlite manifest and archive verified");
    return;
  }

  const force = argv.includes("--force");
  const named = argv.filter((value) => !value.startsWith("--"));
  const targets = argv.includes("--all")
    ? [...ALL_TARGETS]
    : named.length > 0
      ? named
      : [`${platform()}-${arch()}`];

  const unknown = targets.filter((target) => !ALL_TARGETS.includes(target as never));
  if (unknown.length > 0) {
    throw new Error(
      `unknown target(s) ${unknown.join(", ")} - known targets are ${ALL_TARGETS.join(", ")}`,
    );
  }
  copyVec(targets, force);
  await buildSqlite(targets, force);
}

if (import.meta.main) await main();
