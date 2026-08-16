import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";

const CLI_PATH = resolve(__dirname, "../src/cli.ts");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function runCli(args: readonly string[]): Promise<{
  stdout: string;
  stderr: string;
  code: number | null;
  agentDir: string;
}> {
  const root = mkdtempSync(join(tmpdir(), "sypi-cli-args-"));
  tempDirs.push(root);
  const agentDir = join(root, "state");
  const result = await new Promise<{ stdout: string; stderr: string; code: number | null }>(
    (resolveResult, reject) => {
      const child = spawn(process.execPath, [CLI_PATH, ...args], {
        cwd: root,
        env: {
          ...process.env,
          [ENV_AGENT_DIR]: agentDir,
          SYPI_OFFLINE: "1",
          TSX_TSCONFIG_PATH: resolve(__dirname, "../../../tsconfig.json"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", (code) => resolveResult({ stdout, stderr, code }));
    },
  );
  return { ...result, agentDir };
}

describe("strict CLI argument exits", () => {
  it.each([
    ["interactive", ["--model"], "Error: --model requires a value\n"],
    [
      "print",
      ["--print", "--mode", "invalid"],
      'Error: --mode must be one of text, json, rpc; received "invalid"\n',
    ],
    ["JSON", ["--mode", "json", "-z"], "Error: Unknown option: -z\n"],
    [
      "run",
      ["run", "--prompt", "hello", "--mode", "rpc"],
      'Error: --mode must be one of text, json; received "rpc"\n',
    ],
  ] as const)("returns a usage exit before %s startup", async (_name, args, expectedError) => {
    const result = await runCli(args);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(expectedError);
    expect(existsSync(result.agentDir)).toBe(false);
  });

  it("prints help without creating state", async () => {
    const result = await runCli(["--help", "--approve"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stderr).toBe("");
    expect(existsSync(result.agentDir)).toBe(false);
  });

  it.each([
    ["root help alias", ["help"]],
    ["run", ["run", "--help"]],
    ["setup", ["setup", "--help"]],
    ["models", ["models", "--help"]],
    ["auth", ["auth", "--help"]],
    ["session", ["session", "--help"]],
    ["config", ["config", "--help"]],
    ["optional resources", ["resource", "--help"]],
  ] as const)("prints no-op %s help without creating state", async (_name, args) => {
    const result = await runCli(args);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stderr).toBe("");
    expect(existsSync(result.agentDir)).toBe(false);
  });

  it("routes the help alias to contextual command help", async () => {
    const result = await runCli(["help", "session"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("sypi session - manage sessions");
    expect(result.stderr).toBe("");
    expect(existsSync(result.agentDir)).toBe(false);
  });

  it("prints contextual help as stable JSON", async () => {
    const result = await runCli(["session", "--help", "--mode", "json"]);

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schemaVersion: 1,
      command: { path: "session", outputModes: ["interactive", "text", "json"] },
    });
    expect(result.stderr).toBe("");
    expect(existsSync(result.agentDir)).toBe(false);
  });

  it("rejects an unknown hierarchical command before startup", async () => {
    const result = await runCli(["session", "unknown"]);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe('Error: unknown command "unknown" for "session"\n');
    expect(existsSync(result.agentDir)).toBe(false);
  });

  it("rejects unregistered extension-style long options", async () => {
    const result = await runCli([
      "--mode",
      "json",
      "--no-session",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--unregistered-option",
    ]);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("Error: Unknown option: --unregistered-option\n");
  });
});
