import { isToolTarget } from "../../../protocol/src/plugin-turn-validation.ts";
import {
  DEFAULT_CHILD_WORK_LIMITS,
  type HostChildWork,
  type ChildRoleBinding,
} from "../../../protocol/src/child-work-contract.ts";

/** Reserved host configuration is validated before admission, not by package code. */
export function resolveChildWork(value: unknown): HostChildWork {
  if (value === undefined) return Object.freeze({ roles: [], limits: DEFAULT_CHILD_WORK_LIMITS });
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("invalid hostChildWork configuration");
  const config = value as Record<string, unknown>;
  if (
    Object.keys(config).some((key) => key !== "roles" && key !== "limits") ||
    !Array.isArray(config["roles"]) ||
    config["roles"].length > 128
  )
    throw new TypeError("invalid hostChildWork roles");
  const seen = new Set<string>();
  for (const candidate of config["roles"] as unknown[]) {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
      throw new TypeError("invalid child role");
    const role = candidate as Record<string, unknown>;
    if (
      Object.keys(role).length !== 12 ||
      ![
        "origin",
        "packageId",
        "contributionId",
        "roleId",
        "revision",
        "label",
        "credentialReference",
        "modelReference",
      ].every(
        (key) =>
          typeof role[key] === "string" &&
          role[key].length > 0 &&
          role[key].length <= 256 &&
          !role[key].includes("\0"),
      ) ||
      !(role["effort"] === null || typeof role["effort"] === "string") ||
      typeof role["instructions"] !== "string" ||
      role["instructions"].length > 16384 ||
      !Array.isArray(role["tools"]) ||
      role["tools"].length > 128 ||
      !role["tools"].every(isToolTarget) ||
      !Array.isArray(role["fileGrantIds"]) ||
      role["fileGrantIds"].length > 128 ||
      !role["fileGrantIds"].every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 256,
      )
    )
      throw new TypeError("invalid child role binding");
    const key = JSON.stringify([
      role["origin"],
      role["packageId"],
      role["contributionId"],
      role["roleId"],
    ]);
    if (seen.has(key)) throw new TypeError("duplicate child role");
    seen.add(key);
  }
  const limits = { ...DEFAULT_CHILD_WORK_LIMITS };
  if (config["limits"] !== undefined) {
    if (
      config["limits"] === null ||
      typeof config["limits"] !== "object" ||
      Array.isArray(config["limits"])
    )
      throw new TypeError("invalid child work limits");
    for (const [key, limit] of Object.entries(config["limits"])) {
      if (
        !Object.hasOwn(limits, key) ||
        !Number.isSafeInteger(limit) ||
        (limit as number) < 1 ||
        (limit as number) > 128
      )
        throw new TypeError("invalid child work limit");
      limits[key as keyof typeof limits] = limit as number;
    }
  }
  return Object.freeze({
    roles: Object.freeze(structuredClone(config["roles"]) as ChildRoleBinding[]),
    limits: Object.freeze(limits),
  });
}
