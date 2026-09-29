import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";

// Ordinary workers own isolated roots; supervised runs already have a parent-owned
// root. Keep teardown with its actual owner rather than deleting another worker's state.
const previousAgentDir = process.env[ENV_AGENT_DIR];
const supervised = process.env["SYPI_SELECTED_PROCESS_SCOPE"] === "group";
if (supervised && !previousAgentDir)
  throw new Error("selected package setup requires the supervisor's owned agent directory");
const runnerStateDir = supervised ? undefined : mkdtempSync(join(tmpdir(), "sypi-vitest-agent-"));

if (runnerStateDir !== undefined) process.env[ENV_AGENT_DIR] = runnerStateDir;

afterAll(() => {
  if (runnerStateDir === undefined) return;
  rmSync(runnerStateDir, { recursive: true, force: true });
  if (previousAgentDir === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env[ENV_AGENT_DIR] = previousAgentDir;
});
