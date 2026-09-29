import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach } from "vitest";
import { cleanupActiveHarnesses } from "../packages/coding-agent/test/harness-cleanup.ts";

const previousAgentDir = process.env["SYPI_CODING_AGENT_DIR"];
const suiteRoot =
  previousAgentDir === undefined ? mkdtempSync(join(tmpdir(), "sypi-vitest-root-")) : undefined;
if (suiteRoot !== undefined) process.env["SYPI_CODING_AGENT_DIR"] = join(suiteRoot, "state");

afterEach(() => {
  cleanupActiveHarnesses();
});

afterAll(() => {
  cleanupActiveHarnesses();
  if (suiteRoot !== undefined) {
    rmSync(suiteRoot, { recursive: true, force: true });
    delete process.env["SYPI_CODING_AGENT_DIR"];
  }
});
