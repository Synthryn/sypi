import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { parseJournalSubmissionPageRows } from "../../../../packages/runtime/src/storage/journal-submission-pages.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const clientId = "client";

function scope(submissionId: string): JournalScope {
  return { identity, clientId, submissionId };
}

it("journal request pages retain the admission cut and current recovery metadata", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-submission-pages-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    const targets = Array.from({ length: 65 }, (_, index) => scope(`submission-${index}`));
    for (const target of targets) {
      await journal.admit({ scope: target, payload: { text: "private-payload-sentinel" } });
    }
    const newest = targets.at(-1);
    if (!newest) throw new Error("expected retained submissions");
    await journal.recordIntent(newest, "private-effect-id", { text: "private-effect-body" });

    const first = await journal.pageSubmissions(identity, clientId);
    expect(first.submissions).toHaveLength(64);
    expect(first.submissions.map((row) => row.scope.submissionId)).toEqual(
      targets
        .toReversed()
        .slice(0, 64)
        .map((target) => target.submissionId),
    );
    expect(first.submissions[0]).toMatchObject({
      scope: newest,
      recovery: "outcome-unknown",
      admissionSequence: "65",
    });
    expect(first.nextCursor).toBeTypeOf("string");
    expect(JSON.stringify(first)).not.toContain("private-payload-sentinel");
    expect(JSON.stringify(first)).not.toContain("private-effect-body");
    expect(JSON.stringify(first)).not.toContain("private-effect-id");

    await journal.admit({
      scope: scope("after-cut"),
      payload: { text: "private-payload-sentinel" },
    });
    await journal.recordResult(newest, "private-effect-id", "completed");
    const replay = await journal.pageSubmissions(identity, clientId, first.cursor);
    expect(replay.submissions.map((row) => row.scope.submissionId)).toEqual(
      first.submissions.map((row) => row.scope.submissionId),
    );
    expect(replay.submissions[0]?.recovery).toBe("completed");
    expect(replay.cursor).toBe(first.cursor);
    expect(replay.nextCursor).toBe(first.nextCursor);

    if (!first.nextCursor) throw new Error("expected an older retained page");
    const older = await journal.pageSubmissions(identity, clientId, first.nextCursor);
    expect(older.submissions.map((row) => row.scope.submissionId)).toEqual(["submission-0"]);
    expect(older.nextCursor).toBeUndefined();
    expect(older.cursor).toBe(first.nextCursor);
    expect(await journal.discoverSubmissions(identity, clientId)).toMatchObject({
      truncated: true,
    });
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("journal request page cursors reject foreign scopes and reopened readers", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-submission-cursors-"));
  const path = join(directory, "journal.sqlite");
  let journal = await openJournal(path);
  try {
    await journal.admit({ scope: scope("submission"), payload: { text: "private" } });
    const page = await journal.pageSubmissions(identity, clientId);
    const tampered = `${page.cursor[0] === "A" ? "B" : "A"}${page.cursor.slice(1)}`;
    for (const cursor of [tampered, "x".repeat(16385), "", "a.b"]) {
      await expect(journal.pageSubmissions(identity, clientId, cursor)).rejects.toThrow(
        "journal submission page cursor",
      );
    }
    for (const foreignIdentity of [
      { ...identity, runtimeId: "foreign" },
      { ...identity, historyId: "foreign" },
      { ...identity, sessionId: "foreign" },
    ]) {
      await expect(journal.pageSubmissions(foreignIdentity, clientId, page.cursor)).rejects.toThrow(
        "cursor scope does not match",
      );
    }
    await expect(journal.pageSubmissions(identity, "foreign-client", page.cursor)).rejects.toThrow(
      "cursor scope does not match",
    );
    const foreignPurpose = await journal.pageConversationAdmissions(identity, clientId);
    await expect(
      journal.pageSubmissions(identity, clientId, foreignPurpose.cursor),
    ).rejects.toThrow("journal submission page cursor");

    const lastSequence = await journal.lastSequence();
    const database = new DatabaseSync(path);
    try {
      database.prepare("UPDATE journal_meta SET value = '0' WHERE key = 'last_sequence'").run();
      await expect(journal.pageSubmissions(identity, clientId, page.cursor)).rejects.toThrow(
        "from the future",
      );
      database
        .prepare("UPDATE journal_meta SET value = ? WHERE key = 'last_sequence'")
        .run(lastSequence);
    } finally {
      database.close();
    }

    await journal.close();
    journal = await openJournal(path);
    await expect(journal.pageSubmissions(identity, clientId, page.cursor)).rejects.toThrow(
      "journal submission page cursor",
    );
    expect((await journal.pageSubmissions(identity, clientId)).submissions).toHaveLength(1);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("journal request paging preserves legacy discovery and refuses malformed positions", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-submission-integrity-"));
  const path = join(directory, "journal.sqlite");
  const journal = await openJournal(path);
  const database = new DatabaseSync(path);
  try {
    const targets = Array.from({ length: 65 }, (_, index) => scope(`submission-${index}`));
    for (const target of targets) {
      await journal.admit({ scope: target, payload: { text: "private" } });
    }
    const page = await journal.pageSubmissions(identity, clientId);
    expect(page.submissions.map((row) => row.scope.submissionId)).toEqual(
      targets
        .toReversed()
        .slice(0, 64)
        .map((target) => target.submissionId),
    );
    const legacy = await journal.discoverSubmissions(identity, clientId);
    expect(legacy.truncated).toBe(true);
    expect(legacy.submissions).toEqual(page.submissions.toReversed());

    const good = {
      submissionId: "😀",
      admissionSequence: "9007199254740993",
      recovery: "pending",
    };
    expect(
      parseJournalSubmissionPageRows([
        good,
        { ...good, submissionId: "\uFEFFolder", admissionSequence: "9007199254740992" },
      ]),
    ).toHaveLength(2);
    for (const rows of [
      [good, good],
      [
        good,
        {
          ...good,
          submissionId: "duplicate-sequence",
          admissionSequence: "9007199254740993",
        },
      ],
      [{ ...good, submissionId: "\uD800" }],
      [{ ...good, submissionId: "bad\0id" }],
      [{ ...good, admissionSequence: "01" }],
      [{ ...good, admissionSequence: "0" }],
      [{ ...good, recovery: "failed" }],
      [{ ...good, extra: true }],
      Array.from({ length: 65 }, (_, index) => ({
        ...good,
        submissionId: `row-${index}`,
        admissionSequence: String(65 - index),
      })),
    ]) {
      expect(parseJournalSubmissionPageRows(rows)).toBeUndefined();
    }

    if (!page.nextCursor) throw new Error("expected a retained continuation");
    database
      .prepare(
        "UPDATE journal_submissions SET admission_sequence = '1000' WHERE submission_id = 'submission-0'",
      )
      .run();
    await expect(journal.pageSubmissions(identity, clientId, page.nextCursor)).rejects.toThrow(
      "nonprogressing submission metadata",
    );
    database
      .prepare(
        "UPDATE journal_submissions SET admission_sequence = '1' WHERE submission_id = 'submission-0'",
      )
      .run();
    database
      .prepare(
        "UPDATE journal_submissions SET admission_sequence = '0' WHERE submission_id = 'submission-0'",
      )
      .run();
    await expect(journal.pageSubmissions(identity, clientId)).rejects.toThrow(
      "invalid submission metadata",
    );
  } finally {
    database.close();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
