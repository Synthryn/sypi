import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

it("an unopenable journal reports why, not only that it failed", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-error-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  writeFileSync(join(stateDirectory, "journal.sqlite"), "not a database", { mode: 0o600 });
  try {
    await expect(
      startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory }),
    ).rejects.toThrow(/could not open the private runtime journal: .+/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
