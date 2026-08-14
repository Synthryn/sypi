/**
 * CLI smoke test for the compiled binary: it is named after this product, it
 * starts, and it completes a session end to end against the local mock model.
 *
 * Only the binary for THIS platform can be executed here: the other four
 * targets `npm run build:binaries` emits are cross-compiled and unrunnable on
 * a single machine, so this proves the shape of one and the naming of all.
 * Skipped entirely when nothing has been compiled, since the gate does not
 * build binaries.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertCompiledBinaryManifest } from "../tooling/release/compiled-binary-manifest.ts";
import { PUBLISHED_PACKAGES } from "../tooling/release/published-packages.ts";
import { TerminalSession } from "./bench/harness/driver.ts";
import { mockModels, seedAgentDir, type AgentEnv } from "./bench/harness/fixtures.ts";
import { startMockModel, type MockModel } from "./bench/harness/mock-model.ts";
import { ensurePtyHelperExecutable } from "./bench/harness/pty-helper.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages", "coding-agent", "dist");
const REPORT_EXTENSION = join(ROOT, "packages", "extensions", "core", "sypi-report", "index.js");
const ESC = String.fromCharCode(27);
const PACKAGE_VERSION = (
  JSON.parse(readFileSync(join(ROOT, "packages", "coding-agent", "package.json"), "utf8")) as {
    version: string;
  }
).version;
const THIRD_PARTY_NOTICES = readFileSync(join(ROOT, "THIRD-PARTY-NOTICES"), "utf8");
/** Release CI must smoke the release artifact for this runner, never a stale host build. */
const RELEASE_SMOKE = process.env["SYPI_RELEASE_SMOKE"] === "1";
const HOST_RELEASE_BINARY = join(
  DIST,
  `sypi-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`,
);

/** What `build:binary` emits for a developer, named without a platform triple. */
const HOST_BUILD_BINARY = join(DIST, process.platform === "win32" ? "sypi.exe" : "sypi");

/** The host build's binary, and the release binary for this same platform. */
const CANDIDATES = [HOST_BUILD_BINARY, HOST_RELEASE_BINARY];

const BINARIES = RELEASE_SMOKE
  ? [HOST_RELEASE_BINARY]
  : CANDIDATES.filter((path) => existsSync(path));

function hasAnsiForeground(bytes: string): boolean {
  for (const sequence of bytes.split(`${ESC}[`).slice(1)) {
    const end = sequence.indexOf("m");
    if (end < 0) continue;
    const parameters = sequence
      .slice(0, end)
      .split(";")
      .map((value) => Number(value));
    if (
      parameters.some((value) => (value >= 30 && value <= 37) || (value >= 90 && value <= 97)) ||
      (parameters[0] === 38 && (parameters[1] === 2 || parameters[1] === 5))
    ) {
      return true;
    }
  }
  return false;
}

interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Drive one headless session to completion. Async on purpose: the mock model
 * serves from this process, so a blocking spawn would deadlock the request the
 * child makes against it.
 */
interface SessionOptions {
  /** Replaces the inherited PATH, to prove what the binary can do without one. */
  readonly path?: string;
  /** Tool allowlist; the default session enables neither find nor grep. */
  readonly tools?: string;
  /** Use HOME's default product state root instead of an explicit override. */
  readonly home?: string;
}

interface FirstRunSession {
  readonly home: string;
  readonly terminal: TerminalSession;
}

interface PackedNpmArtifact {
  readonly root: string;
  readonly cli: string;
}

// The installed package tree is read-only across scenarios; each scenario
// owns its runtime state and is removed by its own test.
let sharedNpmArtifact: PackedNpmArtifact | undefined;

function packPackageArchive(npm: string, packageDir: string, destination: string): string {
  const packed = spawnSync(npm, ["pack", "--json", "--pack-destination", destination], {
    cwd: packageDir,
    encoding: "utf8",
    env: { ...process.env, npm_config_cache: join(destination, "npm-cache") },
    // Generous on purpose: the gate runs the root and coding-agent suites in
    // parallel, and npm is CPU-starved while those workers pack the same cache.
    timeout: 180_000,
  });
  if (packed.status !== 0) throw new Error(`npm pack failed: ${packed.stderr.trim()}`);
  const report: unknown = JSON.parse(packed.stdout);
  if (!Array.isArray(report) || report.length !== 1)
    throw new Error("npm pack did not report one artifact");
  const entry = report[0];
  if (
    typeof entry !== "object" ||
    entry === null ||
    !("filename" in entry) ||
    typeof entry.filename !== "string"
  ) {
    throw new Error("npm pack reported an invalid artifact");
  }
  return join(destination, entry.filename);
}

function extractPackageArchive(archive: string, destination: string): string {
  mkdirSync(destination, { recursive: true });
  const extracted = spawnSync("tar", ["-xzf", archive, "-C", destination], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (extracted.status !== 0)
    throw new Error(`npm archive extraction failed: ${extracted.stderr.trim()}`);
  return join(destination, "package");
}

function session(
  binary: string,
  env: AgentEnv,
  prompt: string,
  options: SessionOptions = {},
): Promise<Run> {
  const args = ["-p", "--model", "mock/mock-model", "--no-session"];
  if (options.tools !== undefined) args.push("--tools", options.tools);
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") childEnv[key] = value;
  }
  if (options.path !== undefined) childEnv["PATH"] = options.path;
  if (options.home === undefined) childEnv["SYPI_CODING_AGENT_DIR"] = env.agentDir;
  else {
    childEnv["HOME"] = options.home;
    delete childEnv["SYPI_CODING_AGENT_DIR"];
  }
  childEnv["SYPI_OFFLINE"] = "1";
  const child = spawn(binary, [...args, prompt], {
    cwd: env.projectDir,
    env: childEnv,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  // Print mode builds its prompt only once stdin reaches EOF.
  child.stdin.end();
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function interactiveSession(
  binary: string,
  env: AgentEnv,
  extraEnv: Record<string, string> = {},
  extraArgs: readonly string[] = [],
): Promise<TerminalSession> {
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") childEnv[key] = value;
  }
  childEnv["SYPI_CODING_AGENT_DIR"] = env.agentDir;
  childEnv["SYPI_OFFLINE"] = "1";
  childEnv["TERM"] = "xterm-256color";
  delete childEnv["COLORTERM"];
  delete childEnv["NO_COLOR"];
  Object.assign(childEnv, extraEnv);
  const binaryArgs = ["--model", "mock/mock-model", "--no-session", ...extraArgs];
  const command = process.platform === "win32" ? binary : "/bin/sh";
  const args =
    process.platform === "win32" ? binaryArgs : ["-c", 'exec "$@"', "sypi", binary, ...binaryArgs];
  return TerminalSession.start({
    command,
    args,
    cwd: env.projectDir,
    env: childEnv,
    spawnTimeoutMs: 25_000,
  });
}

/** Start a compiled artifact with no state directory or override. */
async function firstRunSession(
  commandPath: string,
  commandArgs: readonly string[],
): Promise<FirstRunSession> {
  const home = mkdtempSync(join(tmpdir(), "sypi-first-run-home-"));
  const projectDir = join(home, "project");
  mkdirSync(projectDir, { recursive: true });
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") childEnv[key] = value;
  }
  childEnv["HOME"] = home;
  childEnv["SYPI_EXPERIMENTAL"] = "1";
  childEnv["SYPI_OFFLINE"] = "1";
  childEnv["TERM"] = "xterm-256color";
  delete childEnv["SYPI_CODING_AGENT_DIR"];
  const command = process.platform === "win32" ? commandPath : "/bin/sh";
  const args =
    process.platform === "win32"
      ? commandArgs
      : ["-c", 'exec "$@"', "sypi", commandPath, ...commandArgs];
  try {
    const terminal = await TerminalSession.start({
      command,
      args,
      cwd: projectDir,
      env: childEnv,
      spawnTimeoutMs: 25_000,
    });
    return { home, terminal };
  } catch (error: unknown) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

function packNpmArtifact(): PackedNpmArtifact {
  if (sharedNpmArtifact !== undefined) return sharedNpmArtifact;

  const root = mkdtempSync(join(tmpdir(), "sypi-npm-artifact-"));
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  try {
    const archive = packPackageArchive(npm, join(ROOT, "packages", "coding-agent"), root);
    const packageRoot = extractPackageArchive(archive, join(root, "packed"));
    symlinkSync(
      join(ROOT, "node_modules"),
      join(packageRoot, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const cli = join(packageRoot, "dist", "cli.js");
    if (!existsSync(cli)) throw new Error("packed npm artifact is missing its CLI");
    sharedNpmArtifact = { root, cli };
    return sharedNpmArtifact;
  } catch (error: unknown) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

const PACKED_CONSUMER_NAMES = new Set([
  "@synthryn/sypi-ai",
  "@synthryn/sypi-agent-core",
  "@synthryn/sypi-storage-sqlite-node",
  "@synthryn/sypi-tui",
  "@synthryn/sypi-coding-agent",
]);

/** Install tarballs into a consumer so a workspace link cannot hide a missing payload. */
function installPackedConsumer(): PackedNpmArtifact {
  const root = mkdtempSync(join(tmpdir(), "sypi-packed-consumer-"));
  const archiveDir = join(root, "archives");
  const consumer = join(root, "consumer");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  try {
    mkdirSync(archiveDir);
    mkdirSync(consumer);
    const dependencies: Record<string, string> = {};
    for (const pkg of PUBLISHED_PACKAGES) {
      if (!PACKED_CONSUMER_NAMES.has(pkg.name)) continue;
      dependencies[pkg.name] = packPackageArchive(npm, join(ROOT, pkg.path), archiveDir);
    }
    writeFileSync(
      join(consumer, "package.json"),
      `${JSON.stringify({ name: "sypi-packed-consumer", private: true, dependencies })}\n`,
    );
    const installed = spawnSync(
      npm,
      [
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--omit=optional",
        "--package-lock=false",
      ],
      {
        cwd: consumer,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: join(root, "npm-cache") },
        timeout: 180_000,
      },
    );
    if (installed.status !== 0) {
      throw new Error(`packed consumer install failed: ${installed.stderr.trim()}`);
    }
    const cli = join(consumer, "node_modules", "@synthryn", "sypi-coding-agent", "dist", "cli.js");
    if (!existsSync(cli)) throw new Error("packed consumer is missing its CLI");
    return { root, cli };
  } catch (error: unknown) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

afterAll(() => {
  if (sharedNpmArtifact !== undefined) {
    rmSync(sharedNpmArtifact.root, { recursive: true, force: true });
    sharedNpmArtifact = undefined;
  }
});

async function waitForSettings(path: string, timeoutMs = 25_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (Date.now() > deadline)
      throw new Error(`settings artifact not written within ${timeoutMs}ms: ${path}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * The session under test is still running while its state is read, so an entry
 * listed a moment ago may already be gone: `updateAtomicStateObject` holds a
 * lock directory beside each state file for the length of one write, and an
 * atomic write renames a temporary away. A vanished entry carries no path, so
 * ENOENT alone is skipped; every other error still fails the walk.
 */
function ifPresent<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** First-run state must never retain a path back to the source checkout. */
function expectNoCheckoutPath(stateRoot: string): void {
  const texts: string[] = [];
  const visit = (directory: string): void => {
    for (const name of ifPresent(() => readdirSync(directory)) ?? []) {
      const path = join(directory, name);
      const entry = ifPresent(() => statSync(path));
      if (entry === undefined) continue;
      if (entry.isDirectory()) visit(path);
      else {
        const text = ifPresent(() => readFileSync(path, "utf8"));
        if (text !== undefined) texts.push(text);
      }
    }
  };
  if (existsSync(stateRoot)) visit(stateRoot);
  if (texts.join("\n").includes(ROOT)) throw new Error(`state retained checkout path ${ROOT}`);
}

describe("first-run state inspection", () => {
  it("survives a vanished entry and still catches a retained checkout path", () => {
    const stateRoot = mkdtempSync(join(tmpdir(), "sypi-state-walk-"));
    try {
      // A dangling link fails statSync with the ENOENT a released lock gives,
      // without racing a live session to produce it.
      symlinkSync(join(stateRoot, "released"), join(stateRoot, "state.json.lock"));
      writeFileSync(join(stateRoot, "settings.json"), "{}\n", "utf8");
      expect(() => expectNoCheckoutPath(stateRoot)).not.toThrow();

      writeFileSync(join(stateRoot, "settings.json"), JSON.stringify({ cwd: ROOT }), "utf8");
      expect(() => expectNoCheckoutPath(stateRoot)).toThrow(`state retained checkout path ${ROOT}`);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});

const NO_BINARY_TO_SMOKE = !RELEASE_SMOKE && BINARIES.length === 0;

describe.skipIf(NO_BINARY_TO_SMOKE)("compiled binary", { timeout: 180_000 }, () => {
  it.skipIf(!RELEASE_SMOKE)("matches the release artifact manifest before functional smoke", () => {
    expect(() => assertCompiledBinaryManifest(DIST, PACKAGE_VERSION)).not.toThrow();
  });

  let mock: MockModel;
  let env: AgentEnv;

  beforeAll(async () => {
    mock = await startMockModel(() => ({ text: "smoke-ok", stopReason: "end_turn" }));
    env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
  });

  afterAll(async () => {
    env.cleanup();
    await mock.close();
  });

  it.skipIf(!RELEASE_SMOKE)("requires this runner's release binary", () => {
    expect(existsSync(HOST_RELEASE_BINARY)).toBe(true);
    expect(BINARIES).toEqual([HOST_RELEASE_BINARY]);
  });

  it("is not named after the tree it was forked from", () => {
    // The half-rename this guards: a build that succeeds under the old name.
    expect(existsSync(join(DIST, "pi"))).toBe(false);
    for (const binary of BINARIES) expect(binary).toContain("sypi");
  });

  it.each(BINARIES)("%s reports its version", (binary) => {
    const probe = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 60_000 });
    expect(probe.status).toBe(0);
    expect(probe.stdout.trim()).toBe(PACKAGE_VERSION);
  });

  it.skipIf(process.platform !== "darwin").each(BINARIES)(
    "%s has a valid macOS signature",
    (binary) => {
      const probe = spawnSync("codesign", ["--verify", "--deep", "--strict", binary], {
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(probe.status).toBe(0);
    },
  );

  it.each(BINARIES)("%s completes a session", async (binary) => {
    const run = await session(binary, env, "say something");
    expect(run.stderr).not.toMatch(/not found|cannot execute/iu);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("smoke-ok");
  });

  it.each(BINARIES)("%s runs with no files beside it", async (binary) => {
    const installDir = mkdtempSync(join(tmpdir(), "sypi-installed-"));
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    try {
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      const probe = spawnSync(installed, ["--version"], { encoding: "utf8", timeout: 60_000 });
      expect(probe.status).toBe(0);
      expect(probe.stdout.trim()).toBe(PACKAGE_VERSION);

      const run = await session(installed, env, "say something");
      expect(run.stderr).not.toMatch(/ENOENT|not found|cannot execute/iu);
      expect(run.code).toBe(0);
      expect(run.stdout).toContain("smoke-ok");
    } finally {
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)("%s keeps copied metadata paths SyPi-only and stateless", (binary) => {
    const installDir = mkdtempSync(join(tmpdir(), "sypi-metadata-"));
    const installedName = process.platform === "win32" ? "sypi.exe" : "sypi";
    const installed = join(installDir, installedName);
    try {
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      const metadataEnv: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: installDir,
        USERPROFILE: installDir,
      };
      delete metadataEnv["SYPI_CODING_AGENT_DIR"];
      delete metadataEnv["PI_CODING_AGENT_DIR"];

      for (const argument of ["--help", "--version"]) {
        const metadata = spawnSync(installed, [argument], {
          encoding: "utf8",
          timeout: 60_000,
          env: metadataEnv,
        });
        expect(metadata.status).toBe(0);
        expect(`${metadata.stdout}\n${metadata.stderr}`).not.toContain(".pi");
      }
      expect(readdirSync(installDir)).toEqual([installedName]);
    } finally {
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)("%s ignores a legacy state tree under a clean HOME", async (binary) => {
    const seeded = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    const home = mkdtempSync(join(tmpdir(), "sypi-clean-home-"));
    const agentDir = join(home, ".sypi");
    renameSync(seeded.agentDir, agentDir);
    const defaultEnv: AgentEnv = {
      agentDir,
      projectDir: seeded.projectDir,
      cleanup: () => seeded.cleanup(),
    };
    const legacyDir = join(home, ".pi");
    const sentinel = join(legacyDir, "sentinel.txt");
    const installDir = mkdtempSync(join(tmpdir(), "sypi-clean-home-install-"));
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    try {
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(sentinel, "legacy state must remain untouched", "utf8");
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);

      const run = await session(installed, defaultEnv, "say something", { home });

      expect(run.code).toBe(0);
      expect(run.stdout).toContain("smoke-ok");
      expect(readFileSync(sentinel, "utf8")).toBe("legacy state must remain untouched");
      expect(readdirSync(legacyDir)).toEqual(["sentinel.txt"]);
      expect(existsSync(join(agentDir, "models.json"))).toBe(true);
    } finally {
      seeded.cleanup();
      rmSync(home, { recursive: true, force: true });
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)("%s carries third-party notices with no files beside it", (binary) => {
    const installDir = mkdtempSync(join(tmpdir(), "sypi-notices-"));
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    try {
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      const probe = spawnSync(installed, ["--third-party-notices"], {
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(probe.status).toBe(0);
      expect(probe.stdout).toBe(THIRD_PARTY_NOTICES);
    } finally {
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)("%s loads an external package through the public extension API", (binary) => {
    const root = mkdtempSync(join(tmpdir(), "sypi-external-sdk-"));
    const installDir = join(root, "install");
    const packageDir = join(root, "external-package");
    const projectDir = join(root, "project");
    const stateDir = join(root, "state");
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    const entry = join(packageDir, "index.js");
    try {
      mkdirSync(installDir);
      mkdirSync(packageDir);
      mkdirSync(projectDir);
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      writeFileSync(
        join(packageDir, "package.json"),
        `${JSON.stringify({
          name: "external-sdk-proof",
          private: true,
          type: "module",
          sypi: { extensionApi: ">=0.4 <0.5", extensions: ["index.js"] },
        })}\n`,
        "utf8",
      );
      writeFileSync(
        entry,
        [
          'import { EXTENSION_API_VERSION } from "@synthryn/sypi-coding-agent/extension-api";',
          "export default function (api) {",
          '  api.registerFlag("external-sdk-proof", {',
          "    description: `public-sdk-${EXTENSION_API_VERSION}`,",
          '    type: "boolean",',
          "  });",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );

      const probe = spawnSync(installed, ["--extension", entry, "--help", "load-proof"], {
        cwd: projectDir,
        encoding: "utf8",
        timeout: 60_000,
        env: {
          HOME: root,
          PATH: process.env["PATH"],
          SYPI_CODING_AGENT_DIR: stateDir,
          SYPI_OFFLINE: "1",
        },
      });

      expect(probe.status).toBe(0);
      expect(probe.stderr).toBe("");
      expect(probe.stdout).toContain("--external-sdk-proof");
      expect(probe.stdout).toContain("public-sdk-0.4");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)(
    "%s loads the structured report workspace from its source entrypoint",
    (binary) => {
      const root = mkdtempSync(join(tmpdir(), "sypi-report-extension-"));
      try {
        const runtime = spawnSync(binary, ["--extension", REPORT_EXTENSION, "--help"], {
          cwd: root,
          encoding: "utf8",
          timeout: 60_000,
          env: {
            ...process.env,
            HOME: root,
            SYPI_CODING_AGENT_DIR: join(root, "state"),
            SYPI_OFFLINE: "1",
          },
        });
        expect(runtime.status, runtime.stderr).toBe(0);
        expect(runtime.stderr).not.toContain("Failed to load extension");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each(BINARIES)(
    "%s renders the report workspace across its terminal width and color matrix",
    async (binary) => {
      let terminal: TerminalSession | undefined;
      try {
        terminal = await interactiveSession(binary, env, { COLORTERM: "truecolor" }, [
          "--extension",
          REPORT_EXTENSION,
        ]);
        await terminal.waitForText("mock-model", { timeoutMs: 25_000 });
        const reportStart = terminal.bytes().length;
        terminal.run("/report");
        await terminal.waitForText("report / what happened", { timeoutMs: 25_000 });
        expect(terminal.screen()).toContain("describe what happened");
        expect(terminal.screen()).toContain("attached:");
        expect(hasAnsiForeground(terminal.bytes().slice(reportStart))).toBe(true);

        terminal.resize(80, 30);
        await terminal.waitForText("attached:", { timeoutMs: 25_000 });
        expect(terminal.hasExited).toBe(false);

        terminal.resize(20, 30);
        await terminal.waitForText("new report", { timeoutMs: 25_000 });
        expect(terminal.hasExited).toBe(false);
      } finally {
        await terminal?.dispose();
      }

      for (const { name, colorEnv, valid } of [
        {
          name: "256-color",
          colorEnv: { TERM: "xterm-256color", COLORTERM: "" },
          valid: (bytes: string): boolean => bytes.includes(`${ESC}[38;5;`),
        },
        {
          name: "16-color",
          colorEnv: { TERM: "xterm", COLORTERM: "" },
          valid: (bytes: string): boolean => bytes.includes(`${ESC}[3`),
        },
        {
          name: "no-color",
          colorEnv: { TERM: "xterm-256color", NO_COLOR: "1" },
          valid: (bytes: string): boolean => !hasAnsiForeground(bytes),
        },
      ] as const) {
        let colorTerminal: TerminalSession | undefined;
        try {
          colorTerminal = await interactiveSession(binary, env, colorEnv, [
            "--extension",
            REPORT_EXTENSION,
          ]);
          await colorTerminal.waitForText("mock-model", { timeoutMs: 25_000 });
          const reportStart = colorTerminal.bytes().length;
          colorTerminal.run("/report");
          await colorTerminal.waitForText("report / what happened", { timeoutMs: 25_000 });
          const reportBytes = colorTerminal.bytes().slice(reportStart);
          expect(colorTerminal.hasExited, name).toBe(false);
          expect(valid(reportBytes), name).toBe(true);
        } finally {
          await colorTerminal?.dispose();
        }
      }
    },
  );

  it.each(BINARIES)("%s gives provider guidance with no files beside it", (binary) => {
    const installDir = mkdtempSync(join(tmpdir(), "sypi-provider-guidance-"));
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    try {
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      const probe = spawnSync(
        installed,
        ["-p", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "hello"],
        {
          encoding: "utf8",
          timeout: 60_000,
          env: {
            ...process.env,
            HOME: installDir,
            SYPI_CODING_AGENT_DIR: join(installDir, "state"),
            ANTHROPIC_API_KEY: "",
            ANTHROPIC_AUTH_TOKEN: "",
            ANTHROPIC_OAUTH_TOKEN: "",
            CLAUDE_CODE_OAUTH_TOKEN: "",
          },
        },
      );
      expect(probe.status).toBe(1);
      expect(probe.stderr).toContain("Use /login to log into a provider via OAuth or API key");
      expect(probe.stderr).toContain("then use /model to select a model");
      expect(probe.stderr).not.toContain(installDir);
      expect(probe.stderr).not.toContain("docs/");
    } finally {
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)("%s gives web prompt documentation with no files beside it", async (binary) => {
    const docsEnv = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    writeFileSync(
      join(docsEnv.agentDir, "profiles", "personal.json"),
      `${JSON.stringify({ name: "personal", model: "mock/mock-model", promptDocs: true })}\n`,
    );
    const installDir = mkdtempSync(join(tmpdir(), "sypi-prompt-docs-"));
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    const before = mock.requests.length;
    try {
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      const run = await session(installed, docsEnv, "say something");
      expect(run.code).toBe(0);
      const request = JSON.stringify(mock.requests.slice(before));
      expect(request).toContain("https://synthryn.com/sypi/");
      expect(request).toContain("https://synthryn.com/sypi/extend/extension-examples/");
      expect(request).not.toContain(installDir);
      expect(request).not.toContain("/packages/coding-agent/dist/docs");
    } finally {
      rmSync(installDir, { recursive: true, force: true });
      docsEnv.cleanup();
    }
  });

  it.each(BINARIES)("%s exports HTML using embedded assets with no files beside it", (binary) => {
    const installDir = mkdtempSync(join(tmpdir(), "sypi-export-"));
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    const sessionFile = join(installDir, "session.jsonl");
    const exported = join(installDir, "session.html");
    try {
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      writeFileSync(
        sessionFile,
        `${JSON.stringify({
          type: "session",
          id: "binary-smoke",
          timestamp: "2026-01-01T00:00:00.000Z",
          cwd: installDir,
        })}\n`,
      );
      const probe = spawnSync(installed, ["--export", sessionFile, exported], {
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(probe.status).toBe(0);
      expect(probe.stdout).toContain(`Exported to: ${exported}`);
      const html = readFileSync(exported, "utf8");
      expect(html).toContain("<title>Session Export</title>");
      expect(html).toContain("--sidebar-width: 400px;");
      expect(html).toContain("const { header, entries, leafId: defaultLeafId");
      expect(html).toContain("marked v18.0.5");
      expect(html).toContain("Highlight.js v11.9.0");
    } finally {
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)("%s reaches an interactive prompt with no files beside it", async (binary) => {
    const installDir = mkdtempSync(join(tmpdir(), "sypi-interactive-"));
    const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
    let terminal: TerminalSession | undefined;
    try {
      copyFileSync(binary, installed);
      if (process.platform !== "win32") chmodSync(installed, 0o755);
      terminal = await interactiveSession(installed, env);
      await terminal.waitForText("mock-model", { timeoutMs: 25_000 });
      expect(terminal.hasExited).toBe(false);
    } finally {
      await terminal?.dispose();
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)("%s completes first-run setup from a clean default state", async (binary) => {
    const firstRun = await firstRunSession(binary, ["--no-session"]);
    const settings = join(firstRun.home, ".sypi", "settings.json");
    try {
      // The bundled core kit materializes into the agent dir on first startup
      // (product cache, not user state) - no user settings may exist yet.
      expect(existsSync(settings)).toBe(false);
      await firstRun.terminal.waitForText("sypi", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      await firstRun.terminal.waitForText("Synthryn (default)", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      await firstRun.terminal.waitForText("share anonymous diagnostics", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      await firstRun.terminal.waitForText("continue offline", { timeoutMs: 25_000 });
      firstRun.terminal.type("o");

      await firstRun.terminal.waitForText("setup · official extensions", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      const receipt = await waitForSettings(settings);
      expect(receipt["enableAnalytics"]).toBe(true);
      expect(receipt["firstRun"]).toMatchObject({ completedAt: expect.any(Number) });
      expectNoCheckoutPath(join(firstRun.home, ".sypi"));
    } finally {
      await firstRun.terminal.dispose();
      rmSync(firstRun.home, { recursive: true, force: true });
    }
  });

  it.each(BINARIES)(
    "%s rejects the removed announcement command with no files beside it",
    async (binary) => {
      const installDir = mkdtempSync(join(tmpdir(), "sypi-image-"));
      const installed = join(installDir, process.platform === "win32" ? "sypi.exe" : "sypi");
      let terminal: TerminalSession | undefined;
      try {
        copyFileSync(binary, installed);
        if (process.platform !== "win32") chmodSync(installed, 0o755);
        terminal = await interactiveSession(installed, env, { KITTY_WINDOW_ID: "sypi-test" });
        await terminal.waitForText("mock-model", { timeoutMs: 25_000 });
        terminal.run("/dementedelves");
        await terminal.waitForText("unknown command /dementedelves", { timeoutMs: 25_000 });
        expect(terminal.bytes()).not.toContain("\x1b_Ga=T");
      } finally {
        await terminal?.dispose();
        rmSync(installDir, { recursive: true, force: true });
      }
    },
  );
});

describe("packed npm artifact", { timeout: 300_000 }, () => {
  it.skipIf(!RELEASE_SMOKE)(
    "installs packed packages into a throwaway consumer and launches its CLI",
    () => {
      const consumer = installPackedConsumer();
      try {
        const probe = spawnSync(process.execPath, [consumer.cli, "--version"], {
          cwd: dirname(consumer.cli),
          encoding: "utf8",
          env: { ...process.env, HOME: consumer.root, SYPI_OFFLINE: "1" },
          timeout: 60_000,
        });
        expect(probe.status, probe.stderr).toBe(0);
        expect(probe.stdout.trim()).toBe(PACKAGE_VERSION);
        expect(consumer.cli).not.toContain(`${ROOT}/packages/`);
      } finally {
        rmSync(consumer.root, { recursive: true, force: true });
      }
    },
  );

  it("ships an overview with owned web documentation links", () => {
    const artifact = packNpmArtifact();
    const packageRoot = dirname(dirname(artifact.cli));
    const readme = readFileSync(join(packageRoot, "README.md"), "utf8");
    expect(readme).toContain("https://synthryn.com/sypi/");
    expect(readme).toContain("https://synthryn.com/sypi/extend/extension-examples/");
    expect(readme).toContain("https://synthryn.com/sypi/releases/");
    expect(existsSync(join(packageRoot, "CHANGELOG.md"))).toBe(false);
  });

  it("completes first-run setup from a clean default state", async () => {
    const artifact = packNpmArtifact();
    const firstRun = await firstRunSession(process.execPath, [artifact.cli, "--no-session"]);
    const settings = join(firstRun.home, ".sypi", "settings.json");
    try {
      expect(existsSync(join(firstRun.home, ".sypi"))).toBe(false);
      await firstRun.terminal.waitForText("sypi", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      await firstRun.terminal.waitForText("Synthryn (default)", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      await firstRun.terminal.waitForText("share anonymous diagnostics", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      await firstRun.terminal.waitForText("continue offline", { timeoutMs: 25_000 });
      firstRun.terminal.type("o");

      await firstRun.terminal.waitForText("setup · official extensions", { timeoutMs: 25_000 });
      firstRun.terminal.press("enter");
      const receipt = await waitForSettings(settings);
      expect(receipt["enableAnalytics"]).toBe(true);
      expect(receipt["firstRun"]).toMatchObject({ completedAt: expect.any(Number) });
      expectNoCheckoutPath(join(firstRun.home, ".sypi"));
    } finally {
      await firstRun.terminal.dispose();
      rmSync(firstRun.home, { recursive: true, force: true });
    }
  });

  it("loads an owned optional through only packed public SDK exports", () => {
    const artifact = packNpmArtifact();
    const scenario = mkdtempSync(join(artifact.root, "packed-sdk-case-"));
    const packageDir = join(scenario, "optional");
    const projectDir = join(scenario, "project");
    const state = join(scenario, "state");
    const entry = join(packageDir, "index.ts");
    const config = join(packageDir, "tsconfig.json");
    try {
      mkdirSync(packageDir);
      mkdirSync(projectDir);
      writeFileSync(
        join(packageDir, "package.json"),
        `${JSON.stringify({
          name: "packed-sdk-optional",
          private: true,
          type: "module",
          sypi: { extensionApi: ">=0.4 <0.5", extensions: ["index.ts"] },
        })}\n`,
        "utf8",
      );
      writeFileSync(
        entry,
        [
          'import { EXTENSION_API_VERSION } from "@synthryn/sypi-coding-agent/extension-api";',
          'import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";',
          "export default function (api: ExtensionAPI): void {",
          '  api.registerFlag("packed-sdk-proof", {',
          "    description: `packed-sdk-${EXTENSION_API_VERSION}`,",
          '    type: "boolean",',
          "  });",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        config,
        `${JSON.stringify({
          compilerOptions: {
            module: "NodeNext",
            moduleResolution: "NodeNext",
            noEmit: true,
            skipLibCheck: true,
            strict: true,
            target: "ES2022",
          },
          include: ["index.ts"],
        })}\n`,
        "utf8",
      );

      const typecheck = spawnSync(
        process.execPath,
        [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "--project", config],
        { cwd: packageDir, encoding: "utf8", timeout: 60_000 },
      );
      expect(typecheck.status, `${typecheck.stdout}\n${typecheck.stderr}`).toBe(0);

      const runtime = spawnSync(
        process.execPath,
        [artifact.cli, "--extension", entry, "packed-sdk-proof", "--help"],
        {
          cwd: projectDir,
          encoding: "utf8",
          timeout: 60_000,
          env: {
            ...process.env,
            HOME: scenario,
            SYPI_CODING_AGENT_DIR: state,
            SYPI_OFFLINE: "1",
          },
        },
      );
      expect(runtime.status, runtime.stderr).toBe(0);
      expect(runtime.stdout).toContain("--packed-sdk-proof");
      expect(runtime.stdout).toContain("packed-sdk-0.4");

      for (const legacyNamespace of ["pi", "piConfig", "sypiConfig"]) {
        writeFileSync(
          join(packageDir, "package.json"),
          `${JSON.stringify({
            name: "packed-sdk-optional",
            private: true,
            type: "module",
            [legacyNamespace]: { extensionApi: ">=0.2 <0.3", extensions: ["index.ts"] },
          })}\n`,
          "utf8",
        );
        const legacy = spawnSync(
          process.execPath,
          [artifact.cli, "--extension", entry, "packed-sdk-proof"],
          {
            cwd: projectDir,
            encoding: "utf8",
            timeout: 60_000,
            env: {
              ...process.env,
              HOME: scenario,
              SYPI_CODING_AGENT_DIR: state,
              SYPI_OFFLINE: "1",
            },
          },
        );
        expect(legacy.status, legacyNamespace).not.toBe(0);
        expect(legacy.stderr, legacyNamespace).toContain("uses a legacy manifest namespace");
      }
    } finally {
      rmSync(scenario, { recursive: true, force: true });
    }
  });

  it("loads the structured report workspace from its source entrypoint", () => {
    const artifact = packNpmArtifact();
    const scenario = mkdtempSync(join(artifact.root, "packed-report-case-"));
    const state = join(scenario, "state");
    try {
      const runtime = spawnSync(
        process.execPath,
        [artifact.cli, "--extension", REPORT_EXTENSION, "--help"],
        {
          cwd: scenario,
          encoding: "utf8",
          timeout: 60_000,
          env: {
            ...process.env,
            HOME: scenario,
            SYPI_CODING_AGENT_DIR: state,
            SYPI_OFFLINE: "1",
          },
        },
      );
      expect(runtime.status, runtime.stderr).toBe(0);
      expect(runtime.stderr).not.toContain("Failed to load extension");
    } finally {
      rmSync(scenario, { recursive: true, force: true });
    }
  });
});

describe("PTY test harness", { timeout: 180_000 }, () => {
  it.skipIf(process.platform === "win32")("makes a packaged helper executable", () => {
    const directory = mkdtempSync(join(tmpdir(), "sypi-pty-helper-"));
    const helper = join(directory, "spawn-helper");
    try {
      writeFileSync(helper, "");
      chmodSync(helper, 0o644);
      ensurePtyHelperExecutable(helper);
      expect(statSync(helper).mode & 0o100).toBe(0o100);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

/**
 * The embedded search binaries, proved the only way they can be: by running the
 * compiled artifact with an empty PATH, so nothing on this machine can satisfy
 * the search and only the copy inside the executable can.
 *
 * Release binaries only. The host build a developer gets from `build:binary`
 * embeds nothing — it is compiled straight from the bundle, and on a
 * development machine the tools are on PATH anyway.
 */
const RELEASE_BINARIES = BINARIES.filter((path) => path !== HOST_BUILD_BINARY);

const NO_RELEASE_BINARY = RELEASE_BINARIES.length === 0;

describe.skipIf(NO_RELEASE_BINARY)("embedded search binaries", { timeout: 180_000 }, () => {
  let mock: MockModel;
  let env: AgentEnv;
  let emptyPath: string;

  beforeAll(async () => {
    // Keyed off the tool result in the transcript, not a call counter (a
    // token-count probe consumes a counter) and not a message-count threshold
    // (the first request already carries system + user messages, so a
    // `length > 1` key answers on the first call and the find tool is never
    // asked for). Only an actually executed find tool produces a
    // `tool_result` part, so the key is the transcript itself.
    mock = await startMockModel((body) => {
      const messages = (body as { messages?: unknown[] }).messages ?? [];
      const toolResultSeen = messages.some((message) => {
        if (typeof message !== "object" || message === null) return false;
        const record = message as { role?: unknown; content?: unknown };
        if (record.role !== "user" || typeof record.content === "string") return false;
        return (
          Array.isArray(record.content) &&
          record.content.some((part) => {
            if (typeof part !== "object" || part === null) return false;
            return (part as { type?: unknown }).type === "tool_result";
          })
        );
      });
      return toolResultSeen
        ? { text: "search-ok", stopReason: "end_turn" }
        : {
            stopReason: "tool_use",
            toolCalls: [{ id: "call-find", name: "find", input: { pattern: "*.marker" } }],
          };
    });
    env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    writeFileSync(join(env.projectDir, "needle.marker"), "found me\n");
    emptyPath = mkdtempSync(join(tmpdir(), "empty-path-"));
  });

  afterAll(async () => {
    rmSync(emptyPath, { recursive: true, force: true });
    env.cleanup();
    await mock.close();
  });

  it.each(RELEASE_BINARIES)("%s searches with nothing on PATH", async (binary) => {
    const run = await session(binary, env, "find the marker", {
      path: emptyPath,
      tools: "read,find",
    });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("search-ok");
    expect(run.stdout).not.toMatch(/could not be downloaded/iu);
    // Present only if the executable carried fd and unpacked it here.
    const extracted = join(env.agentDir, "bin", `fd${process.platform === "win32" ? ".exe" : ""}`);
    expect(existsSync(extracted)).toBe(true);
    // Running it covers the executable bit and, on macOS, the ad-hoc signature
    // the release asset carries: a broken one is killed rather than reported.
    const probe = spawnSync(extracted, ["--version"], { encoding: "utf8", timeout: 60_000 });
    expect(probe.status).toBe(0);
    expect(probe.stdout).toMatch(/^fd \d+\./u);
  });
});
