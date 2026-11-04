import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach } from "vitest";
import { cleanupActiveHarnesses } from "../tests/helpers/harness-cleanup.ts";

const previousStateDir = process.env["SYPI_TEST_STATE_DIR"];
const supervised = process.env["SYPI_SELECTED_PROCESS_SCOPE"] === "group";
const selectedTemp = process.env["SYPI_SELECTED_TEMP"];
if (supervised && (!selectedTemp || previousStateDir !== join(selectedTemp, "state"))) {
  throw new Error("selected root setup requires the supervisor's owned state directory");
}
const suiteRoot = supervised
  ? undefined
  : mkdtempSync(join(realpathSync(tmpdir()), "sypi-vitest-root-"));
if (suiteRoot !== undefined) process.env["SYPI_TEST_STATE_DIR"] = join(suiteRoot, "state");

afterEach(() => {
  cleanupActiveHarnesses();
});

afterAll(() => {
  cleanupActiveHarnesses();
  if (suiteRoot !== undefined) {
    rmSync(suiteRoot, { recursive: true, force: true });
    if (previousStateDir === undefined) delete process.env["SYPI_TEST_STATE_DIR"];
    else process.env["SYPI_TEST_STATE_DIR"] = previousStateDir;
  }
});
