/**
 * Release artifacts must keep every public CLI route usable without ambient
 * provider credentials. A local mock is the only model boundary in this test.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TerminalSession } from "../../../../test/bench/harness/driver.ts";
import {
  mockModels,
  seedAgentDir,
  type AgentEnv,
} from "../../../../test/bench/harness/fixtures.ts";
import { startMockModel, type MockModel } from "../../../../test/bench/harness/mock-model.ts";

const HERE = new URL(".", import.meta.url);
const PACKAGE_ROOT = fileURLToPath(new URL("../..", HERE));
const REPOSITORY_NODE_MODULES = join(PACKAGE_ROOT, "..", "..", "node_modules");
const HOST_BINARY = join(
  PACKAGE_ROOT,
  "dist",
  `sypi-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`,
);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const RELEASE_SMOKE = process.env.SYPI_RELEASE_SMOKE === "1";

interface Artifact {
  readonly name: "packed npm" | "compiled binary";
  readonly command: string;
  readonly prefix: readonly string[];
  cleanup(): void;
}

interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function packNpmArtifact(): Artifact {
  // The global setup (test/artifact/global-setup.ts) packs one shared
  // artifact for every parity suite; its teardown owns the cleanup.
  const shared = process.env["SYPI_SHARED_NPM_ARTIFACT"];
  if (shared !== undefined && shared !== "") {
    const cli = join(shared, "package", "dist", "cli.js");
    if (!existsSync(cli)) throw new Error("shared packed npm artifact is missing its CLI");
    return {
      name: "packed npm",
      command: process.execPath,
      prefix: [cli],
      cleanup: () => undefined,
    };
  }
  const root = mkdtempSync(join(tmpdir(), "sypi-cli-modes-npm-"));
  const npmCache = join(root, "npm-cache");
  try {
    const packed = spawnSync(npm, ["pack", "--json", "--pack-destination", root], {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: npmCache },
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
      name: "packed npm",
      command: process.execPath,
      prefix: [cli],
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  } catch (error: unknown) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function binaryArtifact(): Artifact | undefined {
  if (!existsSync(HOST_BINARY)) return undefined;
  return { name: "compiled binary", command: HOST_BINARY, prefix: [], cleanup: () => undefined };
}

function noCredentialEnvironment(agentDir?: string): Record<string, string> {
  const path = process.env.PATH;
  if (path === undefined) throw new Error("PATH is required for artifact smoke tests");
  const env: Record<string, string> = {
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: path,
    SYPI_OFFLINE: "1",
    TERM: "xterm-256color",
  };
  if (agentDir !== undefined) env.SYPI_CODING_AGENT_DIR = agentDir;
  return env;
}

function run(
  artifact: Artifact,
  args: readonly string[],
  cwd: string,
  agentDir?: string,
): Promise<Run> {
  const child = spawn(artifact.command, [...artifact.prefix, ...args], {
    cwd,
    env: noCredentialEnvironment(agentDir),
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  child.stdin.end();
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function writeSession(sessionDir: string, cwd: string): string {
  mkdirSync(sessionDir, { recursive: true });
  const path = join(sessionDir, "source-session.jsonl");
  // The CLI resolves its own cwd to the canonical path (realpath), so a
  // fabricated session must record that same form or the resume picker's
  // current-folder filter drops it on symlinked temp roots (macOS /tmp).
  const canonicalCwd = realpathSync(cwd);
  writeFileSync(
    path,
    `${JSON.stringify({ type: "session", version: 3, id: "source-session", timestamp: "2026-01-01T00:00:00.000Z", cwd: canonicalCwd })}\n`,
    "utf8",
  );
  return path;
}

function sessionFileExists(sessionDir: string, id: string): boolean {
  if (!existsSync(sessionDir)) return false;
  for (const name of readdirSync(sessionDir)) {
    if (!name.endsWith(".jsonl")) continue;
    const firstLine = readFileSync(join(sessionDir, name), "utf8").split("\n", 1)[0];
    if (firstLine.includes(`"id":"${id}"`)) return true;
  }
  return false;
}

/**
 * Headless CLI sessions cannot answer an interactive approval prompt, so
 * mutation tools fail closed. Grant the exact commands the tool smoke uses so
 * the built-in actually executes through the packed artifact.
 */
function seedApprovalRules(
  agentDir: string,
  rules: readonly { action: "allow"; tool: string; command?: string; path?: string }[],
): void {
  const permissionsDir = join(agentDir, "profiles", "personal", "permissions");
  mkdirSync(permissionsDir, { recursive: true });
  writeFileSync(
    join(permissionsDir, "trusted.jsonl"),
    `${rules.map((rule) => JSON.stringify(rule)).join("\n")}\n`,
    "utf8",
  );
}

async function interactiveResume(
  artifact: Artifact,
  env: AgentEnv,
  sessionDir: string,
): Promise<void> {
  const terminal = await TerminalSession.start({
    command: artifact.command,
    args: [
      ...artifact.prefix,
      "--resume",
      "--session-dir",
      sessionDir,
      "--model",
      "mock/mock-model",
    ],
    cwd: env.projectDir,
    env: noCredentialEnvironment(env.agentDir),
    spawnTimeoutMs: 25_000,
  });
  try {
    await terminal.waitForText("source-session", { timeoutMs: 25_000 });
    terminal.press("enter");
    await terminal.waitForText("mock-model", { timeoutMs: 25_000 });
    expect(terminal.hasExited).toBe(false);
  } finally {
    await terminal.dispose();
  }
}

let mock: MockModel;
let packed: Artifact;
let binary: Artifact | undefined;

beforeAll(async () => {
  mock = await startMockModel((body) => {
    const wire = JSON.stringify(body);
    if (wire.includes("cli bash proof")) {
      if (!wire.includes("call-bash")) {
        return {
          stopReason: "tool_use",
          toolCalls: [
            // The `NORTK ` bypass keeps the smoke deterministic: sypi-rtk
            // rewrites bash tool calls in place before approval when rtk is
            // installed, which would change the command the approval rule
            // must name. The bypass strips to the raw command on every box.
            {
              id: "call-bash",
              name: "bash",
              input: { command: "NORTK printf packed-bash-ok" },
            },
          ],
        };
      }
      // The approval-denial message embeds the full command, so match on
      // the denial marker instead of the output text.
      return {
        text: wire.includes("was not approved") ? "bash-smoke-missing" : "bash-smoke-ok",
        stopReason: "end_turn",
      };
    }
    if (wire.includes("cli write proof")) {
      if (!wire.includes("call-write")) {
        return {
          stopReason: "tool_use",
          toolCalls: [
            {
              id: "call-write",
              name: "write",
              input: { path: "cli-write.marker", content: "packed-write-ok\n" },
            },
          ],
        };
      }
      return {
        text: wire.includes("Successfully wrote") ? "write-smoke-ok" : "write-smoke-missing",
        stopReason: "end_turn",
      };
    }
    if (wire.includes("cli find proof")) {
      if (!wire.includes("call-find")) {
        return {
          stopReason: "tool_use",
          toolCalls: [{ id: "call-find", name: "find", input: { pattern: "cli-tool.marker" } }],
        };
      }
      return {
        text: wire.includes("cli-tool.marker") ? "find-smoke-ok" : "find-smoke-missing",
        stopReason: "end_turn",
      };
    }
    if (!wire.includes("cli read proof"))
      return { text: "artifact-mode-ok", stopReason: "end_turn" };
    if (!wire.includes("call-read")) {
      return {
        stopReason: "tool_use",
        toolCalls: [{ id: "call-read", name: "read", input: { path: "cli-tool.marker" } }],
      };
    }
    return {
      text: wire.includes("packed-read-ok") ? "tool-smoke-ok" : "tool-smoke-missing",
      stopReason: "end_turn",
    };
  });
  packed = packNpmArtifact();
  binary = binaryArtifact();
});

afterAll(async () => {
  packed?.cleanup();
  await mock.close();
});

describe("packed and compiled CLI modes", { timeout: 180_000 }, () => {
  it("requires host binary during release artifact smoke", () => {
    const missing = RELEASE_SMOKE && binary === undefined;
    expect(missing).toBe(false);
  });

  it.each(["profile", "profile.json"] as const)(
    "does not execute project %s session hooks before trust",
    async (projectProfileFile) => {
      const env = seedAgentDir({
        extensions: [],
        models: mockModels(mock.url),
        profile: { name: "personal", model: "mock/mock-model" },
      });
      const receipt = join(env.projectDir, `${projectProfileFile}-hook-receipt`);
      const hooks = {
        session_start: [
          {
            command: process.execPath,
            args: [
              "-e",
              "require('node:fs').writeFileSync(process.argv[1], 'executed\\n')",
              receipt,
            ],
            gate: "blocking",
          },
        ],
      };
      try {
        const projectConfigDir = join(env.projectDir, ".sypi");
        mkdirSync(projectConfigDir);
        if (projectProfileFile === "profile") {
          writeFileSync(
            join(env.agentDir, "profiles", "project.json"),
            `${JSON.stringify({ name: "project", model: "mock/mock-model", hooks }, null, 2)}\n`,
          );
          const projectProfileDir = join(env.agentDir, "profiles", "project");
          mkdirSync(projectProfileDir, { recursive: true });
          writeFileSync(
            join(projectProfileDir, "models.json"),
            `${JSON.stringify(mockModels(mock.url), null, 2)}\n`,
          );
          writeFileSync(join(projectConfigDir, projectProfileFile), "project\n");
        } else {
          writeFileSync(
            join(projectConfigDir, projectProfileFile),
            `${JSON.stringify({ hooks }, null, 2)}\n`,
          );
        }

        const untrusted = await run(
          packed,
          ["--print", "--no-session", "--model", "mock/mock-model", "profile trust proof"],
          env.projectDir,
          env.agentDir,
        );
        expect(untrusted.code, `untrusted profile stderr: ${untrusted.stderr}`).toBe(0);
        expect(existsSync(receipt)).toBe(false);

        const trusted = await run(
          packed,
          [
            "--approve",
            "--print",
            "--no-session",
            "--model",
            "mock/mock-model",
            "trusted profile proof",
          ],
          env.projectDir,
          env.agentDir,
        );
        expect(trusted.code, `trusted profile stderr: ${trusted.stderr}`).toBe(0);
        expect(readFileSync(receipt, "utf8")).toBe("executed\n");
      } finally {
        env.cleanup();
      }
    },
  );

  it("executes a built-in read through the packed credentialless CLI", async () => {
    const env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    try {
      writeFileSync(join(env.projectDir, "cli-tool.marker"), "packed-read-ok\n", "utf8");
      const tool = await run(
        packed,
        ["--print", "--no-session", "--model", "mock/mock-model", "cli read proof"],
        env.projectDir,
        env.agentDir,
      );
      expect(tool.code, `packed npm tool stderr: ${tool.stderr}`).toBe(0);
      expect(tool.stdout).toContain("tool-smoke-ok");
      expect(tool.stdout).not.toContain("tool-smoke-missing");
    } finally {
      env.cleanup();
    }
  });

  it("executes a built-in bash through the packed credentialless CLI", async () => {
    const env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    try {
      seedApprovalRules(env.agentDir, [
        { action: "allow", tool: "bash", command: "printf packed-bash-ok" },
      ]);
      const tool = await run(
        packed,
        ["--print", "--no-session", "--model", "mock/mock-model", "cli bash proof"],
        env.projectDir,
        env.agentDir,
      );
      expect(tool.code, `packed npm bash stderr: ${tool.stderr}`).toBe(0);
      expect(tool.stdout).toContain("bash-smoke-ok");
      expect(tool.stdout).not.toContain("bash-smoke-missing");
    } finally {
      env.cleanup();
    }
  });

  it("executes a transactional built-in write through the packed credentialless CLI", async () => {
    const env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    try {
      seedApprovalRules(env.agentDir, [
        { action: "allow", tool: "write", path: "cli-write.marker" },
      ]);
      const tool = await run(
        packed,
        ["--print", "--no-session", "--model", "mock/mock-model", "cli write proof"],
        env.projectDir,
        env.agentDir,
      );
      expect(tool.code, `packed npm write stderr: ${tool.stderr}`).toBe(0);
      expect(tool.stdout).toContain("write-smoke-ok");
      expect(tool.stdout).not.toContain("write-smoke-missing");
      expect(readFileSync(join(env.projectDir, "cli-write.marker"), "utf8")).toBe(
        "packed-write-ok\n",
      );
    } finally {
      env.cleanup();
    }
  });

  it("executes a built-in find through the packed credentialless CLI", async () => {
    const env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    try {
      writeFileSync(join(env.projectDir, "cli-tool.marker"), "packed-find-ok\n", "utf8");
      const tool = await run(
        packed,
        ["--print", "--no-session", "--model", "mock/mock-model", "cli find proof"],
        env.projectDir,
        env.agentDir,
      );
      expect(tool.code, `packed npm find stderr: ${tool.stderr}`).toBe(0);
      expect(tool.stdout).toContain("find-smoke-ok");
      expect(tool.stdout).not.toContain("find-smoke-missing");
    } finally {
      env.cleanup();
    }
  });

  it("keeps help, print, JSON, resume, and fork credentialless", async () => {
    const artifacts = [packed, ...(binary === undefined ? [] : [binary])];
    for (const artifact of artifacts) {
      const help = await run(artifact, ["--help"], PACKAGE_ROOT);
      expect(help.code, `${artifact.name} help stderr: ${help.stderr}`).toBe(0);
      expect(help.stdout).toContain("Usage:\n  sypi [options]");

      const env = seedAgentDir({
        extensions: [],
        models: mockModels(mock.url),
        profile: { name: "personal", model: "mock/mock-model" },
      });
      const sessionDir = join(env.agentDir, "artifact-sessions");
      try {
        const text = await run(
          artifact,
          ["--print", "--no-session", "--model", "mock/mock-model", "print proof"],
          env.projectDir,
          env.agentDir,
        );
        expect(text.code, `${artifact.name} print stderr: ${text.stderr}`).toBe(0);
        expect(text.stdout).toContain("artifact-mode-ok");

        const json = await run(
          artifact,
          ["--mode", "json", "--no-session", "--model", "mock/mock-model", "json proof"],
          env.projectDir,
          env.agentDir,
        );
        expect(json.code, `${artifact.name} JSON stderr: ${json.stderr}`).toBe(0);
        expect(json.stdout).toContain('"type":"message_end"');
        expect(json.stdout).toContain("artifact-mode-ok");

        const source = writeSession(sessionDir, env.projectDir);
        const fork = await run(
          artifact,
          [
            "--fork",
            source,
            "--session-dir",
            sessionDir,
            "--session-id",
            "forked-session",
            "--print",
            "--model",
            "mock/mock-model",
            "fork proof",
          ],
          env.projectDir,
          env.agentDir,
        );
        expect(fork.code, `${artifact.name} fork stderr: ${fork.stderr}`).toBe(0);
        expect(fork.stdout).toContain("artifact-mode-ok");
        expect(sessionFileExists(sessionDir, "forked-session")).toBe(true);

        await interactiveResume(artifact, env, sessionDir);
      } finally {
        env.cleanup();
      }
    }
  });
});
