import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { acquirePrivateFileLock } from "../../../../packages/runtime/src/storage/private-files.ts";

it("a refused second runtime leaves the owner's running turn alone", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-own-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const owner = acquirePrivateFileLock(join(stateDirectory, "runtime.sock"));
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const token = join(stateDirectory, "runtime-user.token");
  writeFileSync(token, "the owner's\n", { mode: 0o600 });
  try {
    const scope = {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      clientId: "client",
      submissionId: "turn",
    };
    const admitted = await journal.admit({
      scope,
      payload: {},
      enqueue: {
        profileId: "profile",
        message: { text: "work" },
        selectionRevision: "selection:1",
        references: {},
      },
    });
    const running = await journal.transitionQueue({
      scope,
      expectedVersion: admitted.sequence,
      state: "running",
    });
    await expect(
      startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory }),
    ).rejects.toThrow(/inspect the current owner/u);
    expect((await journal.readQueue(scope))?.state).toBe("running");
    expect(readFileSync(token, "utf8")).toBe("the owner's\n");
    await journal.transitionQueue({
      scope,
      expectedVersion: running.version,
      state: "completed",
    });
    expect((await journal.readQueue(scope))?.state).toBe("completed");
  } finally {
    await journal.close();
    owner.release();
    rmSync(root, { recursive: true, force: true });
  }
});
