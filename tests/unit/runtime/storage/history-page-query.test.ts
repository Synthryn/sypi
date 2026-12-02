import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { readConversationHistoryPage } from "../../../../packages/runtime/src/storage/journal/conversation-history.ts";
import { upgradeJournalSchema } from "../../../../packages/runtime/src/storage/journal/schema.ts";

it("migrates display-only history seeks without rewriting records and bounds tool-heavy pages", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-history-query-"));
  const path = join(root, "journal.sqlite");
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const scope = { identity, clientId: "client", submissionId: "request", profileId: "profile" };
  const journal = await openJournal(path);
  try {
    await journal.admit({ scope, payload: null });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "question" },
    });
  } finally {
    await journal.close();
  }
  const database = new DatabaseSync(path);
  try {
    // Add sparse display rows amid tool results; the real admission and canonical scope remain intact.
    const insert = database.prepare(`INSERT INTO conversation_records_v1
      SELECT ?, runtime_id, history_id, session_id, client_id, submission_id, profile_id,
        ?, ?, CASE WHEN ? = 'tool-result' THEN ? ELSE NULL END, content_json,
        provider_id, account_binding_id, opaque_json
      FROM conversation_records_v1 WHERE sequence = '1'`);
    database.exec("BEGIN");
    for (let index = 2; index <= 2048; index++) {
      const kind = index % 64 === 0 ? "user-message" : "tool-result";
      insert.run(String(index), `record-${index}`, kind, kind, `effect-${index}`);
    }
    database.exec("COMMIT");
    const records = database
      .prepare("SELECT * FROM conversation_records_v1 ORDER BY sequence")
      .all();
    database.exec(`DROP INDEX conversation_records_display_sequence_v9;
      DROP INDEX conversation_records_display_anchor_v9;
      DROP INDEX journal_queue_events_dispatch_v10;
      DROP INDEX journal_effects_dispatch_v10;
      DROP INDEX session_home_profile_v2;
      DROP TABLE session_home_v2;
      UPDATE journal_meta SET value = 'journal-candidate-v8-session-catalogue' WHERE key = 'format'`);
    const interrupted = new Proxy(database, {
      get(target, key) {
        if (key === "exec")
          return (sql: string) => {
            if (sql.startsWith("UPDATE journal_meta"))
              throw new Error("interrupted history upgrade");
            return target.exec(sql);
          };
        if (key === "prepare") return target.prepare.bind(target);
        return Reflect.get(target, key, target);
      },
    });
    expect(() => upgradeJournalSchema(interrupted)).toThrow("interrupted history upgrade");
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name = 'conversation_records_display_sequence_v9'",
        )
        .get(),
    ).toBeUndefined();
    upgradeJournalSchema(database);
    expect(
      database.prepare("SELECT * FROM conversation_records_v1 ORDER BY sequence").all(),
    ).toEqual(records);
    expect(
      database.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get(),
    ).toMatchObject({ value: "journal-candidate-v11-session-home" });
    // Counting partial-index members is independent of timing and excludes all 2015 tool rows.
    expect(
      database
        .prepare(`SELECT count(*) AS count FROM conversation_records_v1
      INDEXED BY conversation_records_display_sequence_v9
      WHERE kind IN ('user-message', 'assistant-message')`)
        .get(),
    ).toMatchObject({ count: 33 });
    const plans: string[][] = [];
    const anchorPlans: string[][] = [];
    let examined = 0;
    database.function("history_visit", () => {
      examined++;
      return 1;
    });
    const observed = new Proxy(database, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            if (sql.includes("SELECT sequence FROM conversation_records_v1")) {
              const statement = target.prepare(sql);
              return {
                get(...args: (string | number | null)[]) {
                  const plan = target.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
                  anchorPlans.push(plan.map((row) => String(row["detail"])));
                  return statement.get(...args);
                },
              };
            }
            if (!sql.includes("FROM conversation_records_v1 AS records"))
              return target.prepare(sql);
            return {
              all(...args: (string | number | null)[]) {
                const plan = target.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
                plans.push(plan.map((row) => String(row["detail"])));
                return target
                  .prepare(
                    sql.replace(
                      "WHERE records.runtime_id",
                      "WHERE history_visit() AND records.runtime_id",
                    ),
                  )
                  .all(...args);
              },
            };
          };
        return Reflect.get(target, key, target);
      },
    });
    for (const before of [null, { sequence: "1024", end: null }, { sequence: "512", end: 1 }]) {
      examined = 0;
      const page = readConversationHistoryPage(observed, {
        type: "conversation-history-page",
        identity,
        profileId: "profile",
        before,
        limit: 8,
      });
      expect(page.entries).toHaveLength(8);
      expect(examined).toBe(9);
      const plan = plans.at(-1) ?? [];
      expect(
        plan.some((line) =>
          line.includes("SEARCH records USING INDEX conversation_records_display_sequence_v9"),
        ),
      ).toBe(true);
      expect(plan.some((line) => /SCAN|TEMP B-TREE/u.test(line))).toBe(false);
      expect(plan.join(" ")).toMatch(before ? /<expr>[<?]/u : /SEARCH/u);
    }
    // The client's first request is anchored on a captured message; resolving it must seek too.
    examined = 0;
    const anchored = readConversationHistoryPage(observed, {
      type: "conversation-history-page",
      identity,
      profileId: "profile",
      before: null,
      beforeMessageId: "user-request",
      limit: 8,
    });
    expect(anchored.entries.length).toBeLessThanOrEqual(8);
    expect(examined).toBeLessThanOrEqual(9);
    const anchorPlan = (anchorPlans.at(-1) ?? []).join(" | ");
    expect(anchorPlan).toMatch(
      /SEARCH conversation_records_v1 USING (?:COVERING )?INDEX conversation_records_display_anchor_v9 /u,
    );
    expect(anchorPlan).not.toMatch(/SCAN|TEMP B-TREE/u);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
