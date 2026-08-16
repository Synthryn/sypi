import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { main } from "../src/main.ts";

describe("standalone metadata commands", () => {
  let stateDir: string;
  let projectDir: string;
  let tempDir: string;
  let originalAgentDir: string | undefined;
  let originalCwd: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-metadata-"));
    stateDir = join(tempDir, "state");
    projectDir = join(tempDir, "project");
    mkdirSync(projectDir);
    originalAgentDir = process.env[ENV_AGENT_DIR];
    originalCwd = process.cwd();
    process.env[ENV_AGENT_DIR] = stateDir;
    process.chdir(projectDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
    if (originalAgentDir === undefined) {
      Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    } else {
      process.env[ENV_AGENT_DIR] = originalAgentDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    ["--help", "--approve"],
    ["--version", "--approve"],
    ["--third-party-notices", "--approve"],
  ])("does not initialize state for %s with approval", async (...args: string[]) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await main(args);

    expect(existsSync(stateDir)).toBe(false);
  });
});
