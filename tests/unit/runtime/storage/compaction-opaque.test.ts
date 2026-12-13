import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  applyCompactionCommand,
  compactionDigest,
  readableCompaction,
  type CompactionCheckpoint,
  type CompactionPlan,
} from "../../../../packages/runtime/src/storage/compaction.ts";
import { createCompactionSchema } from "../../../../packages/runtime/src/storage/compaction-schema.ts";

const scope = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  clientId: "client",
  submissionId: "submission",
  profileId: "profile",
};
const binding = { providerId: "openai", accountBindingId: "account-a", model: "model-a" };

const checkpoint = (
  id: string,
  parentId: string | null,
  opaque?: CompactionCheckpoint["opaque"],
  sources: readonly string[] = [id === "plain" ? "1" : "2"],
): CompactionCheckpoint => {
  const plan: CompactionPlan = {
    id,
    scope,
    requestId: `request-${id}`,
    sourceSequence: "9",
    parentId,
    method: "summary",
    boundary: "next-request",
    providerId: binding.providerId,
    accountBindingId: binding.accountBindingId,
    model: binding.model,
    configRevision: "revision",
    sourceSequences: sources,
    retainedSequences: [],
    originalReferences: [],
    promptDigest: compactionDigest("inputs"),
  };
  return {
    plan,
    text: id,
    digest: compactionDigest(id),
    summaryEffectId: null,
    ...(opaque === undefined ? {} : { opaque }),
  };
};

function chain(extra: readonly CompactionCheckpoint[] = []) {
  const database = new DatabaseSync(":memory:");
  createCompactionSchema(database);
  const insert = database.prepare(
    "INSERT INTO context_checkpoints_v6(runtime_id, history_id, session_id, profile_id, plan_id, parent_id, payload) VALUES ('runtime', 'history', 'session', 'profile', ?, ?, ?)",
  );
  for (const c of [
    checkpoint("plain", null),
    checkpoint("native", "plain", [{ type: "compaction" }]),
    ...extra,
  ])
    insert.run(c.plan.id, c.plan.parentId, JSON.stringify(c));
  return database;
}

it("a binding that can read the provider items uses the newest checkpoint; any other uses the nearest one without them", () => {
  const database = chain();
  const id = (override: Partial<typeof binding>) =>
    readableCompaction(database, scope, { ...binding, ...override })?.plan.id;
  expect(id({})).toBe("native");
  expect(id({ accountBindingId: "account-b" })).toBe("plain");
  expect(id({ model: "model-b" })).toBe("plain");
  expect(id({ providerId: "other" })).toBe("plain");
});

it("a successor of a checkpoint this binding can read must name it as its parent", () => {
  const database = chain();
  const successor = { ...checkpoint("next", null), summaryEffectId: "effect" };
  const command = { kind: "commit", checkpoint: successor } as const;
  expect(() => applyCompactionCommand(database, command)).toThrow("stale compaction parent");
});

const successor = (override: Partial<CompactionPlan>) => {
  const next = checkpoint("next", "plain");
  return { ...next, plan: { ...next.plan, ...override }, summaryEffectId: "effect" };
};
const commit = (database: DatabaseSync, override: Partial<CompactionPlan>) => () =>
  applyCompactionCommand(database, { kind: "commit", checkpoint: successor(override) });
const STALE = "stale compaction parent";
// The parent check passes and the conversation tables this fixture lacks stop the commit later.
const PASSED = "no such table";

it("a successor built for a binding that cannot read the provider items names the ancestor it was built on", () => {
  const database = chain();
  const other = { accountBindingId: "account-b" };
  expect(commit(database, other)).toThrow(PASSED);
  expect(commit(database, { ...other, parentId: null })).toThrow(STALE);
});

const replan = { basis: "without-provider-items" } as const;

it("a re-plan without provider items builds on the plain ancestor past a checkpoint whose sources it covers", () => {
  const database = chain();
  expect(commit(database, { ...replan, sourceSequences: ["1", "2"] })).toThrow(PASSED);
});

it("an unmarked plan on the plain ancestor is stale once a native checkpoint follows it", () => {
  expect(commit(chain(), { sourceSequences: ["1", "2"] })).toThrow(STALE);
});

it("a re-plan is stale when it does not cover the sources of the checkpoint it skips", () => {
  expect(commit(chain(), { ...replan, sourceSequences: ["1"] })).toThrow(STALE);
});

it("a re-plan is stale when a skipped checkpoint carries no provider items", () => {
  const database = chain([checkpoint("local", "native", undefined, ["3"])]);
  expect(commit(database, { ...replan, sourceSequences: ["1", "2", "3"] })).toThrow(STALE);
});

it("a re-plan that skips several native checkpoints must cover every one", () => {
  const later = checkpoint("native-2", "native", [{ type: "compaction" }], ["3"]);
  const database = chain([later]);
  expect(commit(database, { ...replan, sourceSequences: ["1", "2"] })).toThrow(STALE);
  expect(commit(database, { ...replan, sourceSequences: ["1", "2", "3"] })).toThrow(PASSED);
});

it("a re-plan must still name the plain ancestor as its parent", () => {
  const database = chain();
  expect(commit(database, { ...replan, parentId: null, sourceSequences: ["1", "2"] })).toThrow(
    STALE,
  );
});
