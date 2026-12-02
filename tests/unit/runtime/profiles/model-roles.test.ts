import { expect, it } from "vitest";
import type { ChildRoleBinding } from "../../../../packages/protocol/src/child-work-contract.ts";
import {
  bindingForRole,
  parseRoleSetting,
  resolveModelRoles,
  routeForRole,
  withTaskRole,
} from "../../../../packages/runtime/src/profiles/model-roles.ts";

const provider = (id: string) => ({ credentialReference: `acct-${id}`, modelReference: `m-${id}` });
const providers = [provider("a"), provider("b")];
const ref = (id: string) => ({
  credentialReference: `acct-${id}`,
  modelReference: `m-${id}`,
});

it("a role resolves to its bound provider; an unset role or a vanished account resolves to nothing", () => {
  const roles = resolveModelRoles({ fast: ref("b"), vision: ref("gone") });
  expect(bindingForRole(roles, providers, "fast")).toBe(providers[1]);
  expect(bindingForRole(roles, providers, "vision")).toBeUndefined();
  expect(bindingForRole(roles, providers, "slow")).toBeUndefined();
  expect(bindingForRole(undefined, providers, "fast")).toBeUndefined();
});

it("two profiles with different roles resolve independently", () => {
  const one = resolveModelRoles({ fast: ref("a") });
  const two = resolveModelRoles({ fast: ref("b") });
  expect(bindingForRole(one, providers, "fast")).toBe(providers[0]);
  expect(bindingForRole(two, providers, "fast")).toBe(providers[1]);
});

it("a profile with no usable binding of its own gets no role route (fails closed)", () => {
  const roles = resolveModelRoles({ vision: ref("b") }) ?? {};
  expect(routeForRole(undefined, roles, providers, "vision")).toBeUndefined();
  expect(routeForRole(providers[0], roles, providers, "vision")).toBe(providers[1]);
  expect(routeForRole(providers[0], roles, providers, "fast")).toBe(providers[0]);
  expect(routeForRole(providers[0], roles, providers, undefined)).toBe(providers[0]);
});

it("the profile setting is JSON roles; anything else is not roles", () => {
  expect(parseRoleSetting("{}")).toEqual({});
  expect(parseRoleSetting(JSON.stringify({ fast: ref("a") }))).toEqual({ fast: ref("a") });
  for (const bad of ["", "null", "[]", "{", '{"turbo":{}}', `{"fast":"${"x".repeat(5000)}"}`])
    expect(parseRoleSetting(bad)).toBeUndefined();
});

it.each([
  ["a list", [ref("a")]],
  ["an unknown role", { turbo: ref("a") }],
  ["extra keys", { fast: { ...ref("a"), effort: "high" } }],
  ["an empty reference", { fast: { credentialReference: "", modelReference: "m" } }],
])("refuses %s", (_name, value) => {
  expect(() => resolveModelRoles(value)).toThrow(TypeError);
});

const child = (revision: string, effort: string | null): ChildRoleBinding => ({
  origin: "o",
  packageId: "p",
  contributionId: "c",
  roleId: "r",
  label: "L",
  instructions: "",
  revision,
  credentialReference: "acct-a",
  modelReference: "m-a",
  effort,
  tools: [],
  fileGrantIds: [],
});

it("only a child role still on its suggested model follows the task role", () => {
  expect(withTaskRole(child("default-1", null), ref("b"))).toMatchObject(ref("b"));
  expect(withTaskRole(child("edited", null), ref("b"))).toMatchObject(ref("a"));
  expect(withTaskRole(child("default-1", "high"), ref("b"))).toMatchObject(ref("a"));
  expect(withTaskRole(child("default-1", null), undefined)).toMatchObject(ref("a"));
});
