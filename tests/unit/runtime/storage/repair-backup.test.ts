import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  openJournal,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";

let root = "";
let path = "";
let backup = "";
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-repair-"));
  path = join(root, "journal.sqlite");
  backup = `${path}.before-turn-repair`;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const scopeOf = (sessionId: string) => ({
  identity: { runtimeId: "runtime", historyId: "history", sessionId },
  clientId: "client",
  submissionId: "turn",
});

async function opened<T>(use: (journal: PrivateJournal) => Promise<T>): Promise<T> {
  const journal = await openJournal(path);
  try {
    return await use(journal);
  } finally {
    await journal.close();
  }
}

/** Leaves one turn running with an unanswered call, as a killed runtime does. */
const interrupt = (sessionId: string): Promise<void> =>
  opened(async (journal) => {
    const scope = scopeOf(sessionId);
    const admitted = await journal.admit({
      scope,
      payload: {},
      enqueue: {
        profileId: "profile",
        message: { text: sessionId },
        selectionRevision: "selection:1",
        references: {},
      },
    });
    await journal.transitionQueue({
      scope,
      expectedVersion: admitted.sequence,
      state: "running",
    });
    await journal.conversation.appendRecord({
      ...scope,
      profileId: "profile",
      recordId: `user-${sessionId}`,
      kind: "user-message",
      content: { text: sessionId },
    });
    await journal.recordIntent(scope, "call-1", { kind: "tool" });
  });

const stateOf = (sessionId: string) =>
  opened(async (journal) => (await journal.readQueue(scopeOf(sessionId)))?.state);

function statesIn(file: string): string[] {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database
      .prepare("SELECT state FROM journal_queue_v3")
      .all()
      .map((row) => String(row["state"]));
  } finally {
    database.close();
  }
}

it("keeps one private copy of the journal from before the first repair", async () => {
  await opened(() => Promise.resolve());
  expect(existsSync(backup)).toBe(false);

  await interrupt("first");
  expect(existsSync(backup)).toBe(false);
  expect(await stateOf("first")).toBe("cancelled");
  expect(statesIn(backup)).toEqual(["running"]);
  expect(statSync(backup).mode & 0o777).toBe(0o600);

  await interrupt("second");
  expect(await stateOf("second")).toBe("cancelled");
  expect(statesIn(backup)).toEqual(["running"]);
});

it("rewrites nothing while no copy can be made, and repairs on a later open", async () => {
  await interrupt("first");
  // A folder in the place of the partial copy makes the copy fail.
  const blocker = `${backup}.${process.pid}.partial`;
  mkdirSync(blocker);
  expect(await stateOf("first")).toBe("running");
  expect(existsSync(backup)).toBe(false);
  rmSync(blocker, { recursive: true });
  expect(await stateOf("first")).toBe("cancelled");
  expect(existsSync(backup)).toBe(true);
});

it("deletes a session whose closed turn has an unanswered call, and the copy that holds it", async () => {
  await interrupt("gone");
  const result = await opened(async (journal) => {
    // The turn is closed at open; only then may its unanswered call stop blocking the delete.
    expect(existsSync(backup)).toBe(true);
    return journal.deleteSession(scopeOf("gone").identity);
  });
  expect(result).toEqual({ status: "deleted" });
  expect(existsSync(backup)).toBe(false);
});

it("removes the copy once it is old", async () => {
  await interrupt("first");
  await stateOf("first");
  const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  utimesSync(backup, old, old);
  await opened(() => Promise.resolve());
  expect(existsSync(backup)).toBe(false);
});
