import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { main } from "../src/main.ts";
import { allowNetwork } from "./test-network-env.ts";

/**
 * `--` marks everything after it as positional, so a caller can pass a
 * literal `--offline`-looking token through to a child command without it
 * being read as our own flag. `main()` must derive offline mode from the
 * parsed `Args`, not from a raw scan of argv, or a token quoted past `--`
 * still flips it on.
 */
describe("offline mode detection in main()", () => {
  let tempDir: string;
  let agentDir: string;
  let originalAgentDir: string | undefined;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    allowNetwork();
    tempDir = join(
      tmpdir(),
      `sypi-offline-flag-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    agentDir = join(tempDir, "agent");
    mkdirSync(agentDir, { recursive: true });
    originalAgentDir = process.env[ENV_AGENT_DIR];
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    vi.spyOn(process, "exit").mockImplementation(((code?: string | number | null) => {
      process.exitCode =
        code === undefined || code === null || Number(code) === 0 ? undefined : code;
      return undefined as never;
    }) as typeof process.exit);
    process.env[ENV_AGENT_DIR] = agentDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = originalExitCode;
    if (originalAgentDir === undefined) {
      Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    } else {
      process.env[ENV_AGENT_DIR] = originalAgentDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("enables offline mode for a real --offline flag", async () => {
    await main(["list", "--offline"]);
    expect(process.env["SYPI_OFFLINE"]).toBe("1");
  });

  it("does not enable offline mode for --offline quoted past --", async () => {
    await main(["list", "--", "--offline"]);
    expect(process.env["SYPI_OFFLINE"]).toBeUndefined();
  });
});
