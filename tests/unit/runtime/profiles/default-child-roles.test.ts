import { expect, it } from "vitest";
import { resolveChildWork } from "../../../../packages/runtime/src/profiles/child-work.ts";
import { withDefaultChildRoles } from "../../../../packages/runtime/src/profiles/default-child-roles.ts";

const auth = { credentialReference: "cred", modelReference: "model" };
const manifest = {
  identity: { origin: "local:acme-helpers", id: "helpers", version: "1", digest: "d" },
  childRoles: [
    {
      roleId: "scout",
      label: "Scout",
      instructions: "Look around.",
      tools: ["read", "todo"],
      contributionIds: ["run", "run-tool"],
    },
    {
      roleId: "plain",
      label: "Plain",
      instructions: "Think.",
      tools: [],
      contributionIds: ["run"],
    },
  ],
} as const;

it("any package's suggested roles bind to the profile's own model", () => {
  const work = resolveChildWork(withDefaultChildRoles(undefined, manifest, auth, []));
  expect(work.roles.map((role) => `${role.contributionId}/${role.roleId}`).toSorted()).toEqual([
    "run-tool/scout",
    "run/plain",
    "run/scout",
  ]);
  expect(work.roles.every((role) => role.origin === "local:acme-helpers")).toBe(true);
  expect(work.roles.every((role) => role.credentialReference === "cred")).toBe(true);
  expect(work.roles.every((role) => role.fileGrantIds.length === 0)).toBe(true);
  expect(work.roles.find((role) => role.roleId === "scout")?.tools).toEqual([
    { kind: "core", id: "todo" },
  ]);
});

it("reading is offered only where a read grant exists and the role asks for it", () => {
  const work = resolveChildWork(withDefaultChildRoles(undefined, manifest, auth, ["files"]));
  const scout = work.roles.find((role) => role.roleId === "scout");
  expect(scout?.fileGrantIds).toEqual(["files"]);
  for (const id of ["read", "search", "workspace_search", "glob"])
    expect(scout?.tools).toContainEqual({ kind: "core", id });
  const plain = work.roles.find((role) => role.roleId === "plain");
  expect(plain?.fileGrantIds).toEqual([]);
  expect(plain?.tools).toEqual([]);
});

it("explicit bindings, packages without suggestions and profiles without a model are left alone", () => {
  const own = withDefaultChildRoles(undefined, manifest, auth, []) as { roles: unknown[] };
  const custom = { ...own, roles: own.roles.slice(0, 1), limits: { active: 1 } };
  expect(withDefaultChildRoles(custom, manifest, auth, [])).toBe(custom);
  expect(withDefaultChildRoles(undefined, { identity: manifest.identity }, auth, [])).toBe(
    undefined,
  );
  expect(withDefaultChildRoles(undefined, manifest, {}, [])).toBeUndefined();
});

it("keeps the profile's limits and other packages' roles when adding defaults", () => {
  const [first] = resolveChildWork(withDefaultChildRoles(undefined, manifest, auth, [])).roles;
  const other = { ...first, packageId: "goal", contributionId: "goal-run" };
  const work = resolveChildWork(
    withDefaultChildRoles({ roles: [other], limits: { active: 1 } }, manifest, auth, []),
  );
  expect(work.limits.active).toBe(1);
  expect(work.roles.filter((role) => role.packageId === "goal")).toHaveLength(1);
  expect(work.roles).toHaveLength(4);
});
