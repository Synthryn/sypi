import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { forgettingMarks } from "../../../../../apps/sypi/src/features/changes-review/review.ts";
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
    const control = privates.track(raw, { sessionId: undefined });
    await journal.admit({ scope: scopeOf("older"), payload: { text: "saved before" } });
    await control.newSession?.();
    await journal.admit({ scope: scopeOf("started"), payload: { text: "typed in this run" } });
    const message = (await privates.erase(control))?.message;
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
  expect(result.message).toContain("its messages are deleted");
  expect(result.started).toBeUndefined();
  expect(result.older).toBeDefined();
});

it("closing a private session drops the review marks that name its files", async () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-marks-"));
  const marks = join(home, "changes-review.json");
  try {
    writeFileSync(marks, JSON.stringify({ new: { a: "kept" }, older: { b: "kept" } }));
    const raw = {
      newSession: async () => ({ ok: true as const, sessionId: "new" }),
      library: { remove: async () => ({ ok: true as const }) },
    } as unknown as RuntimeControl;
    const privates = privateSessions(() => true);
    const control = privates.track(forgettingMarks(raw, home), { sessionId: "new" });
    await control.newSession?.();
    await privates.erase(control);
    expect(JSON.parse(readFileSync(marks, "utf8"))).toEqual({ older: { b: "kept" } });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("an ordinary run keeps the session it started", async () => {
  const result = await run(false);
  expect(result.started).toBeDefined();
  expect(result.older).toBeDefined();
});

it("erases sessions started, forked and handed off after the runtime attached", async () => {
  const saved: string[] = [];
  const removed: string[] = [];
  const made = async (sessionId: string) => {
    saved.push(sessionId);
    return { ok: true as const, sessionId };
  };
  // What the client wraps before the runtime attaches has none of these yet.
  const raw: Record<string, unknown> = {};
  const privates = privateSessions(() => true);
  const control = privates.track(raw as unknown as RuntimeControl, { sessionId: undefined });
  Object.assign(raw, {
    newSession: () => made(saved.includes("new") ? "away" : "new"),
    fork: { fork: () => made("forked") },
    handoff: { start: () => made("handed-off") },
    library: {
      async remove({ id }: { id: string }) {
        removed.push(id);
        return { ok: true as const };
      },
    },
  });
  await control.newSession?.();
  await control.fork?.fork({} as never);
  await control.handoff?.start({} as never);
  expect(await privates.erase(control)).toEqual({
    kept: false,
    message: expect.stringContaining("its messages are deleted"),
  });
  expect(removed).toEqual(["new", "forked", "handed-off"]);
});
