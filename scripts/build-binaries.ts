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
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = join(ROOT, "packages", "coding-agent");

/** Bundled entrypoints the host build leaves in `dist/`, compiled into each binary. */
const ENTRYPOINTS = ["./dist/bun/cli.js", "./src/utils/image-resize-worker.ts"] as const;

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

  for (const target of targets) {
    const out = outfile(target);
    console.log(`binaries: compiling ${target.name}`);
    run(
      "bun",
      ["build", "--compile", `--target=${target.triple}`, ...ENTRYPOINTS, "--outfile", out],
      PACKAGE,
    );
    const abs = join(PACKAGE, out);
    if (!existsSync(abs)) throw new Error(`${out} was not written`);
    console.log(`binaries: wrote ${out} (${(statSync(abs).size / 1e6).toFixed(1)} MB)`);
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
