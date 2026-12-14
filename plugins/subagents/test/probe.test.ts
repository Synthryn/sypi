import { expect, it } from "vitest";
import { delegate, parseTasks, type DelegateHost } from "../src/delegate.ts";
import { configuration } from "../src/config.ts";
import { parseOverrides } from "../src/overrides.ts";
import { stoppedEarly } from "../src/probe.ts";

const ref = (runId: string) => ({
  submissionId: `s-${runId}`,
  identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
  execution: { profileId: "p", runId, generation: "1", configRevision: "c" },
});
const role = {
  origin: "package",
  packageId: "pkg",
  contributionId: "delegate",
  roleId: "general",
  revision: "1",
  label: "general",
  credentialReference: "c",
  modelReference: "big",
  instructions: "i",
  effort: null,
  tools: [{ kind: "core", id: "read" }],
  fileGrantIds: [],
};
const models = [
  { model: "big", efforts: ["low", "high"] },
  { model: "small", efforts: ["low"] },
];
const snap = (runId: string, text: string, parent: string) => ({
  child: ref(runId),
  parent: ref(parent),
  role,
  version: "3",
  lifecycle: "terminal",
  outcome: "completed",
  retirement: "active",
  result: { revision: "1", text },
});

/** Children answer from `answers` by run id; every effect is recorded. */
function fakeHost(answers: Record<string, string>, ids: string[]) {
  const effects: Record<string, unknown>[] = [];
  const host: DelegateHost = {
    publish: async () => {},
    effect: async (_occurrence, spec) => {
      const effect = spec as unknown as Record<string, unknown>;
      effects.push(effect);
      const parent = String(effect["parentRunId"]);
      switch (effect["kind"]) {
        case "child.roles":
          return {
            parentRunId: parent,
            contextRevision: "ctx",
            roles: [role],
            effectiveLimits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
            spawn: {
              structured: true,
              ovnfs: false,
              isolation: "git-worktree",
              maxBackground: 1,
              background: 0,
              revive: true,
              models,
            },
          };
        case "child.start":
        case "child.revive": {
          const id = ids.shift() ?? "unplanned";
          return snap(id, answers[id] ?? "", parent);
        }
        default: {
          const id = String(effect["childRunId"]);
          return snap(id, answers[id] ?? "", parent);
        }
      }
    },
  };
  return { host, effects };
}
const run = (host: DelegateHost, runId: string, settings?: unknown, input = {}) =>
  delegate(
    host,
    "occ",
    { runId } as never,
    `inv-${runId}`,
    parseTasks({ role: "general", task: "t", ...input }),
    () => false,
    settings,
  );
const kinds = (effects: Record<string, unknown>[], kind: string) =>
  effects.filter((e) => e["kind"] === kind);

it("tells an early stop from a finished answer", () => {
  expect(stoppedEarly("")).toContain("no answer");
  expect(stoppedEarly("Found the bug.\n\nLet me now fix the parser")).toContain("did not do");
  expect(stoppedEarly("I read the files:")).toContain("mid-thought");
  expect(stoppedEarly("The bug is in parse.ts line 4; I fixed it and the tests pass.")).toBe(
    undefined,
  );
  expect(stoppedEarly("Let me summarize: it is done.")).toBe(undefined);
});

it("re-prompts a child that stopped early and returns the continued answer", async () => {
  const { host, effects } = fakeHost(
    { early: "Let me now apply the fix", again: "Fixed parse.ts; tests pass." },
    ["early", "again"],
  );
  const text = await run(host, "root-p1");
  expect(kinds(effects, "child.revive")).toHaveLength(1);
  expect(text).toContain("Fixed parse.ts; tests pass.");
  expect(text).toContain("re-prompted once");
});

it("flags a child that is still unfinished after the nudge", async () => {
  const { host } = fakeHost({ early: "Let me now apply the fix", again: "Next I will test" }, [
    "early",
    "again",
  ]);
  expect(await run(host, "root-p2")).toContain("treat the result as unfinished");
});

it("leaves a child that finished alone: no revive, no note", async () => {
  const { host, effects } = fakeHost({ ok: "Fixed parse.ts; tests pass." }, ["ok"]);
  const text = await run(host, "root-p3");
  expect(kinds(effects, "child.revive")).toHaveLength(0);
  expect(text).not.toContain("Completion probe");
});

it("does nothing when the probe is switched off", async () => {
  const { host, effects } = fakeHost({ early: "Let me now apply the fix" }, ["early"]);
  await run(host, "root-p4", { completionProbe: false });
  expect(kinds(effects, "child.revive")).toHaveLength(0);
});

const spawned = (effects: Record<string, unknown>[]) => kinds(effects, "child.start")[0];

it("a role override changes the model, effort and pool the child is started with", async () => {
  const { host, effects } = fakeHost({ a: "Done." }, ["a"]);
  await run(host, "root-o1", { roleOverrides: "general=small low least-used" });
  expect(spawned(effects)).toMatchObject({
    model: "small",
    effort: "low",
    accountPool: "least-used",
  });
});

it("a model named on the call beats the role override", async () => {
  const { host, effects } = fakeHost({ a: "Done." }, ["a"]);
  await run(host, "root-o2", { roleOverrides: "general=small low" }, { model: "big" });
  expect(spawned(effects)).toMatchObject({ model: "big" });
  expect(spawned(effects)).not.toHaveProperty("effort");
});

it("the package pool spreads the role's own approved model, and is off by default", async () => {
  const pooled = fakeHost({ a: "Done." }, ["a"]);
  await run(pooled.host, "root-o3", { accountPool: "round-robin" });
  expect(spawned(pooled.effects)).toMatchObject({ model: "big", accountPool: "round-robin" });
  const plain = fakeHost({ a: "Done." }, ["a"]);
  await run(plain.host, "root-o4");
  expect(spawned(plain.effects)).not.toHaveProperty("model");
  expect(spawned(plain.effects)).not.toHaveProperty("accountPool");
});

it("parses and rejects role overrides", () => {
  expect(parseOverrides("a=m high round-robin; b-1=x")).toEqual({
    a: { model: "m", effort: "high", accountPool: "round-robin" },
    "b-1": { model: "x" },
  });
  expect(() => parseOverrides("a")).toThrow("role=model");
  expect(() => parseOverrides("a=m n")).toThrow("two models");
});

it("a role's tier rides its child.start without a model; other roles inherit", async () => {
  const tiered = fakeHost({ a: "Done." }, ["a"]);
  await run(tiered.host, "root-t1", { roleOverrides: "general=tier:priority" });
  expect(spawned(tiered.effects)).toMatchObject({ serviceTier: "priority" });
  expect(spawned(tiered.effects)).not.toHaveProperty("model");
  const other = fakeHost({ a: "Done." }, ["a"]);
  await run(other.host, "root-t2", { roleOverrides: "scout=tier:priority" });
  expect(spawned(other.effects)).not.toHaveProperty("serviceTier");
});

it("parses a tier token and refuses an unknown tier", () => {
  expect(parseOverrides("a=m low tier:flex")).toEqual({
    a: { model: "m", effort: "low", serviceTier: "flex" },
  });
  expect(() => parseOverrides("a=tier:turbo")).toThrow("not a service tier");
  expect(() => configuration({ roleOverrides: "a=tier:turbo" })).toThrow("roleOverrides");
});

it("a role's compaction rides its child.start with no model; other roles and unset roles send none", async () => {
  const tuned = fakeHost({ a: "Done." }, ["a"]);
  await run(tuned.host, "root-c1", { roleOverrides: "general=compact:20000 nonative" });
  expect(spawned(tuned.effects)).toMatchObject({
    compaction: { thresholdTokens: 20000, nativeCompaction: false },
  });
  expect(spawned(tuned.effects)).not.toHaveProperty("model");
  const other = fakeHost({ a: "Done." }, ["a"]);
  await run(other.host, "root-c2", { roleOverrides: "scout=compact:20000" });
  expect(spawned(other.effects)).not.toHaveProperty("compaction");
});

it("parses compaction tokens and refuses a malformed threshold by name", () => {
  expect(parseOverrides("a=m native compact:9000")).toEqual({
    a: { model: "m", compaction: { thresholdTokens: 9000, nativeCompaction: true } },
  });
  expect(parseOverrides("a=nonative")).toEqual({ a: { compaction: { nativeCompaction: false } } });
  for (const bad of ["0", "-5", "1.5", "abc", "", "99999999999"])
    expect(() => parseOverrides(`a=compact:${bad}`)).toThrow("not a compaction threshold");
  expect(() => configuration({ roleOverrides: "a=compact:x" })).toThrow("roleOverrides");
});
