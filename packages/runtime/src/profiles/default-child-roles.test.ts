import { expect, it } from "vitest";
import { resolveChildWork } from "./child-work.ts";
import { withDefaultChildRoles } from "./default-child-roles.ts";

const auth = { credentialReference: "cred", modelReference: "model" };
const ORIGIN = "local:sypi-subagents";

it("enabling subagents binds usable default roles to the profile's own model", () => {
  const stored = withDefaultChildRoles(undefined, ORIGIN, "subagents", auth, []);
  const work = resolveChildWork(stored);
  const tool = work.roles.filter((role) => role.contributionId === "delegate-tool");
  expect(tool.map((role) => role.roleId)).toEqual(["general", "reviewer"]);
  expect(work.roles.every((role) => role.credentialReference === "cred")).toBe(true);
  expect(work.roles.every((role) => role.fileGrantIds.length === 0)).toBe(true);
});

it("reading is offered only where a read grant exists", () => {
  const work = resolveChildWork(
    withDefaultChildRoles(undefined, ORIGIN, "subagents", auth, ["workspace-files"]),
  );
  expect(work.roles[0]?.fileGrantIds).toEqual(["workspace-files"]);
  expect(work.roles[0]?.tools).toContainEqual({ kind: "core", id: "read" });
});

it("explicit bindings, other packages and profiles without a model are left alone", () => {
  const own = withDefaultChildRoles(undefined, ORIGIN, "subagents", auth, []) as {
    roles: unknown[];
  };
  const custom = { ...own, roles: own.roles.slice(0, 1), limits: { active: 1 } };
  expect(withDefaultChildRoles(custom, ORIGIN, "subagents", auth, [])).toBe(custom);
  expect(withDefaultChildRoles(undefined, "o", "goal", auth, [])).toBeUndefined();
  expect(withDefaultChildRoles(undefined, ORIGIN, "subagents", {}, [])).toBeUndefined();
});

it("keeps the profile's limits and other packages' roles when adding defaults", () => {
  const [first] = resolveChildWork(
    withDefaultChildRoles(undefined, ORIGIN, "subagents", auth, []),
  ).roles;
  const goal = {
    ...first,
    packageId: "goal",
    contributionId: "goal-run",
  };
  const stored = withDefaultChildRoles(
    { roles: [goal], limits: { active: 1 } },
    ORIGIN,
    "subagents",
    auth,
    [],
  );
  const work = resolveChildWork(stored);
  expect(work.limits.active).toBe(1);
  expect(work.roles.filter((role) => role.packageId === "goal")).toHaveLength(1);
  expect(work.roles).toHaveLength(5);
});
