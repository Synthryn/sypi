/**
 * Explicit machine acceptance for every native dependency, on three runtime paths:
 * this process (Node), Bun from source, and a Bun binary compiled with
 * `bun build --compile` and executed from a directory that has no
 * `node_modules`. The last one is the only one that answers what a downloaded
 * release can do; the first two answer what a checkout can do.
 *
 * A probe result of `failed` is a regression and fails the suite. A result of
 * `degraded` is the host declining to supply something — no keychain to unlock
 * on a headless runner, no pty in a sandbox — and is allowed, because the
 * declared fallback covers it.
 *
 * The Bun legs are skipped when Bun is not installed, so a Node-only checkout
 * still runs the suite; CI installs Bun so the legs are real there.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  degradationNotice,
  NATIVE_DEPENDENCIES,
  probeNative,
  type NativeProbe,
} from "../packages/coding-agent/src/core/natives.ts";
import { ensurePtyHelperExecutable } from "./bench/harness/pty-helper.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = join(ROOT, "tooling", "natives", "probe.ts");
const TARGET = `${platform()}-${arch()}`;

ensurePtyHelperExecutable();

/**
 * Gaps measured on the compiled binary that no code here can close, recorded so
 * a fixed one is forced back through this list rather than quietly passing. Key
 * is the probe id; the pattern must match the failure's own detail, so a
 * dependency failing for a *different* reason still fails the suite.
 *
 * Both are limits of `bun build --compile` rather than of one platform, and
 * both were measured with the same shapes on darwin-arm64, linux-arm64 and
 * linux-x64, so they are recorded for every POSIX target. Windows records
 * nothing: node-pty degrades there by design rather than failing, and no
 * compiled leg has ever run on it to say what onnxruntime does.
 */
const COMPILED_BINARY_GAPS: Readonly<Record<string, RegExp>> =
  platform() === "win32"
    ? {}
    : {
        // Bun embeds the addon but not the shared library it links against.
        onnxruntime: /libonnxruntime|dlopen|dynamic library|cannot open shared object/iu,
        // The loader computes the addon path, so the bundler cannot see it.
        "node-pty": /failed to load native module|cannot find module/iu,
      };

const BUN_SOURCE_GAPS: Readonly<Record<string, RegExp>> = {
  "node-pty": /^read ""$/u,
};

function bunAvailable(): boolean {
  const probe = spawnSync("bun", ["--version"], { encoding: "utf8" });
  return probe.status === 0;
}

const HAS_BUN = bunAvailable();

describe("native acceptance prerequisites", () => {
  it("has Bun on PATH", () => {
    expect(HAS_BUN, "install Bun before running native acceptance").toBe(true);
  });
});

interface Report {
  readonly runtime: string;
  readonly runtimeVersion: string;
  readonly compiled: boolean;
  readonly target: string;
  readonly probes: readonly NativeProbe[];
}

function runReport(command: string, args: readonly string[], cwd: string): Report {
  // A throwaway state root, because a compiled binary extracts its embedded
  // libraries into one and no test may write into the developer's own state.
  const home = mkdtempSync(join(tmpdir(), "sypi-natives-home-"));
  const run = spawnSync(command, [...args], {
    cwd,
    encoding: "utf8",
    timeout: 180_000,
    // The probes must not be told to skip the platform credential store here:
    // this is the one path in the suite that exercises it for real.
    env: { ...process.env, SYPI_CREDENTIAL_STORE: "", SYPI_CODING_AGENT_DIR: home },
  });
  rmSync(home, { recursive: true, force: true });
  if (run.stdout === null || run.stdout.trim() === "") {
    throw new Error(`${command} produced no report: ${run.stderr ?? "(no stderr)"}`);
  }
  return JSON.parse(run.stdout) as Report;
}

/** Assert a whole report, allowing only the gaps recorded for that path. */
function expectReport(report: Report, gaps: Readonly<Record<string, RegExp>>): void {
  const seen = new Set<string>();
  for (const probe of report.probes) {
    const gap = probe.status === "failed" ? gaps[probe.id] : undefined;
    if (gap !== undefined) seen.add(probe.id);
    // A probe with a recorded gap must state it; every other probe must not fail.
    const subject = gap === undefined ? probe.status : (probe.detail ?? "");
    const message =
      gap === undefined
        ? `${probe.id} must not fail: ${probe.detail ?? ""}`
        : `${probe.id} must state its recorded gap`;
    expect(subject, message).toMatch(gap ?? /^(ok|degraded)$/u);
  }
  // A gap that no longer reproduces has been fixed; delete its entry so the
  // list never outlives the problem it records.
  for (const id of Object.keys(gaps)) {
    expect(seen.has(id), `${id} no longer fails - remove it from the recorded gaps`).toBe(true);
  }
}

describe("native dependencies, this process", () => {
  it.each(NATIVE_DEPENDENCIES.map((dependency) => dependency.id))(
    "%s does its job, or degrades with a reason",
    async (id) => {
      const probe = await probeNative(id);
      expect(probe.exercised.length).toBeGreaterThan(0);
      if (probe.status === "failed") throw new Error(`${id} failed: ${probe.detail ?? ""}`);
      if (probe.status !== "degraded") return;
      expect(probe.detail ?? "", `${id} must say why it degraded`).not.toBe("");
      expect(degradationNotice(probe)).toMatch(/^natives: .+ - .+[^.]$/u);
    },
    120_000,
  );

  it("has no notice to give when everything worked", () => {
    expect(degradationNotice({ id: "keyring", status: "ok", exercised: "x" })).toBeUndefined();
  });
});

describe.skipIf(!HAS_BUN)("native dependencies under Bun", () => {
  it("works from the source path", () => {
    const report = runReport("bun", [ENTRY], ROOT);
    expect(report.runtime).toBe("bun");
    expectReport(report, BUN_SOURCE_GAPS);
  }, 180_000);
});

const LIB_SUFFIX = platform() === "darwin" ? ".dylib" : platform() === "win32" ? ".dll" : ".so";
const VENDOR_LIB = join(ROOT, "packages", "coding-agent", "vendor", "lib", TARGET);

/**
 * The loadable libraries a release embeds, staged under the names the runtime
 * looks them up by. Absent from a plain checkout, which is the point: the probe
 * then reports the capability the release would have added.
 */
function vendoredLibraryInputs(stage: string): string[] {
  const inputs: string[] = [];
  for (const library of ["libsqlite3", "vec0"] as const) {
    const from = join(VENDOR_LIB, library + LIB_SUFFIX);
    if (!existsSync(from)) continue;
    const staged = join(stage, `${library}-${TARGET}${LIB_SUFFIX}`);
    copyFileSync(from, staged);
    inputs.push(staged);
  }
  return inputs;
}

describe.skipIf(!HAS_BUN)("native dependencies in the compiled binary", () => {
  let workspace: string;
  let binary: string;
  let embedded: readonly string[];

  beforeAll(() => {
    // Compiled into a directory of its own with nothing else in it: a release
    // binary has no checkout beside it, and a probe run from the repository
    // root would silently borrow one.
    workspace = mkdtempSync(join(tmpdir(), "sypi-natives-"));
    binary = join(workspace, "natives-probe");
    const stage = mkdtempSync(join(tmpdir(), "sypi-natives-stage-"));
    embedded = vendoredLibraryInputs(stage);
    try {
      // Every input is absolute, so the compiler runs outside the repository:
      // it drops a multi-hundred-megabyte scratch file in its working directory
      // on each successful run, and that must never be this tree.
      execFileSync(
        "bun",
        ["build", "--compile", "--external=cpu-features", ENTRY, ...embedded, "--outfile", binary],
        {
          cwd: stage,
          stdio: "pipe",
          timeout: 300_000,
        },
      );
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }, 300_000);

  afterAll(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("compiles", () => {
    expect(existsSync(binary)).toBe(true);
  });

  it("runs every probe with no checkout beside it", () => {
    const report = runReport(binary, [], workspace);
    expect(report.runtime).toBe("bun");
    expect(report.compiled).toBe(true);
    expectReport(report, COMPILED_BINARY_GAPS);

    // The whole point of vendoring. macOS can only load extensions once the
    // vanilla library is embedded; every other platform links a build that
    // already can, so its answer must not depend on the vendor tree at all.
    const carriesSqlite = embedded.some((path) => path.includes("libsqlite3"));
    const expected = platform() !== "darwin" || carriesSqlite ? "extensions on" : "extensions off";
    expect(report.probes.find((probe) => probe.id === "sqlite")?.detail).toContain(expected);
  }, 180_000);
});
