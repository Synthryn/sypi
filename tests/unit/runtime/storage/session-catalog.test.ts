import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { expect, it } from "vitest";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  type SessionCatalogQuery,
  type SessionCatalogRow,
} from "../../../../packages/protocol/src/session-catalog.ts";
import {
  openJournal,
  type PrivateJournal,
  type ConversationScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  assertJournalSchemaVersion,
  upgradeJournalSchema,
} from "../../../../packages/runtime/src/storage/journal/schema.ts";

const collection = { runtimeId: "runtime", historyId: "history", clientId: "client" };
function scope(sessionId: string, profileId = "profile-a"): ConversationScope {
  return {
    identity: { runtimeId: collection.runtimeId, historyId: collection.historyId, sessionId },
    clientId: collection.clientId,
    submissionId: "first",
    profileId,
  };
}
async function save(journal: PrivateJournal, target: ConversationScope) {
  await journal.admit({ scope: target, payload: { text: "private admission sentinel" } });
  await journal.conversation.appendRecord({
    ...target,
    recordId: "user",
    kind: "user-message",
    content: { text: "private conversation sentinel" },
  });
}
async function collect(journal: PrivateJournal, query: SessionCatalogQuery) {
  const rows: SessionCatalogRow[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await journal.pageSessionCatalog(collection, query, cursor);
    expect(page.sessions.length).toBeLessThanOrEqual(32);
    expect(cursors.has(page.cursor)).toBe(false);
    cursors.add(page.cursor);
    rows.push(...page.sessions);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return rows;
}

it("session metadata upgrades version seven without changing execution or conversation state", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-catalogue-upgrade-"));
  const path = join(directory, "journal.sqlite");
  let journal: PrivateJournal | undefined;
  try {
    journal = await openJournal(path);
    const target = scope("preserved");
    await save(journal, target);
    await journal.recordIntent(target, "unknown", { operation: "must not replay" });
    const submission = await journal.readSubmission(target);
    await journal.close();
    journal = undefined;
    const old = new DatabaseSync(path);
    let records: Record<string, SQLOutputValue>[];
    try {
      // The seven-format fixture retains the unchanged execution/conversation schema and real rows.
      old.exec(
        "DROP INDEX conversation_records_display_sequence_v9; DROP INDEX conversation_records_display_anchor_v9; DROP INDEX journal_queue_events_dispatch_v10; DROP INDEX journal_effects_dispatch_v10; DROP TABLE session_home_v2",
      );
      old.exec(
        "DROP TABLE session_catalogue_v1; DELETE FROM journal_meta WHERE key = 'session_catalogue_revision'; UPDATE journal_meta SET value = 'journal-candidate-v7-child-work' WHERE key = 'format'",
      );
      records = old.prepare("SELECT * FROM conversation_records_v1 ORDER BY sequence").all();
      const interrupted = new Proxy(old, {
        get(targetDb, key) {
          if (key === "prepare") return targetDb.prepare.bind(targetDb);
          if (key === "exec")
            return (sql: string) => {
              if (sql.startsWith("UPDATE journal_meta"))
                throw new Error("injected migration interruption");
              return targetDb.exec(sql);
            };
          return Reflect.get(targetDb, key, targetDb);
        },
      });
      expect(() => upgradeJournalSchema(interrupted)).toThrow("injected migration interruption");
      expect(old.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get()).toEqual({
        value: "journal-candidate-v7-child-work",
      });
      expect(
        old.prepare("SELECT name FROM sqlite_schema WHERE name = 'session_catalogue_v1'").get(),
      ).toBeUndefined();
      expect(
        old
          .prepare("SELECT value FROM journal_meta WHERE key = 'session_catalogue_revision'")
          .get(),
      ).toBeUndefined();
      expect(old.prepare("SELECT * FROM conversation_records_v1 ORDER BY sequence").all()).toEqual(
        records,
      );
    } finally {
      old.close();
    }
    journal = await openJournal(path);
    expect(await journal.readSubmission(target)).toEqual(submission);
    const page = await journal.pageSessionCatalog(collection, DEFAULT_SESSION_CATALOG_QUERY);
    expect(page.sessions).toMatchObject([
      {
        identity: target.identity,
        profileId: target.profileId,
        recovery: "outcome-unknown",
        metadata: { title: null, pinned: false, archived: false, revision: "0" },
      },
    ]);
    await journal.close();
    journal = undefined;
    const upgraded = new DatabaseSync(path, { readOnly: true });
    try {
      const format = upgraded
        .prepare("SELECT value FROM journal_meta WHERE key = 'format'")
        .get()?.["value"];
      expect(assertJournalSchemaVersion(format)).toBe(11);
      expect(() => assertJournalSchemaVersion(format, 7)).toThrow(Error);
      expect(
        upgraded.prepare("SELECT * FROM conversation_records_v1 ORDER BY sequence").all(),
      ).toEqual(records);
      expect(upgraded.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      upgraded.close();
    }
  } finally {
    await journal?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("session catalogue orders and searches300 sessions without loading transcripts", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-catalogue-pages-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    // One chain per session, all in flight: the worker drains its queue back to back instead of
    // waiting on a round trip per write, so a loaded runner times the catalogue, not the seeding.
    await Promise.all(
      Array.from({ length: 300 }, async (_, index) => {
        const target = scope(
          `session-${String(index).padStart(3, "0")}`,
          index % 2 ? "profile-b" : "profile-a",
        );
        await save(journal, target);
        expect(
          (
            await journal.updateSessionMetadata(collection, target.identity, "0", {
              title: `Topic ${String(index).padStart(3, "0")}`,
              pinned: [1, 150, 299].includes(index),
              archived: index === 20 || index === 21,
            })
          ).status,
        ).toBe("updated");
      }),
    );
    const query = { ...DEFAULT_SESSION_CATALOG_QUERY, order: "title" as const };
    const rows = await collect(journal, query);
    const pinned = [1, 150, 299];
    const expected = [
      ...pinned,
      ...Array.from({ length: 300 }, (_, index) => index).filter(
        (index) => !pinned.includes(index) && index !== 20 && index !== 21,
      ),
    ].map((index) => `session-${String(index).padStart(3, "0")}`);
    expect(rows.map((row) => row.identity.sessionId)).toEqual(expected);
    expect(JSON.stringify(rows)).not.toContain("private conversation sentinel");
    expect(JSON.stringify(rows)).not.toContain("private admission sentinel");
    expect(
      (await collect(journal, { ...query, title: "tOpIc 15" })).map(
        (row) => row.identity.sessionId,
      ),
    ).toEqual(Array.from({ length: 10 }, (_, index) => `session-${150 + index}`));
    expect(
      (await collect(journal, { ...query, view: "archived" })).map((row) => row.identity.sessionId),
    ).toEqual(["session-020", "session-021"]);
    expect(
      (await collect(journal, { ...query, pinnedOnly: true, profileId: "profile-a" })).map(
        (row) => row.identity.sessionId,
      ),
    ).toEqual(["session-150"]);
    const unicode = [
      ["ascii", "Unicode A"],
      ["bmp", "Unicode \uE000"],
      ["smp", "Unicode 𐀀"],
      ["emoji", "Unicode 😀"],
    ] as const;
    for (const [id, title] of unicode) {
      const target = scope(id);
      await save(journal, target);
      await journal.updateSessionMetadata(collection, target.identity, "0", {
        title,
        pinned: false,
        archived: false,
      });
    }
    expect(
      (await collect(journal, { ...query, title: "UNICODE" })).map((row) => row.identity.sessionId),
    ).toEqual(["ascii", "bmp", "smp", "emoji"]);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("metadata writes and cursors reject stale or foreign identity without replay", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-catalogue-conflicts-"));
  const path = join(directory, "journal.sqlite");
  let journal = await openJournal(path);
  try {
    for (let index = 0; index < 40; index++)
      await save(journal, scope(`saved-${String(index).padStart(2, "0")}`));
    const target = scope("saved-39");
    await journal.recordIntent(target, "pending", {
      operation: "external operation must not replay",
    });
    const before = await journal.readSubmission(target);
    const sequence = await journal.lastSequence();
    const page = await journal.pageSessionCatalog(collection, DEFAULT_SESSION_CATALOG_QUERY);
    if (!page.nextCursor) throw new Error("fixture requires a second catalogue page");
    await expect(
      journal.pageSessionCatalog(
        { ...collection, historyId: "foreign" },
        DEFAULT_SESSION_CATALOG_QUERY,
        page.nextCursor,
      ),
    ).rejects.toMatchObject({ name: "TypeError" });
    await expect(
      journal.pageSessionCatalog(
        collection,
        { ...DEFAULT_SESSION_CATALOG_QUERY, pinnedOnly: true },
        page.nextCursor,
      ),
    ).rejects.toMatchObject({ name: "TypeError" });
    await expect(
      journal.updateSessionMetadata(collection, { ...target.identity, historyId: "foreign" }, "0", {
        title: "Foreign",
        pinned: true,
        archived: true,
      }),
    ).rejects.toMatchObject({ name: "TypeError" });
    expect(
      await journal.updateSessionMetadata(
        collection,
        { ...target.identity, sessionId: "absent" },
        "0",
        { title: "Absent", pinned: true, archived: true },
      ),
    ).toEqual({ status: "not-found" });
    const updated = await journal.updateSessionMetadata(collection, target.identity, "0", {
      title: "Named",
      pinned: true,
      archived: false,
    });
    expect(updated).toMatchObject({
      status: "updated",
      metadata: { title: "Named", pinned: true, archived: false, revision: "1" },
    });
    expect(
      await journal.updateSessionMetadata(collection, target.identity, "0", {
        title: "Lost update",
        pinned: false,
        archived: true,
      }),
    ).toEqual({
      status: "conflict",
      metadata: { title: "Named", pinned: true, archived: false, revision: "1" },
    });
    await expect(
      journal.pageSessionCatalog(collection, DEFAULT_SESSION_CATALOG_QUERY, page.nextCursor),
    ).rejects.toMatchObject({ name: "SessionCatalogChangedError" });
    expect(await journal.lastSequence()).toBe(sequence);
    expect(await journal.readSubmission(target)).toEqual(before);
    const archived = await journal.updateSessionMetadata(collection, target.identity, "1", {
      title: "Named",
      pinned: true,
      archived: true,
    });
    expect(archived.status).toBe("updated");
    expect(
      (await collect(journal, DEFAULT_SESSION_CATALOG_QUERY)).some(
        (row) => row.identity.sessionId === target.identity.sessionId,
      ),
    ).toBe(false);
    await journal.close();
    journal = await openJournal(path);
    const retained = await journal.pageSessionCatalog(collection, {
      ...DEFAULT_SESSION_CATALOG_QUERY,
      view: "archived",
      pinnedOnly: true,
    });
    expect(
      retained.sessions.map((row) => ({ identity: row.identity, metadata: row.metadata })),
    ).toEqual([
      {
        identity: target.identity,
        metadata: { title: "Named", pinned: true, archived: true, revision: "2" },
      },
    ]);
    expect(await journal.readSubmission(target)).toEqual(before);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("the catalogue counts a session's user and assistant messages, not its tool records", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-catalogue-count-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    const target = scope("counted");
    await save(journal, target);
    await journal.conversation.appendRecord({
      ...target,
      recordId: "reply",
      kind: "assistant-message",
      content: { text: "answer" },
      provider: { providerId: "synthetic-provider", accountBindingId: "synthetic-account" },
    });
    const effect = { identity: target.identity, clientId: target.clientId, submissionId: "first" };
    await journal.recordIntent(effect, "tool", { operation: "read" });
    await journal.recordResult(effect, "tool", "completed");
    await journal.conversation.appendRecord({
      ...target,
      recordId: "tool-result",
      kind: "tool-result",
      effectId: "tool",
      content: { text: "output" },
    });
    const rows = await collect(journal, { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" });
    expect(rows.map((row) => row.messages)).toEqual([2]);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
