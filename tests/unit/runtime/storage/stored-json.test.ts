import { expect, test } from "vitest";
import { followResult } from "../../../../packages/client/src/remote-profile-peer/draft-results.ts";
import { storedChildSnapshot } from "../../../../packages/runtime/src/storage/child-work.ts";
import {
  applyGrantCommand,
  createGrantSchema,
} from "../../../../packages/runtime/src/permissions/grants.ts";
import {
  parseJournalMessage,
  storedEnqueue,
} from "../../../../packages/runtime/src/storage/journal/validators.ts";
import { DatabaseSync } from "node:sqlite";
import { readForkLinks } from "../../../../packages/runtime/src/storage/conversation-fork.ts";

test("a damaged child snapshot column is refused with a diagnosable error", () => {
  expect(() => storedChildSnapshot("{not json")).toThrow(/snapshot_json is not valid JSON/u);
  expect(() => storedChildSnapshot('{"lifecycle":"terminal"}')).toThrow(
    /snapshot_json is not a child work snapshot/u,
  );
});

test("a damaged queue enqueue column is refused, a well-formed one is read", () => {
  const row = { profileId: "p", message: null, selectionRevision: "r", references: {} };
  expect(storedEnqueue(JSON.stringify(row))).toMatchObject({
    profileId: "p",
    selectionRevision: "r",
  });
  expect(() => storedEnqueue("{not json")).toThrow(/enqueue_json is not valid JSON/u);
  expect(() => storedEnqueue("null")).toThrow(/journal queue row is corrupt/u);
  for (const damaged of [
    { ...row, profileId: 7 },
    { ...row, selectionRevision: 3 },
    { ...row, references: { a: 1 } },
    { ...row, child: { key: "k" } },
    { ...row, frozenSelection: { profile: "not an object" } },
  ])
    expect(() => storedEnqueue(JSON.stringify(damaged))).toThrow(/is not a journal enqueue/u);
});

test("a malformed worker frame is a protocol fault, a well-formed one passes", () => {
  expect(() => parseJournalMessage({ kind: "response" })).toThrow(/malformed message/u);
  expect(() => parseJournalMessage("ready")).toThrow(/malformed message/u);
  expect(parseJournalMessage({ kind: "response", id: 3, value: 1 })).toMatchObject({ id: 3 });
});

test("a damaged grant record column names itself instead of acting as a record", () => {
  const database = new DatabaseSync(":memory:");
  createGrantSchema(database);
  database.prepare("INSERT INTO authority_profiles_v4 VALUES (?, ?)").run("p", 1);
  database.prepare("INSERT INTO authority_grants_v4 VALUES (?, ?, ?)").run("g", "p", "null");
  expect(() => applyGrantCommand(database, { kind: "read", profileId: "p" })).toThrow(
    /invalid grant authority record/u,
  );
});

test("a malformed follow reply from the runtime is rejected, a valid one accepted", () => {
  expect(followResult({ status: "updated" })).toEqual({ status: "updated" });
  expect(() => followResult({ status: "invalid", reason: "bogus", error: "x" })).toThrow(
    /invalid profile follow result/u,
  );
});

test("one damaged fork link is skipped and the others are still read", () => {
  const database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE journal_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const put = database.prepare("INSERT INTO journal_meta (key, value) VALUES (?, ?)");
  const good = { parentSessionId: "p", messageId: "m", excerpt: "e" };
  put.run("fork:good", JSON.stringify(good));
  put.run("fork:no-excerpt", JSON.stringify({ parentSessionId: "p", messageId: "m" }));
  put.run("fork:not-json", "{");
  put.run("fork:null", "null");
  expect(readForkLinks(database)).toEqual([{ sessionId: "good", ...good }]);
  database.close();
});
