import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { createConversationSchema } from "../../../packages/runtime/src/storage/journal/schema.ts";
import { readSession } from "../src/session.ts";

// Export opens the runtime's journal itself, so a changed column there must fail here.
it("reads one session, in order, from the table the runtime creates", () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-export-journal-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "journal.sqlite");
  const journal = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  createConversationSchema(journal);
  const insert = journal.prepare(
    `INSERT INTO conversation_records_v1
       (sequence, runtime_id, history_id, session_id, client_id, submission_id, profile_id,
        record_id, kind, content_json)
     VALUES (?, 'runtime', 'history', ?, 'client', 'submission', 'profile', ?, 'user-message', ?)`,
  );
  const add = (sequence: string, session: string, text: string) =>
    insert.run(sequence, session, `record-${sequence}`, JSON.stringify({ text }));
  add("10", "mine", "second");
  add("9", "mine", "first");
  add("11", "other", "someone else's");
  journal.close();

  expect(
    readSession(path, { runtimeId: "runtime", historyId: "history", sessionId: "mine" }),
  ).toEqual([
    { kind: "message", role: "user", text: "first" },
    { kind: "message", role: "user", text: "second" },
  ]);
});
