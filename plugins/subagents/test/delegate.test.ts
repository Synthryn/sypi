import { expect, it } from "vitest";
import { delegate, type DelegateHost } from "../src/delegate.ts";

const scope = { runId: "run" } as never;
const host = (roles: unknown[]): DelegateHost => ({
  effect: async () => ({ contextRevision: "c", roles, effectiveLimits: { active: 1 } }) as never,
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
    host([{ roleId: "general", label: "General", revision: "r" }]),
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
            return {
              contextRevision: "c",
              roles: [{ roleId: "general", label: "General", revision: "r" }],
              effectiveLimits: { active: 1 },
            } as never;
          case "child.start":
            return { child: { execution: { runId: "child-1" } } } as never;
          case "child.await":
            return { outcome: "completed", lifecycle: "terminal", result: { text: "ok" } } as never;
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
