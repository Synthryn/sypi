import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach } from "vitest";

const previousAgentDir = process.env["SYPI_CODING_AGENT_DIR"];
const suiteRoot =
  previousAgentDir === undefined ? mkdtempSync(join(tmpdir(), "sypi-vitest-root-")) : undefined;
if (suiteRoot !== undefined) process.env["SYPI_CODING_AGENT_DIR"] = join(suiteRoot, "state");

// Lazy-load the harness module so its static import of the coding-agent
// barrel does not pre-load the real output-guard/theme/jsonl modules into
// every worker before the suite's vi.mock registrations run. Workers that do
// not use the root harness never evaluate it; workers that do get the cached
// module at the first cleanup.
async function cleanupHarnesses(): Promise<void> {
  const { cleanupActiveHarnesses } = await import("./harness.ts");
  cleanupActiveHarnesses();
}

afterEach(async () => {
  await cleanupHarnesses();
});

afterAll(async () => {
  await cleanupHarnesses();
  if (suiteRoot !== undefined) {
    rmSync(suiteRoot, { recursive: true, force: true });
    delete process.env["SYPI_CODING_AGENT_DIR"];
  }
});
