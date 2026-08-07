import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";

// Each worker gets its own agent home instead of the config's single shared
// directory. Every worker used to delete that shared home in afterAll, racing
// sibling workers still writing the jiti transpile cache under it and failing
// extension loads with ENOENT. Per-worker homes isolate those writes and stay
// cleanly removable.
const runnerStateDir = mkdtempSync(join(tmpdir(), "sypi-vitest-agent-"));

process.env[ENV_AGENT_DIR] = runnerStateDir;

afterAll(() => {
  rmSync(runnerStateDir, { recursive: true, force: true });
});
