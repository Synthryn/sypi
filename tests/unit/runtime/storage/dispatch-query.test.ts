import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { captureConversationCut } from "../../../../packages/runtime/src/storage/journal/conversation-cut.ts";
import {
  assertJournalSchemaVersion,
  upgradeJournalSchema,
} from "../../../../packages/runtime/src/storage/journal/schema.ts";

it("upgrades v9 dispatch evidence atomically, preserves receipts and refuses binary rollback", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-dispatch-upgrade-"));
  const path = join(root, "journal.sqlite");
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "client",
    submissionId: "request",
    profileId: "profile",
  };
  const journal = await openJournal(path);
  try {
    await journal.admit({ scope, payload: null });
    await journal.recordIntent(scope, "effect", {});
    await journal.recordResult(scope, "effect", "completed");
  } finally {
    await journal.close();
  }
  const database = new DatabaseSync(path);
  const effects = database.prepare("SELECT * FROM journal_effects").all();
  const events = database.prepare("SELECT * FROM journal_events").all();
  try {
    database.exec(`DROP INDEX journal_queue_events_dispatch_v10;
      DROP INDEX journal_effects_dispatch_v10;
      DROP TABLE session_home_v2;
      UPDATE journal_meta SET value = 'journal-candidate-v9-history-paging' WHERE key = 'format'`);
    const interrupted = new Proxy(database, {
      get(target, key) {
        if (key === "prepare") return target.prepare.bind(target);
        if (key === "exec")
          return (sql: string) => {
            if (sql.startsWith("UPDATE journal_meta"))
              throw new Error("interrupted dispatch upgrade");
            return target.exec(sql);
          };
        return Reflect.get(target, key, target);
      },
    });
    expect(() => upgradeJournalSchema(interrupted)).toThrow("interrupted dispatch upgrade");
    expect(database.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get()).toEqual({
      value: "journal-candidate-v9-history-paging",
    });
    expect(
      database.prepare("SELECT name FROM sqlite_schema WHERE name LIKE '%dispatch_v10'").all(),
    ).toEqual([]);
  } finally {
    database.close();
  }
  // Opening the actual old-format store also exercises the exact-schema admission check.
  const upgraded = await openJournal(path);
  await upgraded.close();
  const reopened = new DatabaseSync(path);
  try {
    expect(reopened.prepare("SELECT * FROM journal_effects").all()).toEqual(effects);
    expect(reopened.prepare("SELECT * FROM journal_events").all()).toEqual(events);
    const format = reopened.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get()?.[
      "value"
    ];
    expect(assertJournalSchemaVersion(format)).toBe(11);
    expect(() => assertJournalSchemaVersion(format, 9)).toThrow("refusing downgrade");
  } finally {
    reopened.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("seeks only first dispatch evidence despite unrelated history and repeated later dispatches", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-dispatch-query-"));
  const path = join(root, "journal.sqlite");
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const scope = { identity, clientId: "client", submissionId: "current", profileId: "profile" };
  const enqueue = {
    profileId: "profile",
    message: { text: "question" },
    selectionRevision: "1",
    references: {},
  };
  const journal = await openJournal(path);
  try {
    await journal.admit({
      scope: { ...scope, submissionId: "unstarted" },
      payload: null,
      enqueue,
    });
    const admitted = await journal.admit({ scope, payload: null, enqueue });
    await journal.transitionQueue({ scope, expectedVersion: admitted.sequence, state: "running" });
    await journal.recordIntent(scope, "current-effect", {});
    await journal.recordResult(scope, "current-effect", "completed");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "question" },
    });
    for (let index = 0; index < 16; index++) {
      await journal.admit({
        scope: { ...scope, submissionId: `later-${index}` },
        payload: null,
        enqueue,
      });
    }
  } finally {
    await journal.close();
  }
  const database = new DatabaseSync(path);
  try {
    // Synthetic repeated dispatches are later than the current first start. Empty admissions
    // must do zero event-history work; populated admissions must inspect only their first start.
    const queue = database.prepare(`INSERT INTO journal_queue_events_v3 VALUES (?, ?, 'running')`);
    const effect = database.prepare(`INSERT INTO journal_effects
      VALUES ('runtime', 'history', 'session', 'client', ?, ?, ?, ?, NULL, NULL)`);
    const admission = database.prepare(
      "SELECT admission_sequence FROM journal_submissions WHERE submission_id = ?",
    );
    database.exec("BEGIN");
    for (let index = 0; index < 512; index++) {
      const sequence = String(1000 + index);
      const submissionId = index % 2 === 0 ? "later-0" : "later-1";
      const admitted = admission.get(submissionId)?.["admission_sequence"];
      if (typeof admitted !== "string") throw new Error("missing seeded admission");
      queue.run(sequence, admitted);
      effect.run(submissionId, `effect-${index}`, "0".repeat(64), sequence);
    }
    database.exec("COMMIT");
    let examined = 0;
    database.function("dispatch_visit", () => {
      examined++;
      return 1;
    });
    const plans: string[] = [];
    const observed = new Proxy(database, {
      get(target, key) {
        if (key === "exec") return target.exec.bind(target);
        if (key === "prepare")
          return (sql: string) => {
            if (!sql.includes("WITH current_start AS")) return target.prepare(sql);
            return {
              get(...args: (string | number | null)[]) {
                plans.push(
                  ...target
                    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                    .all(...args)
                    .map((row) => String(row["detail"])),
                );
                return target
                  .prepare(
                    sql
                      .replace(
                        "WHERE admission_sequence = ?",
                        "WHERE dispatch_visit() AND admission_sequence = ?",
                      )
                      .replace("WHERE runtime_id = ?", "WHERE dispatch_visit() AND runtime_id = ?")
                      .replace(
                        "WHERE started.admission_sequence",
                        "WHERE dispatch_visit() AND started.admission_sequence",
                      )
                      .replace(
                        "WHERE effect.runtime_id",
                        "WHERE dispatch_visit() AND effect.runtime_id",
                      ),
                  )
                  .get(...args);
              },
            };
          };
        return Reflect.get(target, key, target);
      },
    });
    const request = { scope, providerId: "provider", accountBindingId: "account" };
    expect(
      captureConversationCut(observed, { ...request, requestId: "bounded" }).records.map(
        ({ recordId }) => recordId,
      ),
    ).toEqual(["user"]);
    expect(examined).toBe(6);
    for (const name of [
      "journal_queue_events_v3",
      "started",
      "journal_effects",
      "effect",
      "admitted_start",
      "admitted_effect",
    ]) {
      expect(
        plans.some((line) => line.includes(`SEARCH ${name} USING COVERING INDEX journal_`)),
      ).toBe(true);
    }
    expect(plans.join(" | ")).not.toMatch(
      /SCAN (?:journal_queue_events_v3|journal_events|journal_effects|started|effect|admitted_start|admitted_effect)\b/u,
    );
    expect(plans.join(" | ")).toContain("journal_queue_events_dispatch_v10");
    expect(plans.join(" | ")).toContain("journal_effects_dispatch_v10");
    // A first dispatch before the boundary still blocks, independently for each evidence source.
    database
      .prepare("UPDATE journal_queue_events_v3 SET sequence = '0' WHERE sequence = '1000'")
      .run();
    expect(() =>
      captureConversationCut(observed, { ...request, requestId: "queue-blocked" }),
    ).toThrow("every earlier submission completes");
    database.prepare("DELETE FROM journal_queue_events_v3 WHERE sequence = '0'").run();
    database
      .prepare("UPDATE journal_effects SET intent_sequence = '1' WHERE effect_id = 'effect-0'")
      .run();
    expect(() =>
      captureConversationCut(observed, { ...request, requestId: "effect-blocked" }),
    ).toThrow("every earlier submission completes");
    database
      .prepare("UPDATE journal_effects SET intent_sequence = '1000' WHERE effect_id = 'effect-0'")
      .run();
    // Losing the queue row must not turn an earlier display-only admission into safe history.
    database
      .prepare(
        `DELETE FROM journal_queue_events_v3 WHERE admission_sequence = (
          SELECT admission_sequence FROM journal_submissions WHERE submission_id = 'unstarted'
        )`,
      )
      .run();
    database
      .prepare(
        `DELETE FROM journal_queue_v3 WHERE admission_sequence = (
          SELECT admission_sequence FROM journal_submissions WHERE submission_id = 'unstarted'
        )`,
      )
      .run();
    expect(() =>
      captureConversationCut(observed, { ...request, requestId: "legacy-blocked" }),
    ).toThrow("every earlier submission completes");
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
