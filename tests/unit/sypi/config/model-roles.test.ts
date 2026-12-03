import { describe, expect, it } from "vitest";
import { createRegistry } from "../../../../apps/sypi/src/config/registry.ts";
import {
  modelRoleSettings,
  modelRolesConfig,
  UNBOUND,
} from "../../../../apps/sypi/src/config/domains/model-roles.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";

const fast = modelRoleSettings.fast;

describe("model role settings", () => {
  it("an unset role is absent from the config and from what the runtime is told", () => {
    const config = defaultConfig("/tmp/sypi-roles");
    expect(config.modelRoles.roles).toEqual({});
    expect(runtimePolicy(config).modelRoles).toEqual({});
  });

  it("a bound role reaches the runtime as references; changing it changes the policy", () => {
    const bound = { credential: "acct", model: "ref", label: "Fast One" };
    const get = <T>(definition: { id: string; default: T }): T =>
      (definition.id === fast.id ? bound : definition.default) as T;
    const roles = modelRolesConfig(get).roles;
    expect(roles).toEqual({ fast: bound });
    const policy = runtimePolicy({
      ...defaultConfig("/tmp/sypi-roles"),
      modelRoles: modelRolesConfig(get),
    });
    expect(policy.modelRoles).toEqual({
      fast: { credentialReference: "acct", modelReference: "ref" },
    });
  });

  it("a role's pinned effort reaches the runtime beside its references", () => {
    const bound = { credential: "acct", model: "ref", label: "Fast One", effort: "high" };
    const get = <T>(definition: { id: string; default: T }): T =>
      (definition.id === fast.id ? bound : definition.default) as T;
    const policy = runtimePolicy({
      ...defaultConfig("/tmp/sypi-roles"),
      modelRoles: modelRolesConfig(get),
    });
    expect(policy.modelRoles).toEqual({
      fast: { credentialReference: "acct", modelReference: "ref", effort: "high" },
    });
  });

  it.each([
    ["a credential without a model", { credential: "a", model: "", label: "" }],
    ["unknown keys", { credential: "a", model: "b", label: "", speed: "high" }],
    [
      "an effort that is not a word",
      { credential: "a", model: "b", label: "", effort: "very high" },
    ],
    ["text that is not text", { credential: 1, model: "b", label: "" }],
    ["a list", ["a"]],
  ])("refuses %s", (_name, value) => {
    expect(fast.parse(value)).toHaveProperty("error");
  });

  it("accepts the unbound value and every role is its own setting id", () => {
    expect(fast.parse(UNBOUND)).toEqual({ value: UNBOUND });
    const ids = Object.values(modelRoleSettings).map((definition) => definition.id);
    expect(ids).toEqual(
      ["fast", "slow", "plan", "vision", "task", "memory", "commit"].map(
        (id) => `modelRoles.${id}`,
      ),
    );
    expect(() => createRegistry(Object.values(modelRoleSettings))).not.toThrow();
  });
});
