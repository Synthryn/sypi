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
    sourceSequences: [id === "plain" ? "1" : "2"],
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

function chain() {
  const database = new DatabaseSync(":memory:");
  createCompactionSchema(database);
  const insert = database.prepare(
    "INSERT INTO context_checkpoints_v6(runtime_id, history_id, session_id, profile_id, plan_id, parent_id, payload) VALUES ('runtime', 'history', 'session', 'profile', ?, ?, ?)",
  );
  for (const c of [
    checkpoint("plain", null),
    checkpoint("native", "plain", [{ type: "compaction" }]),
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

it("a successor built for a binding that cannot read the provider items names the ancestor it was built on", () => {
  const database = chain();
  const other = checkpoint("next", "plain");
  const successor = {
    ...other,
    plan: { ...other.plan, accountBindingId: "account-b" },
    summaryEffectId: "effect",
  };
  // The parent check passes; the conversation tables this fixture lacks stop it later.
  expect(() =>
    applyCompactionCommand(database, { kind: "commit", checkpoint: successor }),
  ).not.toThrow("stale compaction parent");
  expect(() =>
    applyCompactionCommand(database, {
      kind: "commit",
      checkpoint: { ...successor, plan: { ...successor.plan, id: "x", parentId: null } },
    }),
  ).toThrow("stale compaction parent");
});
