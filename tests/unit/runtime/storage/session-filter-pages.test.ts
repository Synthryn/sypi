import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  openJournal,
  type ConversationScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  parseSessionFilter,
  parseFilteredSessionRows,
} from "../../../../packages/runtime/src/storage/session-filter-pages.ts";

const collection = { runtimeId: "runtime", historyId: "history", clientId: "client" };
const all = { profileId: null, recovery: null };
function target(sessionId: string, submissionId = "first", profileId = "saved"): ConversationScope {
  return {
    identity: { runtimeId: collection.runtimeId, historyId: collection.historyId, sessionId },
    clientId: collection.clientId,
    submissionId,
    profileId,
  };
}
async function save(journal: Awaited<ReturnType<typeof openJournal>>, scope: ConversationScope) {
  await journal.admit({ scope, payload: { text: "private-payload-sentinel" } });
  await journal.conversation.appendRecord({
    ...scope,
    recordId: "user",
    kind: "user-message",
    content: { text: "private-content-sentinel" },
  });
}

// Two full pages of 32 and a part of a third.
const SESSIONS = 70;
const newest = `session-0${SESSIONS - 1}`;

it("filtered sessions use latest saved profile and recovery across collection", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-filters-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    for (let index = 0; index < SESSIONS; index++)
      await save(journal, target(`session-${String(index).padStart(3, "0")}`));
    const changed = target(newest, "second", "\uFEFF Exact 😀 ");
    await save(journal, changed);
    await journal.recordIntent(changed, "effect", { text: "private-operation-sentinel" });
    const exact = { profileId: changed.profileId, recovery: "outcome-unknown" as const };
    const filtered = await journal.pageFilteredSessions(collection, exact);
    expect(filtered.sessions).toEqual([
      {
        sessionId: newest,
        submissionId: "second",
        admissionSequence: String(SESSIONS + 1),
        profileId: changed.profileId,
        recovery: "outcome-unknown",
      },
    ]);
    expect(
      (await journal.pageFilteredSessions(collection, { profileId: " Exact 😀 ", recovery: null }))
        .sessions,
    ).toEqual([]);
    const first = await journal.pageFilteredSessions(collection, all);
    expect(first.sessions).toHaveLength(32);
    await save(journal, target("zz-late"));
    await save(journal, target("session-000", "late-replacement", "other"));
    await journal.recordResult(changed, "effect", "completed");
    expect(
      (await journal.pageFilteredSessions(collection, exact, filtered.cursor)).sessions,
    ).toEqual([]);
    expect(
      (
        await journal.pageFilteredSessions(collection, {
          profileId: changed.profileId,
          recovery: "completed",
        })
      ).sessions[0]?.recovery,
    ).toBe("completed");
    const replay = await journal.pageFilteredSessions(collection, all, first.cursor);
    expect(replay.sessions.map((row) => row.sessionId)).toEqual(
      first.sessions.map((row) => row.sessionId),
    );
    const rows = [...replay.sessions];
    let cursor = replay.nextCursor;
    while (cursor) {
      const next = await journal.pageFilteredSessions(collection, all, cursor);
      rows.push(...next.sessions);
      cursor = next.nextCursor;
    }
    expect(rows).toHaveLength(SESSIONS);
    expect(new Set(rows.map((row) => row.sessionId)).size).toBe(SESSIONS);
    expect(rows.at(-1)).toMatchObject({
      sessionId: "session-000",
      submissionId: "first",
      profileId: "saved",
    });
    expect(JSON.stringify(rows)).not.toContain("private-");
    await journal.recordIntent(changed, "failure", null);
    await journal.recordResult(changed, "failure", "failed");
    expect(
      (await journal.pageFilteredSessions(collection, { profileId: null, recovery: "terminal" }))
        .sessions[0]?.sessionId,
    ).toBe(newest);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("filtered session cursors bind filters scope cut and reader", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-filter-cursors-"));
  const path = join(directory, "journal.sqlite");
  let journal = await openJournal(path);
  try {
    await save(journal, target("session"));
    const first = await journal.pageFilteredSessions(collection, all);
    expect(first.sessions).toHaveLength(1);
    for (const foreign of [
      { ...collection, runtimeId: "other" },
      { ...collection, historyId: "other" },
      { ...collection, clientId: "other" },
    ])
      await expect(journal.pageFilteredSessions(foreign, all, first.cursor)).rejects.toThrow(
        "cursor",
      );
    for (const filter of [
      { profileId: "saved", recovery: null },
      { profileId: null, recovery: "pending" as const },
    ])
      await expect(journal.pageFilteredSessions(collection, filter, first.cursor)).rejects.toThrow(
        "cursor",
      );
    const foreignPurpose = await journal.pageSubmissions(
      target("session").identity,
      collection.clientId,
    );
    for (const cursor of [foreignPurpose.cursor, "", "a.b", `${first.cursor.slice(0, -1)}!`])
      await expect(journal.pageFilteredSessions(collection, all, cursor)).rejects.toThrow("cursor");
    const database = new DatabaseSync(path);
    try {
      database.prepare("UPDATE journal_meta SET value = '0' WHERE key = 'last_sequence'").run();
      await expect(journal.pageFilteredSessions(collection, all, first.cursor)).rejects.toThrow(
        "future",
      );
      database.prepare("UPDATE journal_meta SET value = '1' WHERE key = 'last_sequence'").run();
    } finally {
      database.close();
    }
    await journal.close();
    await expect(journal.pageFilteredSessions(collection, all, first.cursor)).rejects.toThrow(
      "journal worker is not open",
    );
    journal = await openJournal(path);
    await expect(journal.pageFilteredSessions(collection, all, first.cursor)).rejects.toThrow(
      "cursor",
    );
    expect((await journal.pageFilteredSessions(collection, all)).sessions).toHaveLength(1);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("filtered sessions preserve missing profile provenance and reject conflicting metadata", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-filter-metadata-"));
  const path = join(directory, "journal.sqlite");
  const journal = await openJournal(path);
  // Inject already-corrupt metadata; production writes still enforce their own foreign keys.
  const database = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  try {
    await journal.admit({ scope: target("legacy"), payload: null });
    expect((await journal.pageFilteredSessions(collection, all)).sessions).toEqual([
      {
        sessionId: "legacy",
        submissionId: "first",
        admissionSequence: "1",
        profileId: null,
        recovery: "pending",
      },
    ]);
    const excluding = { profileId: "absent", recovery: "completed" as const };
    const lowCut = await journal.pageFilteredSessions(collection, excluding);
    expect(lowCut.sessions).toEqual([]);
    await save(journal, target("saved", "first", "\uFEFF Exact 😀 "));
    expect(
      (await journal.pageFilteredSessions(collection, all)).sessions.find(
        (row) => row.sessionId === "legacy",
      )?.profileId,
    ).toBeNull();
    expect(
      (await journal.pageFilteredSessions(collection, { profileId: "saved", recovery: null }))
        .sessions,
    ).toEqual([]);
    expect(
      (
        await journal.pageFilteredSessions(collection, {
          profileId: "\uFEFF Exact 😀 ",
          recovery: null,
        })
      ).sessions,
    ).toHaveLength(1);
    database
      .prepare(
        "UPDATE conversation_submissions_v1 SET admission_sequence = '1' WHERE session_id = 'saved'",
      )
      .run();
    await expect(
      journal.pageFilteredSessions(collection, { profileId: "absent", recovery: null }),
    ).rejects.toThrow("invalid filtered session metadata");
    database
      .prepare(
        "UPDATE conversation_submissions_v1 SET admission_sequence = '2' WHERE session_id = 'saved'",
      )
      .run();
    database
      .prepare(
        "UPDATE conversation_submissions_v1 SET profile_id = CAST(X'FF' AS TEXT) WHERE session_id = 'saved'",
      )
      .run();
    await expect(
      journal.pageFilteredSessions(collection, { profileId: "absent", recovery: null }),
    ).rejects.toThrow("invalid filtered session metadata");
    database
      .prepare(
        "UPDATE conversation_submissions_v1 SET profile_id = 'saved' WHERE session_id = 'saved'",
      )
      .run();
    database
      .prepare(
        "UPDATE journal_submissions SET admission_sequence = '1' || char(0) || 'x' WHERE session_id = 'legacy'",
      )
      .run();
    const nulRefusal = journal.pageFilteredSessions(collection, excluding, lowCut.cursor);
    await expect(nulRefusal).rejects.toBeInstanceOf(Error);
    await expect(nulRefusal).rejects.toMatchObject({
      name: "Error",
      message: "invalid filtered session metadata",
    });
    database
      .prepare(
        "UPDATE journal_submissions SET admission_sequence = '01' WHERE session_id = 'legacy'",
      )
      .run();
    await expect(journal.pageFilteredSessions(collection, all)).rejects.toThrow(
      "invalid filtered session metadata",
    );
    const good = {
      sessionId: "😀",
      submissionId: "\uFEFFrequest",
      admissionSequence: "9007199254740993",
      profileId: null,
      recovery: "pending",
    };
    expect(parseFilteredSessionRows([good])).toHaveLength(1);
    for (const row of [
      { ...good, admissionSequence: "01" },
      { ...good, admissionSequence: "0" },
      { ...good, sessionId: "\uD800" },
      { ...good, profileId: "é".repeat(129) },
      { ...good, submissionId: "bad\0id" },
      { ...good, recovery: "failed" },
      { ...good, extra: true },
    ])
      expect(() => parseFilteredSessionRows([row])).toThrow("invalid filtered session metadata");
    expect(() => parseFilteredSessionRows([good, good])).toThrow(
      "invalid filtered session metadata",
    );
    expect(parseSessionFilter({ profileId: "\uFEFF Exact 😀 ", recovery: null })?.profileId).toBe(
      "\uFEFF Exact 😀 ",
    );
    for (const filter of [
      { profileId: "", recovery: null },
      { profileId: "\uD800", recovery: null },
      { profileId: null, recovery: "failed" },
      { profileId: null, recovery: null, extra: true },
    ])
      expect(parseSessionFilter(filter)).toBeUndefined();
  } finally {
    database.close();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
