import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import {
  openJournal,
  type ConversationScope,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";

const collection = { runtimeId: "runtime", historyId: "history", clientId: "client" };
const identity = (sessionId: string) => ({
  runtimeId: collection.runtimeId,
  historyId: collection.historyId,
  sessionId,
});
const turn = (sessionId: string, submissionId: string): ConversationScope => ({
  identity: identity(sessionId),
  clientId: collection.clientId,
  submissionId,
  profileId: "profile-a",
});

let directory: string | undefined;
let journal: PrivateJournal | undefined;
const path = (): string => join(directory ?? "", "journal.sqlite");
async function open(): Promise<PrivateJournal> {
  directory ??= mkdtempSync(join(realpathSync(tmpdir()), "sypi-context-ops-"));
  journal = await openJournal(path());
  return journal;
}
afterEach(async () => {
  await journal?.close();
  journal = undefined;
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

/** One finished turn: the question and its reply; `done: false` leaves the turn running. */
async function exchange(j: PrivateJournal, scope: ConversationScope, done = true): Promise<void> {
  await j.admit({ scope, payload: { text: `question ${scope.submissionId}` } });
  await j.conversation.appendRecord({
    ...scope,
    recordId: `user-${scope.submissionId}`,
    kind: "user-message",
    content: { text: `question ${scope.submissionId}` },
  });
  await j.conversation.appendRecord({
    ...scope,
    recordId: `assistant-${scope.submissionId}`,
    kind: "assistant-message",
    content: { text: `answer ${scope.submissionId}` },
    provider: { providerId: "provider", accountBindingId: "account" },
  });
  if (done) await j.conversation.completeSubmission(scope);
}

const recordIds = async (j: PrivateJournal, scope: ConversationScope): Promise<string[]> =>
  (
    await j.conversation.captureRequestCut({
      ...scope,
      requestId: `request-${scope.submissionId}`,
      providerId: "provider",
      accountBindingId: "account",
    })
  ).records.map((record) => record.recordId);

describe("context drop and clear", () => {
  it("leaves a dropped turn out of the next request cut but keeps it stored and listed", async () => {
    const j = await open();
    const session = "chat";
    await exchange(j, turn(session, "a"));
    await exchange(j, turn(session, "b"));
    const next = turn(session, "c");
    await j.admit({ scope: next, payload: { text: "next" } });
    await j.conversation.appendRecord({
      ...next,
      recordId: "user-c",
      kind: "user-message",
      content: { text: "next" },
    });

    expect(await j.dropContext(identity(session), "a")).toEqual({ ok: true, dropped: 2 });

    // The cut that the next request is built from no longer carries turn a, and still carries b.
    expect(await recordIds(j, next)).toEqual(["user-b", "assistant-b", "user-c"]);
    // Nothing was deleted: the viewer still lists turn a, marked dropped.
    const blocks = await j.readContextBlocks(identity(session));
    expect(blocks.filter((block) => block.turn === "a").map((block) => block.dropped)).toEqual([
      true,
      true,
    ]);
    const turnB = blocks.filter((block) => block.turn === "b");
    expect(turnB).toHaveLength(2);
    expect(turnB.every((block) => !block.dropped)).toBe(true);
    // Turns a and b, and at least the user line of turn c.
    expect(blocks.length).toBeGreaterThanOrEqual(5);
    expect(blocks.every((block) => block.tokens === Math.ceil(block.bytes / 4))).toBe(true);
  });

  it("drops only a finished turn: a running turn is refused, a finished one is allowed", async () => {
    const j = await open();
    await exchange(j, turn("chat", "done"));
    await exchange(j, turn("chat", "running"), false);
    const refused = await j.dropContext(identity("chat"), "running");
    expect(refused.ok).toBe(false);
    expect(await j.dropContext(identity("chat"), "done")).toMatchObject({ ok: true });
  });

  it("clear drops every finished turn and keeps the title, pin and stored messages", async () => {
    const j = await open();
    await exchange(j, turn("chat", "a"));
    await exchange(j, turn("chat", "b"));
    await exchange(j, turn("other", "x"));
    const named = await j.updateSessionMetadata(collection, identity("chat"), "0", {
      title: "Keep this name",
      pinned: true,
      archived: false,
    });
    expect(named.status).toBe("updated");

    expect(await j.dropContext(identity("chat"), null)).toMatchObject({ ok: true, dropped: 4 });

    const next = turn("chat", "c");
    await j.admit({ scope: next, payload: { text: "after clear" } });
    await j.conversation.appendRecord({
      ...next,
      recordId: "user-c",
      kind: "user-message",
      content: { text: "after clear" },
    });
    expect(await recordIds(j, next)).toEqual(["user-c"]);
    const page = await j.pageSessionCatalog(collection, DEFAULT_SESSION_CATALOG_QUERY);
    const row = page.sessions.find((entry) => entry.identity.sessionId === "chat");
    expect(row?.metadata).toMatchObject({ title: "Keep this name", pinned: true });
    expect((await j.readContextBlocks(identity("chat"))).length).toBeGreaterThanOrEqual(4);
    // The other session's context is untouched.
    const other = turn("other", "y");
    await j.admit({ scope: other, payload: { text: "y" } });
    await j.conversation.appendRecord({
      ...other,
      recordId: "user-y",
      kind: "user-message",
      content: { text: "y" },
    });
    expect(await recordIds(j, other)).toEqual(["user-x", "assistant-x", "user-y"]);
  });
});

describe("session delete", () => {
  it("removes the session from the listing and from storage, and leaves the others", async () => {
    let j = await open();
    await exchange(j, turn("gone", "a"));
    await exchange(j, turn("kept", "b"));
    expect(
      (await j.pageSessionCatalog(collection, DEFAULT_SESSION_CATALOG_QUERY)).sessions,
    ).toHaveLength(2);

    await j.stampProviderRequest(identity("gone"), 1_000);
    await j.stampProviderRequest(identity("kept"), 1_000);
    expect(await j.deleteSession(identity("gone"))).toEqual({ status: "deleted" });
    expect(await j.deleteSession(identity("gone"))).toEqual({ status: "not-found" });

    const ids = async () =>
      (await j.pageSessionCatalog(collection, DEFAULT_SESSION_CATALOG_QUERY)).sessions.map(
        (entry) => entry.identity.sessionId,
      );
    expect(await ids()).toEqual(["kept"]);
    expect(await j.readContextBlocks(identity("gone"))).toEqual([]);
    expect((await j.readContextBlocks(identity("kept"))).length).toBe(2);
    expect(await j.readSubmission(turn("gone", "a"))).toBeUndefined();
    // The last-request time went with it, so a recreated id is never told cold; the kept chat's stays.
    expect(await j.stampProviderRequest(identity("gone"), 2_000)).toBeUndefined();
    expect(await j.stampProviderRequest(identity("kept"), 2_000)).toBe(1_000);

    // Storage really lost it: a fresh open (which re-checks the journal) sees the same.
    await j.close();
    j = await open();
    expect(await ids()).toEqual(["kept"]);
    expect(await j.readSubmission(turn("gone", "a"))).toBeUndefined();
    // The journal keeps working after the purge; later work is admitted past the old counters.
    await exchange(j, turn("later", "c"));
    expect((await ids()).toSorted()).toEqual(["kept", "later"]);
  });

  it("refuses to delete a session with unfinished work, and deletes it once that is done", async () => {
    const j = await open();
    // A queue row that is running.
    const queued = turn("busy", "q");
    await j.admit({
      scope: queued,
      payload: { text: "queued" },
      enqueue: {
        profileId: "profile-a",
        message: { text: "queued" },
        selectionRevision: "selection",
        references: {},
      },
    });
    const receipt = await j.readQueue(queued);
    if (!receipt) throw new Error("queue row missing");
    const running = await j.transitionQueue({
      scope: queued,
      expectedVersion: receipt.version,
      state: "running",
      revalidated: true,
    });
    expect(await j.deleteSession(identity("busy"))).toMatchObject({ status: "refused" });
    await j.transitionQueue({
      scope: queued,
      expectedVersion: running.version,
      state: "completed",
    });
    await j.conversation.completeSubmission(queued).catch(() => undefined);

    // An action with no result (the turn is also unfinished, so finish it after the result).
    const effect = turn("effect", "e");
    await exchange(j, effect, false);
    await j.recordIntent(effect, "act", { op: 1 });
    expect(await j.deleteSession(identity("effect"))).toMatchObject({ status: "refused" });
    await j.recordResult(effect, "act", "completed");
    // Still refused: the turn itself is not finished.
    expect(await j.deleteSession(identity("effect"))).toMatchObject({ status: "refused" });

    // Control: once nothing is pending it deletes.
    await j.conversation.completeSubmission(effect);
    expect(await j.deleteSession(identity("effect"))).toEqual({ status: "deleted" });
  });

  it("reopens after the newest session is deleted but refuses a journal that lost its newest event", async () => {
    let j = await open();
    await exchange(j, turn("old", "a"));
    await exchange(j, turn("newest", "b"));
    expect(await j.deleteSession(identity("newest"))).toEqual({ status: "deleted" });
    await j.close();
    j = await open();
    await exchange(j, turn("later", "c"));
    await j.close();

    // Damage, not deletion: the newest event row disappears with no purge recorded.
    const db = new DatabaseSync(path());
    db.exec(
      "DELETE FROM journal_events WHERE sequence = (SELECT sequence FROM journal_events ORDER BY length(sequence) DESC, sequence DESC LIMIT 1)",
    );
    db.close();
    journal = undefined;
    await expect(openJournal(path())).rejects.toThrow("does not match its events");
  });

  it("refuses a journal that lost its newest conversation record without a delete", async () => {
    let j = await open();
    await exchange(j, turn("a", "a"));
    await j.close();
    const db = new DatabaseSync(path());
    db.exec(
      "DELETE FROM conversation_records_v1 WHERE sequence = (SELECT sequence FROM conversation_records_v1 ORDER BY length(sequence) DESC, sequence DESC LIMIT 1)",
    );
    db.close();
    journal = undefined;
    await expect(openJournal(path())).rejects.toThrow("does not match its records");
  });
});
