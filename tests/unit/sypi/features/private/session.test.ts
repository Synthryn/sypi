import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { privateSessions } from "../../../../../apps/sypi/src/features/private/session.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../../packages/runtime/src/storage/journal.ts";

const scopeOf = (sessionId: string): JournalScope => ({
  identity: { runtimeId: "runtime", historyId: "history", sessionId },
  clientId: "user",
  submissionId: `submission-${sessionId}`,
});

/** A run that saves one request in the session it starts and one in an older session it only opened. */
async function run(isPrivate: boolean) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const fresh = ["started", "away"];
    const raw = {
      async newSession() {
        return { ok: true as const, sessionId: fresh.shift() ?? "more" };
      },
      library: {
        async remove({ id }: { id: string }) {
          await journal.deleteSession(scopeOf(id).identity);
          return { ok: true as const };
        },
      },
    } as unknown as RuntimeControl;
    const privates = privateSessions(() => isPrivate);
    const control = privates.track(raw);
    await journal.admit({ scope: scopeOf("older"), payload: { text: "saved before" } });
    await control.newSession?.();
    await journal.admit({ scope: scopeOf("started"), payload: { text: "typed in this run" } });
    const message = await privates.erase(control);
    return {
      message,
      older: await journal.readSubmission(scopeOf("older")),
      started: await journal.readSubmission(scopeOf("started")),
    };
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
}

it("a private run erases the sessions it started and keeps the ones it only opened", async () => {
  const result = await run(true);
  expect(result.message).toBeUndefined();
  expect(result.started).toBeUndefined();
  expect(result.older).toBeDefined();
});

it("an ordinary run keeps the session it started", async () => {
  const result = await run(false);
  expect(result.started).toBeDefined();
  expect(result.older).toBeDefined();
});
