/**
 * Put the two loadable libraries a release needs into the vendor tree.
 *
 * `libsqlite3` is compiled here from the published amalgamation rather than
 * taken from the machine: macOS ships a library built without extension
 * support, and a release may not depend on a package manager the user has not
 * installed. Only the macOS targets need it — every other platform links a
 * build that already loads extensions.
 *
 * `vec0` is copied out of whichever platform packages are installed. The one
 * matching this host is always there; the rest need their optional package
 * present before a cross-target release can carry them.
 *
 * The archive is pinned by version and digest, exactly as the search binaries
 * are. No digest means no build: an unverified download is an unreviewed
 * dependency, and this one is compiled into the product.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR = join(ROOT, "packages", "coding-agent", "vendor");
const MANIFEST = join(VENDOR, "manifest.json");
const DOWNLOAD_TIMEOUT_MS = 180_000;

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

function readSource(): SqliteSource {
  const parsed = JSON.parse(readFileSync(MANIFEST, "utf-8")) as {
    libraries?: { sqlite?: SqliteSource };
  };
  const source = parsed.libraries?.sqlite;
  if (source === undefined) throw new Error(`${MANIFEST} has no libraries.sqlite entry`);
  return source;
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

/** Depth-first search for a file; the archive's top directory carries a version. */
function locate(directory: string, fileName: string): string | undefined {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const candidate = join(directory, entry.name);
    if (entry.isDirectory()) {
      const found = locate(candidate, fileName);
      if (found !== undefined) return found;
    } else if (entry.name === fileName) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Compile one target. The install name is set to a loader-relative path because
 * the runtime opens the library by absolute path anyway, and an absolute name
 * baked in here would point at this build machine.
 */
function compile(source: string, target: string, machine: string, into: string): void {
  const output = join(into, `libsqlite3${librarySuffix(target)}`);
  const staged = `${output}.tmp`;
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
  renameSync(staged, output);
  console.log(`vendor: wrote ${target}/libsqlite3${librarySuffix(target)}`);
}

async function buildSqlite(targets: readonly string[], force: boolean): Promise<void> {
  const source = readSource();
  const wanted = targets.filter((target) => target in source.targets);
  const pending = wanted.filter(
    (target) =>
      force || !existsSync(join(VENDOR, "lib", target, `libsqlite3${librarySuffix(target)}`)),
  );
  if (pending.length === 0) {
    if (wanted.length > 0) console.log("vendor: libsqlite3 present for every requested target");
    return;
  }
  if (source.sha256 === "") {
    throw new Error(
      `${MANIFEST}: libraries.sqlite has no pinned sha256 - download ${source.url}, record its digest, then re-run`,
    );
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
    const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (digest !== source.sha256) {
      throw new Error(`the archive digest ${digest} does not match the pinned ${source.sha256}`);
    }
    execFileSync("tar", ["xf", archive, "-C", work], { stdio: "pipe" });
    const amalgamation = locate(work, "sqlite3.c");
    if (amalgamation === undefined) throw new Error("the archive contains no sqlite3.c");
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

await main();
