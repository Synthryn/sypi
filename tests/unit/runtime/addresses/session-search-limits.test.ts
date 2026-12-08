import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { parseMetaAddress } from "../../../../packages/protocol/src/meta-address.ts";
import { sessionKind } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import type { AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";
import {
  searchSessions,
  sqliteSessionSource,
} from "../../../../packages/runtime/src/storage/session-search.ts";

const scope = { runtimeId: "r", historyId: "h" };

/** A store holding two sessions of profile `p` and one of profile `q`, all mentioning the needle. */
function store(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE session_home_v2 (runtime_id, history_id, session_id, home_profile_id, created_at, state_json);
    CREATE TABLE conversation_records_v1 (runtime_id, history_id, session_id, profile_id, sequence, kind, content_json, provider_id, opaque_json);`);
  const home = db.prepare("INSERT INTO session_home_v2 VALUES ('r','h',?,?,?,?)");
  const rec = db.prepare(
    "INSERT INTO conversation_records_v1 VALUES ('r','h',?,?,?,?,?,NULL,NULL)",
  );
  const state = JSON.stringify({ version: 1, cwd: "/work/app", model: { modelReference: "m" } });
  for (const [id, profile, at] of [
    ["older", "p", "2026-01-01T10:00:00Z"],
    ["newer", "p", "2026-02-01T10:00:00Z"],
    ["alien", "q", "2026-02-02T10:00:00Z"],
  ] as const) {
    home.run(id, profile, at, state);
    rec.run(
      id,
      profile,
      "1",
      "user-message",
      JSON.stringify({ text: `needle in ${id} ${"x".repeat(200)}` }),
    );
  }
  return db;
}

const sessions = {
  search: async (profileId: string, request: Parameters<typeof searchSessions>[1]) =>
    searchSessions(sqliteSessionSource(store(), scope, profileId), request, (text) => text),
  list: () => [],
  transcript: async () => undefined,
};

const read = (profileId: string, query: string, sessionSearch?: AddressRun["sessionSearch"]) => {
  const parsed = parseMetaAddress(`@session?${query}`);
  if (!parsed.ok) throw new Error(parsed.error);
  const run = { profileId, ...(sessionSearch ? { sessionSearch } : {}) } as AddressRun;
  return sessionKind(sessions).read(run, parsed.address);
};

it("a run of another profile gets no hits from the store the allowed run searches", async () => {
  const allowed = await read("p", "query=needle");
  expect(allowed).toContain("needle in older");
  expect(allowed).toContain("needle in newer");
  const refused = await read("q", "query=needle");
  expect(refused).not.toContain("needle in older");
  expect(refused).not.toContain("needle in newer");
  expect(refused).toContain("needle in alien");
});

it("a lowered sessions-scanned setting cuts the scan and says so; the default does not", async () => {
  const defaults = { sessions: 400, records: 4000, budget: 16_384 };
  const full = await read("p", "query=needle", defaults);
  expect(full).not.toContain("limit cut the scan short");
  const cut = await read("p", "query=needle", { ...defaults, sessions: 1 });
  expect(cut).toContain("limit cut the scan short");
  expect(cut).toContain("needle in newer");
  expect(cut).not.toContain("needle in older");
});

it("the default output budget comes from the setting; a call's budget overrides it", async () => {
  const limits = { sessions: 400, records: 4000, budget: 256 };
  expect(await read("p", "query=needle", limits)).toContain("cut to fit budget=256");
  expect(await read("p", "query=needle", { ...limits, budget: 65_536 })).not.toContain(
    "cut to fit",
  );
  expect(await read("p", "query=needle&budget=65536", limits)).not.toContain("cut to fit");
});
