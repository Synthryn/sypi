import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TerminalSession } from "../../../../test/bench/harness/driver.ts";
import { seedAgentDir, type AgentEnv } from "../../../../test/bench/harness/fixtures.ts";

const HERE = new URL(".", import.meta.url);
const PACKAGE_ROOT = fileURLToPath(new URL("../..", HERE));
const SOURCE_CLI = join(PACKAGE_ROOT, "dist", "cli.js");
const REPOSITORY_NODE_MODULES = join(PACKAGE_ROOT, "..", "..", "node_modules");
const HOST_BINARY = join(
  PACKAGE_ROOT,
  "dist",
  `sypi-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`,
);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

type ArtifactKind = "source" | "packed-npm" | "compiled-binary";

interface Artifact {
  readonly kind: ArtifactKind;
  readonly command: string;
  readonly prefix: readonly string[];
  cleanup(): void;
}

function packNpmArtifact(): Artifact {
  // The global setup (test/artifact/global-setup.ts) packs one shared
  // artifact for every parity suite; its teardown owns the cleanup.
  const shared = process.env["SYPI_SHARED_NPM_ARTIFACT"];
  if (shared !== undefined && shared !== "") {
    const cli = join(shared, "package", "dist", "cli.js");
    if (!existsSync(cli)) throw new Error("shared packed npm artifact is missing its CLI");
    return {
      kind: "packed-npm",
      command: process.execPath,
      prefix: [cli],
      cleanup: () => undefined,
    };
  }
  const root = mkdtempSync(join(tmpdir(), "sypi-presentation-npm-"));
  try {
    const packed = spawnSync(npm, ["pack", "--json", "--pack-destination", root], {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(root, "npm-cache") },
      timeout: 60_000,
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
    const unpacked = join(root, "unpacked");
    mkdirSync(unpacked);
    const extracted = spawnSync("tar", ["-xzf", join(root, entry.filename), "-C", unpacked], {
      encoding: "utf8",
      timeout: 60_000,
    });
    if (extracted.status !== 0)
      throw new Error(`npm archive extraction failed: ${extracted.stderr.trim()}`);
    symlinkSync(
      REPOSITORY_NODE_MODULES,
      join(unpacked, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const cli = join(unpacked, "package", "dist", "cli.js");
    if (!existsSync(cli)) throw new Error("packed npm artifact is missing its CLI");
    return {
      kind: "packed-npm",
      command: process.execPath,
      prefix: [cli],
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  } catch (error: unknown) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function sourceArtifact(): Artifact {
  if (!existsSync(SOURCE_CLI)) throw new Error(`source CLI is missing: ${SOURCE_CLI}`);
  return {
    kind: "source",
    command: process.execPath,
    prefix: [SOURCE_CLI],
    cleanup: () => undefined,
  };
}

function binaryArtifact(): Artifact | undefined {
  if (!existsSync(HOST_BINARY)) return undefined;
  return { kind: "compiled-binary", command: HOST_BINARY, prefix: [], cleanup: () => undefined };
}

function environment(agentDir: string): Record<string, string> {
  return {
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: process.env.PATH ?? "",
    SYPI_CODING_AGENT_DIR: agentDir,
    SYPI_OFFLINE: "1",
    TERM: "xterm-256color",
  };
}

async function launch(artifact: Artifact, workspace: AgentEnv): Promise<TerminalSession> {
  return TerminalSession.start({
    command: artifact.command,
    args: [...artifact.prefix, "presentation"],
    cwd: workspace.projectDir,
    env: environment(workspace.agentDir),
    cols: 20,
    rows: 8,
    spawnTimeoutMs: 25_000,
  });
}

function profileBytes(workspace: AgentEnv): string {
  return readFileSync(join(workspace.agentDir, "presentation-profile.json"), "utf8");
}

function expectTwentyColumns(terminal: TerminalSession): void {
  for (const line of terminal.viewport()) expect(line.length).toBeLessThanOrEqual(20);
}

async function waitForProfile(terminal: TerminalSession, label: string): Promise<void> {
  await terminal.waitFor((screen) => screen.includes("font") && screen.includes("color vision"), {
    timeoutMs: 25_000,
    message: label,
  });
  expectTwentyColumns(terminal);
}

async function waitForExit(terminal: TerminalSession, label: string): Promise<void> {
  await terminal.waitFor(() => terminal.hasExited, { timeoutMs: 25_000, message: label });
}

let packed: Artifact;
let binary: Artifact | undefined;

beforeAll(() => {
  packed = packNpmArtifact();
  binary = binaryArtifact();
});

afterAll(() => {
  packed?.cleanup();
});

describe("presentation CLI real artifact parity", { timeout: 180_000 }, () => {
  it("accepts, cancels, and relaunches at 20 columns across release artifacts", async () => {
    const artifacts = [sourceArtifact(), packed, ...(binary === undefined ? [] : [binary])];
    for (const artifact of artifacts) {
      const workspace = seedAgentDir({
        extensions: [],
        models: { providers: {} },
        profile: { name: "personal", model: "mock/mock-model" },
      });
      try {
        const accepted = await launch(artifact, workspace);
        await waitForProfile(accepted, `${artifact.kind} presentation launch`);
        // The staged profile editor accepts on its explicit Save row.
        accepted.press("down");
        accepted.press("down");
        accepted.press("down");
        accepted.press("down");
        accepted.press("enter");
        await waitForExit(accepted, `${artifact.kind} presentation accept`);
        const saved = profileBytes(workspace);
        expect(saved).toContain('"font": "portable"');

        const cancelled = await launch(artifact, workspace);
        await waitForProfile(cancelled, `${artifact.kind} presentation cancel relaunch`);
        cancelled.press("escape");
        await waitForExit(cancelled, `${artifact.kind} presentation cancel`);
        expect(profileBytes(workspace)).toBe(saved);

        const relaunched = await launch(artifact, workspace);
        await waitForProfile(relaunched, `${artifact.kind} presentation final relaunch`);
        relaunched.press("escape");
        await waitForExit(relaunched, `${artifact.kind} presentation final cancel`);
      } finally {
        workspace.cleanup();
      }
    }
  });

  it.skipIf(process.env.SYPI_RELEASE_SMOKE !== "1")(
    "requires compiled presentation artifact during release smoke",
    () => {
      expect(binary).toBeDefined();
    },
  );
});
