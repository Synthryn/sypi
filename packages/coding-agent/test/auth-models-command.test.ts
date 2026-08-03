import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";

const CLI_PATH = resolve(__dirname, "../src/cli.ts");
const tempDirs: string[] = [];

afterEach(() => {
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
  it("keeps credentialless list and provider-filtered models noninteractive", async () => {
    const root = createRoot();
    const auth = await runCli(["auth", "list", "--mode", "json"], root);
    const models = await runCli(["models", "--provider", "openai", "--mode", "json"], root);

    expect(auth).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(auth.stdout)).toEqual({ schemaVersion: 1, credentials: [] });
    expect(models).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(models.stdout)).toEqual({ schemaVersion: 1, models: [] });
  });

  it("logs in, lists, filters models, and logs out in temporary state", async () => {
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
  });
});
