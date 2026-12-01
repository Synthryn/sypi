import { expect, it } from "vitest";
import { delegate, type DelegateHost } from "../src/delegate.ts";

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
  effect: async () => offer(roles) as never,
  publish: async () => {},
});

it("a profile without roles is told what to configure instead of a bare refusal", async () => {
  const text = await delegate(
    host([]),
    "occ",
    scope,
    "inv",
    [{ role: "scout", task: "look", isolate: false }],
    () => false,
  );
  expect(text).toContain("No subagent roles are configured");
  expect(text).toContain("hostChildWork");
  expect(text).not.toContain("Role not offered");
});

it("an unknown role still lists the roles that are offered", async () => {
  const text = await delegate(
    host([role("general", "General")]),
    "occ",
    scope,
    "inv",
    [{ role: "scout", task: "look", isolate: false }],
    () => false,
  );
  expect(text).toContain("Role not offered: scout. Offered roles: general");
});

it("an isolated child whose diff cannot be read says so instead of dropping its worktree section", async () => {
  const text = await delegate(
    {
      effect: async (_occurrence, spec) => {
        switch (spec.kind) {
          case "child.roles":
            return offer([role("general", "General")]) as never;
          case "child.start":
            return snapshot({ lifecycle: "running", outcome: null, result: null }) as never;
          case "child.await":
            return snapshot({}) as never;
          default:
            throw new Error("worktree gone");
        }
      },
      publish: async () => {},
    },
    "occ",
    scope,
    "inv",
    [{ role: "general", task: "look", isolate: true }],
    () => false,
  );
  expect(text).toContain("Isolated worktree diff unavailable: worktree gone");
});
