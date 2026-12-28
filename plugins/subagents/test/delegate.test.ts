import { expect, it, vi } from "vitest";
import {
  collectAgents,
  delegate,
  messageAgent,
  parseTasks,
  reviveAgent,
  type DelegateHost,
} from "../src/delegate.ts";

const scope = { runId: "run" } as never;
const role = (roleId: string, label: string) => ({
  origin: "local:subagents",
  packageId: "subagents",
  contributionId: "delegate",
  roleId,
  revision: "r",
  label,
  credentialReference: "credential",
  modelReference: "model",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
});
const offer = (roles: unknown[]) => ({
  parentRunId: "run",
  contextRevision: "c",
  roles,
  effectiveLimits: { providerRequests: 2, active: 1, queued: 8, total: 16 },
});
const ref = {
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissionId: "sub",
  execution: { profileId: "p", runId: "child-1", generation: "g", configRevision: "c" },
};
const snapshot = (rest: Record<string, unknown>) => ({
  child: ref,
  parent: ref,
  role: role("general", "General"),
  version: "1",
  lifecycle: "terminal",
  outcome: "completed",
  retirement: "quiescent",
  result: { revision: "v", text: "ok" },
  ...rest,
});
const host = (roles: unknown[]): DelegateHost => ({
  effect: async () => offer(roles),
  publish: async () => {},
});

it("a profile without roles is told what to configure instead of a bare refusal", async () => {
  const text = await delegate(
    host([]),
    "occ",
    scope,
    "inv",
    [{ role: "scout", task: "look", isolate: false, context: [], background: false }],
    () => false,
  );
  expect(text).toContain("No subagent roles are configured");
  expect(text).toContain("subagents README, Configuration");
  expect(text).not.toContain("hostChildWork");
  expect(text).not.toContain("Role not offered");
});

it("an unknown role still lists the roles that are offered", async () => {
  const text = await delegate(
    host([role("general", "General")]),
    "occ",
    scope,
    "inv",
    [{ role: "scout", task: "look", isolate: false, context: [], background: false }],
    () => false,
  );
  expect(text).toContain("Role not offered: scout. Offered roles: general");
});

it("a child whose wait is refused because all wait slots are taken is waited for, not failed", async () => {
  let refused = 0;
  vi.useFakeTimers();
  const done = delegate(
    {
      effect: async (_occurrence, spec) => {
        switch (spec.kind) {
          case "child.roles":
            return offer([role("general", "General")]);
          case "child.await":
            if (refused++ < 12) throw new Error("limit-exceeded");
            return snapshot({});
          default:
            return snapshot({ lifecycle: "running", outcome: null, result: null });
        }
      },
      publish: async () => {},
    },
    "occ",
    scope,
    "inv",
    [{ role: "general", task: "look", isolate: false, context: [], background: false }],
    () => false,
  );
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  await expect(done).resolves.not.toContain("limit-exceeded");
  expect(refused).toBe(13);
});

it("an isolated child whose diff cannot be read says so instead of dropping its worktree section", async () => {
  const text = await delegate(
    {
      effect: async (_occurrence, spec) => {
        switch (spec.kind) {
          case "child.roles":
            return offer([role("general", "General")]);
          case "child.start":
            return snapshot({ lifecycle: "running", outcome: null, result: null });
          case "child.await":
            return snapshot({});
          default:
            throw new Error("worktree gone");
        }
      },
      publish: async () => {},
    },
    "occ",
    scope,
    "inv",
    [{ role: "general", task: "look", isolate: true, context: [], background: false }],
    () => false,
  );
  expect(text).toContain("Isolated worktree diff unavailable: worktree gone");
});

it("an isolated child whose work the host already applied says so and offers no apply", async () => {
  const text = await delegate(
    {
      effect: async (_occurrence, spec) => {
        switch (spec.kind) {
          case "child.roles":
            return offer([role("general", "General")]);
          case "child.start":
            return snapshot({ lifecycle: "running", outcome: null, result: null });
          case "child.await":
            return snapshot({});
          default:
            return {
              state: "applied",
              branch: "sypi/child-1",
              files: ["a.txt"],
              stat: " a.txt | 1 +",
              patch: "",
            };
        }
      },
      publish: async () => {},
    },
    "occ",
    scope,
    "inv",
    [{ role: "general", task: "look", isolate: true, context: [], background: false }],
    () => false,
  );
  expect(text).toContain("applied to the workspace files (uncommitted)");
  expect(text).toContain("a.txt | 1 +");
  expect(text).not.toContain("delegate-apply");
});

const structuredHost = (answers: string[], starts: Record<string, unknown>[]): DelegateHost => {
  const texts = new Map<string, string>();
  return {
    effect: async (_occurrence, spec) => {
      const effect = spec as unknown as Record<string, unknown>;
      switch (spec.kind) {
        case "child.roles":
          return {
            ...offer([role("general", "General")]),
            spawn: {
              structured: true,
              maxBackground: 3,
              background: 0,
              models: [],
              isolation: "git-worktree",
              ovnfs: false,
            },
          };
        case "child.start": {
          starts.push(effect);
          const id = `child-${starts.length}`;
          texts.set(id, answers.shift() ?? "");
          return snapshot({
            child: { ...ref, execution: { ...ref.execution, runId: id } },
            lifecycle: "running",
            outcome: null,
            result: null,
          });
        }
        default: {
          const id = String(effect["childRunId"]);
          return snapshot({
            child: { ...ref, execution: { ...ref.execution, runId: id } },
            result: { revision: "v", text: texts.get(id) },
          });
        }
      }
    },
    publish: async () => {},
  };
};
const schema = { type: "object", required: ["n"], properties: { n: { type: "integer" } } };

it("a structured answer that fails its schema is retried once and then returned validated", async () => {
  const starts: Record<string, unknown>[] = [];
  const [task] = parseTasks({
    role: "general",
    task: "count",
    outputSchema: schema,
    context: "shared",
  });
  const text = await delegate(
    structuredHost(["no json", '{"n": 2}'], starts),
    "occ",
    scope,
    "inv",
    [task as never],
    () => false,
  );
  expect(text).toContain('[Validated structured result]\n{"n":2}');
  expect(starts).toHaveLength(2);
  expect(starts[0]?.["context"]).toContain("shared");
  expect(starts[1]?.["task"]).toContain("A previous answer was rejected");
  expect(starts[1]?.["delegationKey"]).not.toBe(starts[0]?.["delegationKey"]);
});

it("a structured answer that is still wrong after the retry is reported as invalid, not as a result", async () => {
  const starts: Record<string, unknown>[] = [];
  const [task] = parseTasks({ role: "general", task: "count", outputSchema: schema });
  const text = await delegate(
    structuredHost(['{"n":"x"}', '{"n":"y"}'], starts),
    "occ",
    scope,
    "inv",
    [task as never],
    () => false,
  );
  expect(text).toContain("Structured answer invalid after one retry");
  expect(text).not.toContain("Validated");
  expect(starts).toHaveLength(2);
});

it("an answer that fits on the first try is not retried", async () => {
  const starts: Record<string, unknown>[] = [];
  const [task] = parseTasks({ role: "general", task: "count", outputSchema: schema });
  await delegate(
    structuredHost(['```json\n{"n": 1}\n```'], starts),
    "occ",
    scope,
    "inv",
    [task as never],
    () => false,
  );
  expect(starts).toHaveLength(1);
});

it("background children return at once with their ids and are refused together with isolate", async () => {
  const starts: Record<string, unknown>[] = [];
  const [task] = parseTasks({ role: "general", task: "scan", background: true });
  const text = await delegate(
    structuredHost([""], starts),
    "occ",
    scope,
    "inv",
    [task as never],
    () => false,
  );
  expect(text).toContain("started in the background; child id child-1");
  expect(starts[0]?.["background"]).toBe(true);
  const [mixed] = parseTasks({ role: "general", task: "scan", background: true, isolate: true });
  const refused = await delegate(
    structuredHost([], starts),
    "occ",
    scope,
    "inv",
    [mixed as never],
    () => false,
  );
  expect(refused).toContain("background cannot be combined");
  expect(starts).toHaveLength(1);
});

it("shared and per-task context are sent as separate entries, and a schema outside the subset is refused", () => {
  const tasks = parseTasks({
    context: "all",
    tasks: [
      { role: "r", task: "t", context: "mine" },
      { role: "r", task: "u" },
    ],
  });
  expect(tasks.map((task) => task.context)).toEqual([["all", "mine"], ["all"]]);
  expect(() => parseTasks({ role: "r", task: "t", outputSchema: { $ref: "#" } })).toThrow(
    "unsupported schema keyword",
  );
});

const spawnOffer = (maxDetached: number, detached = 0) => ({
  ...offer([role("general", "General")]),
  spawn: {
    structured: true,
    ovnfs: false,
    isolation: "git-worktree",
    maxBackground: 0,
    background: 0,
    maxDetached,
    detached,
    revive: true,
    models: [],
  },
});
const detachedTask = {
  role: "general",
  task: "watch the build",
  isolate: false,
  context: [],
  background: false,
  detached: true,
};
const detachedHost = (maxDetached: number, detached: number, starts: unknown[]): DelegateHost => ({
  effect: async (_occurrence, spec) => {
    if (spec.kind === "child.roles") return spawnOffer(maxDetached, detached);
    starts.push(spec);
    return snapshot({ lifecycle: "running", outcome: null, result: null });
  },
  publish: async () => {},
});

it("a detached worker is started and reported without waiting, only when the person allows it", async () => {
  const off: unknown[] = [];
  const refused = await delegate(
    detachedHost(0, 0, off),
    "occ",
    scope,
    "inv",
    [detachedTask],
    () => false,
  );
  expect(refused).toContain("subagents.maxDetached is 0");
  expect(off).toEqual([]);
  const full: unknown[] = [];
  expect(
    await delegate(detachedHost(1, 1, full), "occ", scope, "inv", [detachedTask], () => false),
  ).toContain("Only 0 more detached");
  const starts: Record<string, unknown>[] = [];
  const text = await delegate(
    detachedHost(2, 0, starts),
    "occ",
    scope,
    "inv",
    [detachedTask],
    () => false,
  );
  expect(text).toContain("started detached; child id child-1");
  expect(starts).toEqual([expect.objectContaining({ kind: "child.start", detached: true })]);
});

it("a message to an agent says whether it was queued or revived, under the id to use next", async () => {
  const reply = (delivery: string, runId: string) => ({
    delivery,
    snapshot: snapshot({ child: { ...ref, execution: { ...ref.execution, runId } } }),
  });
  const ask = (delivery: string, runId: string) =>
    messageAgent(
      {
        effect: async () => reply(delivery, runId),
        publish: async () => {},
      },
      "occ",
      scope,
      "child-1",
      "narrow it",
    );
  expect(await ask("queued", "child-1")).toContain("queued for General child-1");
  const revived = await ask("revived", "child-2");
  expect(revived).toContain("revived with your message (as child-2)");
});

it("reviving and collecting pass the host's answer on and keep a failing agent from hiding the rest", async () => {
  const sent: Record<string, unknown>[] = [];
  const answering: DelegateHost = {
    effect: async (_occurrence, spec) => {
      const effect = spec as unknown as Record<string, unknown>;
      sent.push(effect);
      if (effect["childRunId"] === "gone") throw new Error("not-authorized");
      return snapshot({
        child: { ...ref, execution: { ...ref.execution, runId: String(effect["childRunId"]) } },
      });
    },
    publish: async () => {},
  };
  expect(await reviveAgent(answering, "occ", scope, "child-1", "go on")).toContain(
    "revived from its saved transcript as child-1",
  );
  expect(sent[0]).toMatchObject({ kind: "child.revive", childRunId: "child-1", text: "go on" });
  const text = await collectAgents(answering, "occ", scope, ["child-1", "gone"], false);
  expect(text).toContain("[General child-1: completed]");
  expect(text).toContain("[Untrusted child result]");
  expect(text).toContain("[gone: unavailable] not-authorized");
});
