import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { openDatabase } from "../../../../packages/runtime/src/storage/journal/open.ts";

// Each round is one more chance for the opens to collide.
it.each([1, 2, 3, 4, 5])(
  "runtimes opening one fresh home at once all get the journal (round %i)",
  async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-race-"));
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () => openJournal(join(root, "journal.sqlite"))),
      );
      expect(results.filter((r) => r.status === "rejected").map((r) => String(r.reason))).toEqual(
        [],
      );
      for (const r of results) if (r.status === "fulfilled") await r.value.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// The other connection writes at the one moment that matters: right before the newest row is read.
it.each([
  {
    what: "event",
    read: /FROM journal_events\b.*LIMIT 1/su,
    write: `INSERT INTO journal_events SELECT '1000', kind, runtime_id, history_id, session_id,
        client_id, submission_id, effect_id, payload_digest, outcome FROM journal_events LIMIT 1;
      UPDATE journal_meta SET value = '1000' WHERE key = 'last_sequence';`,
  },
  {
    what: "conversation record",
    read: /FROM conversation_records_v1\b.*LIMIT 1/su,
    write: `INSERT INTO conversation_records_v1 SELECT '1000', runtime_id, history_id, session_id,
        client_id, submission_id, profile_id, 'late', kind, effect_id, content_json, provider_id,
        account_binding_id, opaque_json FROM conversation_records_v1 LIMIT 1;
      UPDATE conversation_meta_v1 SET value = '1000' WHERE key = 'last_sequence';`,
  },
])("opens while another connection adds a $what", async ({ read, write }) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-race-"));
  const path = join(root, "journal.sqlite");
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "client",
    submissionId: "first",
    profileId: "profile",
  };
  const journal = await openJournal(path);
  await journal.admit({ scope, payload: { text: "question" } });
  await journal.conversation.appendRecord({
    ...scope,
    recordId: "user",
    kind: "user-message",
    content: { text: "question" },
  });
  await journal.conversation.completeSubmission(scope);
  await journal.close();

  const writer = new DatabaseSync(path);
  const prepare = Reflect.get(DatabaseSync.prototype, "prepare");
  let writes = 0;
  const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    if (writes === 0 && read.test(sql)) {
      writes += 1;
      writer.exec(`BEGIN IMMEDIATE; ${write} COMMIT;`);
    }
    return prepare.call(this, sql);
  });
  try {
    const { database } = await openDatabase(path);
    database.close();
    expect(writes).toBe(1);
  } finally {
    spy.mockRestore();
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});
