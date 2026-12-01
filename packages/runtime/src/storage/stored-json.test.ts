import { expect, test } from "vitest";
import { followResult } from "../../../client/src/remote-profile-peer/draft-results.ts";
import { storedChildSnapshot } from "./child-work.ts";
import { applyGrantCommand, createGrantSchema } from "../permissions/grants.ts";
import { parseJournalMessage, storedEnqueue } from "./journal/validators.ts";
import { DatabaseSync } from "node:sqlite";

test("a damaged child snapshot column is refused with a diagnosable error", () => {
  expect(() => storedChildSnapshot("{not json")).toThrow(/child record is corrupt/u);
  expect(() => storedChildSnapshot('{"lifecycle":"terminal"}')).toThrow(/child record is corrupt/u);
});

test("a damaged queue enqueue column is refused", () => {
  expect(() => storedEnqueue("null")).toThrow(/journal queue row is corrupt/u);
  expect(() => storedEnqueue('{"profileId":7,"message":null}')).toThrow(/corrupt/u);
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
