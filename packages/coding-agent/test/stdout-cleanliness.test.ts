import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { allowNetwork } from "./test-network-env.ts";

const cliPath = resolve(__dirname, "../src/cli.ts");

const tempDirs: string[] = [];

beforeEach(() => {
  allowNetwork();
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-stdout-clean-"));
  tempDirs.push(dir);
  return dir;
}

async function runCli(
  args: string[],
  createAgentDir = true,
): Promise<{
  stdout: string;
  stderr: string;
  code: number | null;
  agentDir: string;
  projectDir: string;
}> {
  const tempRoot = createTempDir();
  const agentDir = join(tempRoot, "agent");
  const projectDir = join(tempRoot, "project");
  const projectConfigDir = join(projectDir, ".sypi");
  if (createAgentDir) mkdirSync(agentDir, { recursive: true });
  mkdirSync(projectConfigDir, { recursive: true });

  const fakeNpmPath = join(tempRoot, "fake-npm.mjs");
  writeFileSync(
    fakeNpmPath,
    [
      'console.log("changed 1 package in 471ms");',
      'console.log("found 0 vulnerabilities");',
      "process.exit(0);",
    ].join("\n"),
    "utf-8",
  );

  writeFileSync(
    join(projectConfigDir, "settings.json"),
    JSON.stringify(
      {
        packages: ["npm:fake-package"],
        npmCommand: [process.execPath, fakeNpmPath],
      },
      null,
      2,
    ),
    "utf-8",
  );

  const result = await new Promise<{ stdout: string; stderr: string; code: number | null }>(
    (resolvePromise, reject) => {
      const child = spawn(process.execPath, [cliPath, ...args], {
        cwd: projectDir,
        env: {
          ...process.env,
          [ENV_AGENT_DIR]: agentDir,
          TSX_TSCONFIG_PATH: resolve(__dirname, "../../../tsconfig.json"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", (code) => {
        resolvePromise({ stdout, stderr, code });
      });
    },
  );

  return { ...result, agentDir, projectDir };
}

describe("stdout cleanliness in non-interactive modes", () => {
  it("prints --version to stdout when stdout is redirected", async () => {
    const result = await runCli(["--version"]);

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(result.stderr).toBe("");
  });

  it("prints plain --help to stdout when stdout is redirected", async () => {
    const result = await runCli(["--help"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stderr).not.toContain("Usage:");
  });

  it("does not create state for plain --help", async () => {
    const result = await runCli(["--help"], false);

    expect(result.code).toBe(0);
    expect(existsSync(result.agentDir)).toBe(false);
  });

  it("prints --mode json help without startup work", async () => {
    const result = await runCli(["--mode", "json", "--help", "--approve"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stderr).not.toContain("changed 1 package in 471ms");
    expect(result.stderr).not.toContain("found 0 vulnerabilities");
    expect(existsSync(join(result.projectDir, ".sypi", "npm"))).toBe(false);
  });

  it("prints -p help without startup work", async () => {
    const result = await runCli(["-p", "--help", "--approve"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stderr).not.toContain("changed 1 package in 471ms");
    expect(result.stderr).not.toContain("found 0 vulnerabilities");
    expect(existsSync(join(result.projectDir, ".sypi", "npm"))).toBe(false);
  });

  it("prints untrusted project help without package work", async () => {
    const result = await runCli(["-p", "--help"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stderr).not.toContain("changed 1 package in 471ms");
    expect(result.stderr).not.toContain("found 0 vulnerabilities");
    expect(existsSync(join(result.projectDir, ".sypi", "npm"))).toBe(false);
  });
});
