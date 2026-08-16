import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { visibleWidth } from "@synthryn/sypi-tui";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TerminalSession } from "../../../../test/bench/harness/driver.ts";
import {
  mockModels,
  seedAgentDir,
  type AgentEnv,
} from "../../../../test/bench/harness/fixtures.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = join(HERE, "..", "..");
const REPOSITORY_ROOT = join(PACKAGE_ROOT, "..", "..");
const REPOSITORY_NODE_MODULES = join(REPOSITORY_ROOT, "node_modules");
const CHECKPOINT_ROOT = join(REPOSITORY_ROOT, "packages", "extensions", "core", "sypi-checkpoint");
const SOURCE_CLI = join(PACKAGE_ROOT, "dist", "cli.js");
const SOURCE_CHECKPOINT = join(CHECKPOINT_ROOT, "index.ts");
const HOST_BINARY = join(
  PACKAGE_ROOT,
  "dist",
  `sypi-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`,
);
const RELEASE_SMOKE = process.env["SYPI_RELEASE_SMOKE"] === "1";
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const ESC = String.fromCharCode(27);

const VIEWPORTS = [
  { columns: 20, rows: 30 },
  { columns: 80, rows: 30 },
  { columns: 160, rows: 40 },
] as const;

const COLOR_MODES = [
  {
    name: "truecolor",
    environment: { COLORTERM: "truecolor", TERM: "xterm-256color" },
    valid: (bytes: string): boolean => bytes.includes(`${ESC}[38;2;`),
  },
  {
    name: "256-color",
    environment: { COLORTERM: "", TERM: "xterm-256color" },
    valid: (bytes: string): boolean => bytes.includes(`${ESC}[38;5;`),
  },
  {
    name: "16-color",
    environment: { COLORTERM: "", TERM: "xterm" },
    valid: (bytes: string): boolean => hasAnsi16Foreground(bytes),
  },
  {
    name: "no-color",
    environment: { NO_COLOR: "1", TERM: "xterm-256color" },
    valid: (bytes: string): boolean => !hasAnsiForeground(bytes),
  },
  {
    name: "tmux",
    environment: { COLORTERM: "", TERM: "screen-256color", TMUX: "/tmp/sypi,1,0" },
    valid: (bytes: string): boolean => bytes.includes(`${ESC}[38;5;`),
  },
  {
    name: "ssh",
    environment: {
      COLORTERM: "",
      SSH_CONNECTION: "127.0.0.1 1 127.0.0.1 2",
      TERM: "xterm-256color",
    },
    valid: (bytes: string): boolean => bytes.includes(`${ESC}[38;5;`),
  },
] as const;

type ArtifactKind = "source" | "packed-npm" | "compiled-binary";

interface RuntimeArtifact {
  readonly kind: ArtifactKind;
  readonly command: string;
  readonly args: readonly string[];
  readonly extension: string;
}

interface PackedArtifacts {
  readonly root: string;
  readonly host: RuntimeArtifact;
  readonly binaryExtension: string;
}

function ansiSgrParameters(bytes: string): readonly number[][] {
  const parameters: number[][] = [];
  for (const sequence of bytes.split(`${ESC}[`).slice(1)) {
    const end = sequence.indexOf("m");
    if (end < 0) continue;
    const parsed = sequence
      .slice(0, end)
      .split(";")
      .map((value) => Number(value));
    if (parsed.every(Number.isFinite)) parameters.push(parsed);
  }
  return parameters;
}

function hasAnsi16Foreground(bytes: string): boolean {
  return ansiSgrParameters(bytes).some((parameters) =>
    parameters.some((value) => (value >= 30 && value <= 37) || (value >= 90 && value <= 97)),
  );
}

function hasAnsiForeground(bytes: string): boolean {
  return ansiSgrParameters(bytes).some(
    (parameters) =>
      parameters.some((value) => (value >= 30 && value <= 37) || (value >= 90 && value <= 97)) ||
      (parameters[0] === 38 && (parameters[1] === 2 || parameters[1] === 5)),
  );
}

function packageArchive(packageRoot: string, outputRoot: string): string {
  const npmCache = join(outputRoot, "npm-cache");
  const packed = spawnSync(npm, ["pack", "--json", "--pack-destination", outputRoot], {
    cwd: packageRoot,
    encoding: "utf8",
    env: { ...process.env, npm_config_cache: npmCache },
    timeout: 60_000,
  });
  if (packed.status !== 0)
    throw new Error(`npm pack failed for ${packageRoot}: ${packed.stderr.trim()}`);
  const report: unknown = JSON.parse(packed.stdout);
  if (!Array.isArray(report) || report.length !== 1)
    throw new Error(`npm pack reported no artifact for ${packageRoot}`);
  const entry = report[0];
  if (
    typeof entry !== "object" ||
    entry === null ||
    !("filename" in entry) ||
    typeof entry.filename !== "string"
  ) {
    throw new Error(`npm pack reported an invalid artifact for ${packageRoot}`);
  }
  return join(outputRoot, entry.filename);
}

function extractArchive(archive: string, destination: string): string {
  mkdirSync(destination, { recursive: true });
  const extracted = spawnSync("tar", ["-xzf", archive, "-C", destination], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (extracted.status !== 0)
    throw new Error(`npm archive extraction failed: ${extracted.stderr.trim()}`);
  return join(destination, "package");
}

function linkDirectory(target: string, path: string): void {
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
}

function linkCheckpointPeers(checkpoint: string, codingAgent: string | undefined): void {
  const nodeModules = join(checkpoint, "node_modules");
  const scope = join(nodeModules, "@synthryn");
  mkdirSync(scope, { recursive: true });
  if (codingAgent !== undefined) linkDirectory(codingAgent, join(scope, "sypi-coding-agent"));
  linkDirectory(join(REPOSITORY_NODE_MODULES, "@synthryn", "sypi-tui"), join(scope, "sypi-tui"));
  linkDirectory(join(REPOSITORY_NODE_MODULES, "typebox"), join(nodeModules, "typebox"));
}

/**
 * The extracted coding-agent package with resolvable node_modules: the
 * shared artifact from the global setup (test/artifact/global-setup.ts,
 * whose teardown owns its cleanup) when present, a locally packed copy
 * under `root` otherwise.
 */
function codingAgentPackage(root: string): string {
  const shared = process.env["SYPI_SHARED_NPM_ARTIFACT"];
  if (shared !== undefined && shared !== "") return join(shared, "package");
  const codingArchive = packageArchive(PACKAGE_ROOT, root);
  const codingAgent = extractArchive(codingArchive, join(root, "coding-agent"));
  linkDirectory(REPOSITORY_NODE_MODULES, join(codingAgent, "node_modules"));
  return codingAgent;
}

function packArtifacts(): PackedArtifacts {
  const root = mkdtempSync(join(tmpdir(), "sypi-review-artifacts-"));
  try {
    const codingAgent = codingAgentPackage(root);
    const checkpointArchive = packageArchive(CHECKPOINT_ROOT, root);
    const packedCheckpoint = extractArchive(checkpointArchive, join(root, "checkpoint-packed"));
    linkCheckpointPeers(packedCheckpoint, codingAgent);
    const binaryCheckpoint = extractArchive(checkpointArchive, join(root, "checkpoint-binary"));
    linkCheckpointPeers(binaryCheckpoint, undefined);
    const cli = join(codingAgent, "dist", "cli.js");
    if (!existsSync(cli)) throw new Error("packed npm artifact is missing its CLI");
    return {
      root,
      host: {
        kind: "packed-npm",
        command: process.execPath,
        args: [cli],
        extension: join(packedCheckpoint, "index.ts"),
      },
      binaryExtension: join(binaryCheckpoint, "index.ts"),
    };
  } catch (error: unknown) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function sourceArtifact(): RuntimeArtifact {
  if (!existsSync(SOURCE_CLI)) throw new Error(`source CLI is missing: ${SOURCE_CLI}`);
  return {
    kind: "source",
    command: process.execPath,
    args: [SOURCE_CLI],
    extension: SOURCE_CHECKPOINT,
  };
}

function binaryArtifact(extension: string): RuntimeArtifact | undefined {
  if (!existsSync(HOST_BINARY)) return undefined;
  return { kind: "compiled-binary", command: HOST_BINARY, args: [], extension };
}

function settings(): Record<string, unknown> {
  return {
    defaultProvider: "mock",
    defaultModel: "mock-model",
    quietStartup: true,
    updateCheck: true,
    showStarInvite: true,
    theme: "dark",
    ui: { motion: "none" },
    firstRun: {
      completedAt: 0,
      sceneRevision: 1,
      outcome: "completed",
      answers: {
        theme: "dark",
        shareAnalytics: false,
        modelSelection: { provider: "mock", model: "mock-model" },
      },
    },
  };
}

function git(cwd: string, args: readonly string[]): void {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    },
    timeout: 30_000,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
}

function createWorkspace(): AgentEnv {
  const workspace = seedAgentDir({
    extensions: [],
    models: mockModels("http://127.0.0.1:1"),
    profile: { name: "personal", model: "mock/mock-model" },
  });
  // The bundled core kit ships sypi-checkpoint; gate it off in the profile so
  // the packed checkpoint the test loads owns the tool (no duplicate
  // registration).
  writeFileSync(
    join(workspace.agentDir, "profiles", "personal.json"),
    `${JSON.stringify(
      {
        name: "personal",
        model: "mock/mock-model",
        extensions: { disabled: ["sypi-checkpoint"] },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  try {
    writeFileSync(
      join(workspace.agentDir, "settings.json"),
      `${JSON.stringify(settings(), null, 2)}\n`,
      "utf8",
    );
    git(workspace.projectDir, ["init", "--initial-branch=main"]);
    git(workspace.projectDir, ["config", "user.email", "review-artifact@example.invalid"]);
    git(workspace.projectDir, ["config", "user.name", "Review Artifact"]);
    writeFileSync(join(workspace.projectDir, "review.txt"), "destination\n", "utf8");
    git(workspace.projectDir, ["add", "review.txt"]);
    git(workspace.projectDir, ["commit", "-m", "destination"]);
    git(workspace.projectDir, ["switch", "-c", "review-source"]);
    writeFileSync(join(workspace.projectDir, "review.txt"), "destination\nsource\n", "utf8");
    git(workspace.projectDir, ["add", "review.txt"]);
    git(workspace.projectDir, ["commit", "-m", "source"]);
    return workspace;
  } catch (error: unknown) {
    workspace.cleanup();
    throw error;
  }
}

function launchEnvironment(
  workspace: AgentEnv,
  color: Readonly<Record<string, string>>,
): Record<string, string> {
  const path = process.env["PATH"];
  if (path === undefined) throw new Error("PATH is required for review artifact tests");
  return {
    HOME: workspace.agentDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: path,
    SYPI_CODING_AGENT_DIR: workspace.agentDir,
    SYPI_MOTION: "none",
    SYPI_OFFLINE: "1",
    ...color,
  };
}

async function proveWorkspace(
  artifact: RuntimeArtifact,
  color: (typeof COLOR_MODES)[number],
): Promise<number> {
  const workspace = createWorkspace();
  let terminal: TerminalSession | undefined;
  const initialViewport = VIEWPORTS[0];
  try {
    try {
      terminal = await TerminalSession.start({
        command: artifact.command,
        args: [
          ...artifact.args,
          "--model",
          "mock/mock-model",
          "--no-session",
          "--approve",
          "--verbose",
          "--extension",
          artifact.extension,
        ],
        cwd: workspace.projectDir,
        env: launchEnvironment(workspace, color.environment),
        cols: initialViewport.columns,
        rows: initialViewport.rows,
        terminalName: color.environment["TERM"],
        spawnTimeoutMs: 25_000,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${artifact.kind} ${color.name} launch: ${message}`, { cause: error });
    }
    try {
      await terminal.waitForText("enter send", {
        timeoutMs: 25_000,
        message: `${artifact.kind} composer`,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${message}\n${terminal.bytes()}`, { cause: error });
    }
    await terminal.waitForText("Ask anything", {
      timeoutMs: 25_000,
      message: `${artifact.kind} ${color.name} launch surface`,
    });
    // The home surface paints its launch hints on the same frame as "type a
    // request"; under contention a partial paint can leave the hint row as a
    // lone "/". Wait for the actual hint text so the assertions below read the
    // fully painted surface, not a mid-paint frame.
    const homeHint = initialViewport.columns < 40 ? "/ palette" : "/ command palette";
    await terminal.waitForText(homeHint, {
      timeoutMs: 25_000,
      message: `${artifact.kind} ${color.name} launch hints`,
    });
    const launchLines = terminal.viewport();
    expect(
      launchLines.filter((line) => line.trim() === "sypi"),
      `${artifact.kind} ${color.name}`,
    ).toHaveLength(1);
    expect(terminal.screen()).not.toContain("sypi v");
    expect(terminal.screen()).toContain(homeHint);
    expect(terminal.screen()).toContain("/settings");
    expect(color.valid(terminal.bytes()), `${artifact.kind} ${color.name} launch capability`).toBe(
      true,
    );
    const reviewStart = terminal.bytes().length;
    terminal.run("/review");
    for (const [index, viewport] of VIEWPORTS.entries()) {
      if (index > 0) terminal.resize(viewport.columns, viewport.rows);
      const expectedTotals = viewport.columns < 120 ? "+1 -0" : "1 insertion(+)";
      const expectedStatTitle = viewport.columns < 54 ? "git stat" : "git short";
      const expectedFileLabel = viewport.columns < 80 ? "1 file" : "1 file changed";
      // The diff shortstat paints on a later frame than the comparison header;
      // under contention a mid-paint frame would fail the assertions below.
      // Wait for the totals with the header, as the launch hints do above.
      await terminal.waitFor(
        (screen) => {
          const normalized = screen.toLowerCase();
          return viewport.columns < 80
            ? normalized.includes("main...") &&
                normalized.includes("review-source") &&
                normalized.includes(expectedStatTitle) &&
                normalized.includes(expectedFileLabel) &&
                normalized.includes("+1 -0")
            : normalized.includes("comparison  main...review-source") &&
                normalized.includes(expectedStatTitle) &&
                normalized.includes(expectedFileLabel) &&
                normalized.includes(expectedTotals);
        },
        {
          timeoutMs: 25_000,
          message: `${artifact.kind} ${viewport.columns} ${color.name} comparison`,
        },
      );
      expect(terminal.screen()).toContain("main...");
      expect(terminal.screen()).toContain("review-source");
      expect(terminal.screen()).toContain(expectedStatTitle);
      expect(terminal.screen()).toContain(expectedFileLabel);
      expect(terminal.screen()).toContain(expectedTotals);
      expect(terminal.hasExited).toBe(false);
      for (const line of terminal.viewport())
        expect(visibleWidth(line)).toBeLessThanOrEqual(viewport.columns);
    }
    const reviewBytes = terminal.bytes().slice(reviewStart);
    const sgrEvidence = ansiSgrParameters(reviewBytes)
      .slice(0, 20)
      .map((parameters) => parameters.join(";"))
      .join(",");
    expect(color.valid(reviewBytes), `${artifact.kind} ${color.name}: ${sgrEvidence}`).toBe(true);
    terminal.press("escape");
    await terminal.waitForText("Ask anything", {
      timeoutMs: 25_000,
      message: `${artifact.kind} review cancel`,
    });
    return VIEWPORTS.length;
  } finally {
    await terminal?.dispose();
    workspace.cleanup();
  }
}

let packed: PackedArtifacts;
let binary: RuntimeArtifact | undefined;

beforeAll(() => {
  packed = packArtifacts();
  binary = binaryArtifact(packed.binaryExtension);
}, 120_000);

afterAll(() => {
  rmSync(packed.root, { recursive: true, force: true });
});

describe("review workspace real artifact matrix", { timeout: 180_000 }, () => {
  it("requires the compiled host during release smoke", () => {
    expect(RELEASE_SMOKE && binary === undefined).toBe(false);
  });

  it("loads source and packed review workspaces across the responsive color matrix", async () => {
    let viewportProofs = 0;
    for (const artifact of [sourceArtifact(), packed.host]) {
      for (const color of COLOR_MODES) viewportProofs += await proveWorkspace(artifact, color);
    }
    expect(viewportProofs).toBe(36);
  }, 180_000);

  it("keeps source and packed non-TTY output plain", () => {
    for (const artifact of [sourceArtifact(), packed.host]) {
      const result = spawnSync(artifact.command, [...artifact.args, "--help"], {
        encoding: "utf8",
        env: { ...process.env, NO_COLOR: "1", TERM: "dumb" },
        timeout: 30_000,
      });
      expect(result.status, `${artifact.kind}: ${result.stderr}`).toBe(0);
      expect(result.stdout).toContain("sypi");
      expect(result.stdout).not.toContain(ESC);
      expect(result.stderr).not.toContain(ESC);
    }
  });

  it.skipIf(!RELEASE_SMOKE)(
    "loads the compiled review workspace across the responsive color matrix",
    async () => {
      if (binary === undefined) throw new Error("release smoke requires the compiled host binary");
      let viewportProofs = 0;
      for (const color of COLOR_MODES) viewportProofs += await proveWorkspace(binary, color);
      expect(viewportProofs).toBe(18);
    },
    180_000,
  );
});
