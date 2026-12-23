import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  openJournal,
  type ConversationScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { parseConversationAdmissions } from "../../../../packages/runtime/src/storage/conversation-admissions.ts";

const scope: ConversationScope = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  clientId: "client",
  submissionId: "submission",
  profileId: "profile",
};

async function record(journal: Awaited<ReturnType<typeof openJournal>>, target: ConversationScope) {
  await journal.admit({ scope: target, payload: { text: "private-payload" } });
  await journal.conversation.appendRecord({
    ...target,
    recordId: "user",
    kind: "user-message",
    content: { text: "private-content" },
  });
}

it("canonical admission pages retain scope and a stable admission cut", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admission-pages-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    const targets = Array.from({ length: 65 }, (_, index) => ({
      ...scope,
      submissionId: `submission-${index}`,
      profileId: `profile-${index % 2}`,
    }));
    for (const target of targets) await record(journal, target);
    const foreign = [
      { ...scope, identity: { ...scope.identity, runtimeId: "other-runtime" } },
      { ...scope, identity: { ...scope.identity, historyId: "other-history" } },
      { ...scope, identity: { ...scope.identity, sessionId: "other-session" } },
      { ...scope, clientId: "other-client" },
    ];
    for (const target of foreign) await record(journal, target);
    await journal.admit({ scope: { ...scope, submissionId: "journal-only" }, payload: null });
    const first = await journal.pageConversationAdmissions(scope.identity, scope.clientId);
    expect(first.admissions).toHaveLength(32);
    expect(first.admissions[0]).toMatchObject({
      submissionId: "submission-64",
      profileId: "profile-0",
      completion: "incomplete",
    });
    await record(journal, { ...scope, submissionId: "newer" });
    const latest = targets.at(-1);
    if (!latest) throw new Error("expected the latest canonical admission fixture");
    await journal.conversation.completeSubmission(latest);
    const replay = await journal.pageConversationAdmissions(
      scope.identity,
      scope.clientId,
      first.cursor,
    );
    expect(replay.admissions.map((row) => row.submissionId)).toEqual(
      first.admissions.map((row) => row.submissionId),
    );
    expect(replay.admissions[0]?.completion).toBe("completed");
    expect(replay.cursor).toBe(first.cursor);
    const second = await journal.pageConversationAdmissions(
      scope.identity,
      scope.clientId,
      first.nextCursor,
    );
    const third = await journal.pageConversationAdmissions(
      scope.identity,
      scope.clientId,
      second.nextCursor,
    );
    expect(second.admissions).toHaveLength(32);
    expect(third.admissions).toHaveLength(1);
    expect(third.nextCursor).toBeUndefined();
    expect(
      [...first.admissions, ...second.admissions, ...third.admissions].map(
        (row) => row.submissionId,
      ),
    ).toEqual(targets.toReversed().map((target) => target.submissionId));
    expect(
      (await journal.pageConversationAdmissions(scope.identity, scope.clientId)).admissions[0]
        ?.submissionId,
    ).toBe("newer");
    for (const target of foreign) {
      expect(
        (await journal.pageConversationAdmissions(target.identity, target.clientId)).admissions[0]
          ?.submissionId,
      ).toBe(target.submissionId);
      await expect(
        journal.pageConversationAdmissions(target.identity, target.clientId, first.cursor),
      ).rejects.toThrow("conversation admission cursor");
    }
    const empty = await journal.pageConversationAdmissions(
      { ...scope.identity, sessionId: "empty" },
      scope.clientId,
    );
    expect(empty.admissions).toEqual([]);
    expect(empty.cursor).toBeTypeOf("string");
    expect(
      await journal.pageConversationAdmissions(
        { ...scope.identity, sessionId: "empty" },
        scope.clientId,
        empty.cursor,
      ),
    ).toEqual(empty);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("canonical admission cursors reject forged foreign and reopened readers", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admission-cursors-"));
  const path = join(directory, "journal.sqlite");
  let journal = await openJournal(path);
  try {
    await record(journal, scope);
    const page = await journal.pageConversationAdmissions(scope.identity, scope.clientId);
    const text = await journal.pageConversationText(scope);
    if (!text) throw new Error("expected stored text");
    const changed = `${page.cursor[0] === "A" ? "B" : "A"}${page.cursor.slice(1)}`;
    for (const cursor of [changed, "x".repeat(16385), text.cursor, "", "a.b"]) {
      await expect(
        journal.pageConversationAdmissions(scope.identity, scope.clientId, cursor),
      ).rejects.toThrow("conversation admission cursor");
    }
    for (const afterSequence of ["0", "999", "01", null]) {
      const payload = Buffer.from(
        JSON.stringify({
          purpose: "conversation-admissions-page-v1",
          scopeKey: JSON.stringify(["runtime", "history", "session", "client"]),
          sequenceCut: "999",
          afterSequence,
        }),
      ).toString("base64url");
      await expect(
        journal.pageConversationAdmissions(
          scope.identity,
          scope.clientId,
          `${payload}.${page.cursor.split(".")[1]}`,
        ),
      ).rejects.toThrow("conversation admission cursor");
    }
    await expect(journal.pageConversationText(scope, page.cursor)).rejects.toThrow(
      "conversation text cursor",
    );
    const database = new DatabaseSync(path);
    try {
      database.prepare("UPDATE journal_meta SET value = '0' WHERE key = 'last_sequence'").run();
      await expect(
        journal.pageConversationAdmissions(scope.identity, scope.clientId, page.cursor),
      ).rejects.toThrow("invalid conversation admission position");
      database.prepare("UPDATE journal_meta SET value = '1' WHERE key = 'last_sequence'").run();
    } finally {
      database.close();
    }
    await expect(
      journal.pageConversationAdmissions(
        { ...scope.identity, sessionId: "\uD800" },
        scope.clientId,
      ),
    ).rejects.toThrow("invalid conversation admission identity");
    const good = {
      submissionId: "😀",
      profileId: "\uFEFFprofile",
      admissionSequence: "9007199254740993",
      completion: "incomplete",
    };
    expect(
      parseConversationAdmissions([
        good,
        { ...good, submissionId: "older", admissionSequence: "9007199254740992" },
      ]),
    ).toHaveLength(2);
    for (const rows of [
      [good, good],
      [good, { ...good, submissionId: "other" }],
      [{ ...good, submissionId: "\uD800" }],
      [{ ...good, profileId: "bad\0id" }],
      [{ ...good, admissionSequence: "01" }],
      [{ ...good, admissionSequence: "0" }],
      [{ ...good, completion: "pending" }],
      [{ ...good, secret: "private" }],
    ])
      expect(parseConversationAdmissions(rows)).toBeUndefined();
    // Distinct, ordered rows: only the page limit can reject the 33rd.
    const distinct = Array.from({ length: 33 }, (_, index) => ({
      ...good,
      submissionId: `row-${index}`,
      admissionSequence: String(33 - index),
    }));
    expect(parseConversationAdmissions(distinct.slice(1))).toHaveLength(32);
    expect(parseConversationAdmissions(distinct)).toBeUndefined();
    await journal.close();
    journal = await openJournal(path);
    await expect(
      journal.pageConversationAdmissions(scope.identity, scope.clientId, page.cursor),
    ).rejects.toThrow("conversation admission cursor");
    expect(
      (await journal.pageConversationAdmissions(scope.identity, scope.clientId)).admissions,
    ).toEqual(page.admissions);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("canonical admission paging preserves stores and rejects corrupt linkage", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admission-integrity-"));
  const path = join(directory, "journal.sqlite");
  const journal = await openJournal(path);
  const database = new DatabaseSync(path);
  try {
    await record(journal, scope);
    await journal.recordIntent(scope, "effect", { text: "private-operation" });
    const snapshot = () => ({
      objects: database.prepare("SELECT * FROM sqlite_schema ORDER BY type, name").all(),
      tables: [
        "journal_meta",
        "journal_submissions",
        "journal_effects",
        "journal_events",
        "conversation_records_v1",
        "conversation_submissions_v1",
        "conversation_meta_v1",
        "conversation_cuts_v1",
      ].map((table) => database.prepare(`SELECT * FROM ${table}`).all()),
    });
    const before = snapshot();
    const page = await journal.pageConversationAdmissions(scope.identity, scope.clientId);
    expect(page.admissions).toEqual([
      {
        submissionId: "submission",
        profileId: "profile",
        admissionSequence: "1",
        completion: "incomplete",
      },
    ]);
    expect(JSON.stringify(page)).not.toContain("private-");
    expect(snapshot()).toEqual(before);
    database
      .prepare("UPDATE journal_submissions SET admission_sequence = '9007199254740993'")
      .run();
    database
      .prepare("UPDATE conversation_submissions_v1 SET admission_sequence = '9007199254740993'")
      .run();
    database
      .prepare("UPDATE journal_meta SET value = '9007199254740993' WHERE key = 'last_sequence'")
      .run();
    expect(
      (await journal.pageConversationAdmissions(scope.identity, scope.clientId)).admissions[0]
        ?.admissionSequence,
    ).toBe("9007199254740993");
    database.prepare("UPDATE journal_submissions SET admission_sequence = '1'").run();
    database.prepare("UPDATE conversation_submissions_v1 SET admission_sequence = '1'").run();
    database.prepare("UPDATE journal_meta SET value = '2' WHERE key = 'last_sequence'").run();
    // Metadata reads do not decode stored message content or effect operations.
    database.prepare("UPDATE conversation_records_v1 SET content_json = 'not-json'").run();
    expect(
      (await journal.pageConversationAdmissions(scope.identity, scope.clientId)).admissions,
    ).toEqual(page.admissions);
    database.prepare("UPDATE journal_submissions SET admission_sequence = '2'").run();
    const mismatch = snapshot();
    await expect(
      journal.pageConversationAdmissions(scope.identity, scope.clientId),
    ).rejects.toThrow("conversation admission metadata");
    expect(snapshot()).toEqual(mismatch);
    database.prepare("UPDATE journal_submissions SET admission_sequence = '1'").run();
    database.exec("PRAGMA ignore_check_constraints = ON");
    database.prepare("UPDATE conversation_submissions_v1 SET completed = 2").run();
    const marker = snapshot();
    await expect(
      journal.pageConversationAdmissions(scope.identity, scope.clientId),
    ).rejects.toThrow("conversation admission metadata");
    expect(snapshot()).toEqual(marker);
    database.prepare("UPDATE conversation_submissions_v1 SET completed = 0").run();
    database.exec("PRAGMA foreign_keys = OFF");
    database.prepare("DELETE FROM journal_submissions").run();
    const missing = snapshot();
    await expect(
      journal.pageConversationAdmissions(scope.identity, scope.clientId),
    ).rejects.toThrow("conversation admission metadata");
    expect(snapshot()).toEqual(missing);
  } finally {
    database.close();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
