import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";

const CLI_PATH = resolve(__dirname, "../src/cli.ts");
const tempDirs: string[] = [];
const children: ChildProcess[] = [];

function delay(ms: number): Promise<void> {
  return new Promise((resolveResult) => setTimeout(resolveResult, ms));
}

afterEach(async () => {
  // A timed-out or failed test can leave a spawned CLI running; its cwd and
  // state dir are inside the temp root, so it must die before rmSync or the
  // cleanup races a live process (ENOTEMPTY). SIGKILL then one beat for the
  // child to release the directory, then remove.
  let killed = false;
  for (const child of children.splice(0)) {
    if (child.exitCode !== null) continue;
    try {
      child.kill("SIGKILL");
      killed = true;
    } catch {
      // Already gone — nothing to signal.
    }
  }
  if (killed) await delay(250);
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type CliResult = { stdout: string; stderr: string; code: number | null };

async function runCli(args: readonly string[], root: string): Promise<CliResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: root,
      env: {
        ...process.env,
        [ENV_AGENT_DIR]: join(root, "state"),
        SYPI_OFFLINE: "1",
        TSX_TSCONFIG_PATH: resolve(__dirname, "../../../tsconfig.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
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
  });
}

function createRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-auth-models-"));
  tempDirs.push(root);
  return root;
}

describe("scriptable auth and model commands", () => {
  it("routes auth print commands to the credential-print handler", async () => {
    const root = createRoot();
    const printed = await runCli(["auth", "print-api-key", "--model", "gpt-5.5"], root);

    expect(printed.code).toBe(1);
    expect(printed.stderr).not.toContain("Unknown auth command");
    expect(printed.stderr).toContain('Model "gpt-5.5" not found');
  });

  it("keeps credentialless list and provider-filtered models noninteractive", async () => {
    const root = createRoot();
    const auth = await runCli(["auth", "list", "--mode", "json"], root);
    const models = await runCli(["models", "--provider", "openai", "--mode", "json"], root);

    expect(auth).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(auth.stdout)).toEqual({ schemaVersion: 1, credentials: [] });
    expect(models).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(models.stdout)).toEqual({ schemaVersion: 1, models: [] });
  });

  // Five sequential CLI spawns (each a fresh tsx startup with provider
  // registry initialization) complete in seconds in isolation but stretch
  // past the 30s global budget under full-suite CPU contention. Measured
  // isolated ~2s; the budget raise is an execution allowance only — the
  // assertions still require every command to finish and match.
  it(
    "logs in, lists, filters models, and logs out in temporary state",
    { timeout: 120_000 },
    async () => {
      const root = createRoot();
      const login = await runCli(
        ["auth", "login", "openai", "--api-key", "test-key", "--mode", "json"],
        root,
      );
      const listed = await runCli(["auth", "list", "--mode", "json"], root);
      const models = await runCli(["models", "--provider", "openai", "--mode", "json"], root);
      const logout = await runCli(["auth", "logout", "openai", "--mode", "json"], root);
      const empty = await runCli(["auth", "list", "--mode", "json"], root);

      expect(login).toMatchObject({
        code: 0,
        stdout: '{"schemaVersion":1,"provider":"openai","status":"configured"}\n',
        stderr: "",
      });
      expect(JSON.parse(listed.stdout)).toEqual({
        schemaVersion: 1,
        credentials: [{ provider: "openai", type: "api_key" }],
      });
      expect(models).toMatchObject({ code: 0, stderr: "" });
      const modelResult: unknown = JSON.parse(models.stdout);
      expect(modelResult).toMatchObject({ schemaVersion: 1, models: expect.any(Array) });
      expect(JSON.stringify(modelResult)).not.toContain("test-key");
      expect(logout).toMatchObject({
        code: 0,
        stdout: '{"schemaVersion":1,"provider":"openai","status":"removed"}\n',
        stderr: "",
      });
      expect(JSON.parse(empty.stdout)).toEqual({ schemaVersion: 1, credentials: [] });
    },
  );
});
