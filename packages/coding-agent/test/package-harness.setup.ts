import { rmSync } from "node:fs";
import { afterAll } from "vitest";

const runnerStateDir = process.env["SYPI_CODING_AGENT_DIR"];

afterAll(() => {
	if (runnerStateDir !== undefined) rmSync(runnerStateDir, { recursive: true, force: true });
});
