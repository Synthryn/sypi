import { expect, it } from "vitest";
import { delegate, parseTasks, type DelegateHost } from "../src/delegate.ts";

const scope = { runId: "run" } as never;
const role = {
  origin: "local:subagents",
  packageId: "subagents",
  contributionId: "delegate",
  roleId: "general",
  revision: "r",
  label: "General",
  credentialReference: "credential",
  modelReference: "model",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
};
const ref = {
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissionId: "sub",
  execution: { profileId: "p", runId: "child-1", generation: "g", configRevision: "c" },
};
const done = {
  child: ref,
  parent: ref,
  role,
  version: "1",
  lifecycle: "terminal",
  outcome: "completed",
  retirement: "quiescent",
  result: { revision: "v", text: "ok" },
};
const hostWith = (limits: { active: number; queued: number }, starts: Record<string, unknown>[]) =>
  ({
    effect: async (_occurrence: string, spec: { kind: string }) => {
      if (spec.kind === "child.roles")
        return {
          parentRunId: "run",
          contextRevision: "c",
          roles: [role],
          effectiveLimits: { providerRequests: 2, total: 16, ...limits },
        };
      if (spec.kind === "child.start") starts.push(spec);
      return done;
    },
    publish: async () => {},
  }) satisfies DelegateHost;

const input = {
  role: "general",
  context: "shared facts gathered once",
  items: [
    { task: "fix a", files: ["src/a.ts"] },
    { task: "fix b", files: ["src/b.ts"] },
    { task: "update docs", after: [0] },
  ],
};

it("with autoParallel off, items are refused and nothing fans out", () => {
  expect(() => parseTasks(input)).toThrow(/autoParallel setting, which is off/u);
  expect(parseTasks({ role: "general", task: "all of it" })).toHaveLength(1);
});

it("with autoParallel on, independent items become separate helpers and a dependent one stays with its source", () => {
  const tasks = parseTasks(input, true);
  expect(tasks).toHaveLength(2);
  expect(tasks[0]?.task).toMatch(/1\. fix a\n2\. update docs/u);
  expect(tasks[1]?.task).toBe("fix b");
  expect(
    tasks.every((task) => task.context.length === 1 && task.context[0] === input.context),
  ).toBe(true);
});

it("items sharing a file stay in one group, even when they do not name each other", () => {
  const tasks = parseTasks(
    {
      role: "general",
      items: [{ task: "x", files: ["./a.ts"] }, { task: "y", files: ["a.ts"] }, { task: "z" }],
    },
    true,
  );
  expect(tasks.map((task) => task.task.includes("1. x"))).toEqual([true, false]);
});

it("groups run as parallel helpers within the cap, and one failing does not stop the other", async () => {
  const starts: Record<string, unknown>[] = [];
  const healthy = hostWith({ active: 2, queued: 4 }, starts);
  const host: DelegateHost = {
    ...healthy,
    effect: async (occurrence, spec) => {
      if ("task" in spec && spec.task.includes("fix a")) throw new Error("no capacity");
      return healthy.effect(occurrence, spec);
    },
  };
  const text = await delegate(host, "occ", scope, "inv", parseTasks(input, true), () => false);
  expect(starts).toHaveLength(1);
  expect(text).toContain("Delegated 2 tasks, up to 2 at once");
  expect(text).toContain("[1/2 general: failed] no capacity");
  expect(text).toContain("[2/2 General: completed]\n[Untrusted child result]\nok");
});

it("more groups than the host's active plus queued limit is refused before any helper starts", async () => {
  const starts: Record<string, unknown>[] = [];
  const many = { role: "general", items: [1, 2, 3].map((n) => ({ task: `t${n}` })) };
  const text = await delegate(
    hostWith({ active: 1, queued: 1 }, starts),
    "occ",
    scope,
    "inv",
    parseTasks(many, true),
    () => false,
  );
  expect(text).toContain("need more helpers than the host allows");
  expect(starts).toHaveLength(0);
  await delegate(
    hostWith({ active: 1, queued: 2 }, starts),
    "occ",
    scope,
    "inv",
    parseTasks(many, true),
    () => false,
  );
  expect(starts).toHaveLength(3);
});
