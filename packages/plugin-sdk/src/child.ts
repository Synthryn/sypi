import { isToolTarget } from "../../protocol/src/plugin-turn-validation.ts";
import type {
  ChildRoleBinding,
  ChildSpawnOffer,
  ChildWorkLimits,
  ChildWorkSnapshot,
} from "../../protocol/src/child-work-contract.ts";
import { isRecord } from "./text.ts";

/** What the `child.roles` effect answers: the roles this package may start and the limits in force. */
export interface ChildRolesResult {
  readonly parentRunId: string;
  /** Pass it as `expectedContextRevision` to `child.start`. */
  readonly contextRevision: string;
  readonly roles: readonly ChildRoleBinding[];
  readonly effectiveLimits: ChildWorkLimits;
  /** What the user lets this package choose per spawn; absent from a host that predates it. */
  readonly spawn?: ChildSpawnOffer;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

function isChildRoleBinding(value: unknown): value is ChildRoleBinding {
  return (
    isRecord(value) &&
    [
      "origin",
      "packageId",
      "contributionId",
      "roleId",
      "revision",
      "label",
      "credentialReference",
      "modelReference",
      "instructions",
    ].every((key) => isText(value[key])) &&
    (value["effort"] === null || isText(value["effort"])) &&
    Array.isArray(value["tools"]) &&
    value["tools"].every(isToolTarget) &&
    Array.isArray(value["fileGrantIds"]) &&
    value["fileGrantIds"].every(isText)
  );
}

function isChildWorkLimits(value: unknown): value is ChildWorkLimits {
  return (
    isRecord(value) &&
    isCount(value["providerRequests"]) &&
    isCount(value["active"]) &&
    isCount(value["queued"]) &&
    isCount(value["total"])
  );
}

function isSpawnOffer(value: unknown): value is ChildSpawnOffer {
  return (
    isRecord(value) &&
    typeof value["structured"] === "boolean" &&
    typeof value["ovnfs"] === "boolean" &&
    (value["isolation"] === "git-worktree" || value["isolation"] === "copy-on-write") &&
    isCount(value["maxBackground"]) &&
    isCount(value["background"]) &&
    (value["maxDetached"] === undefined || isCount(value["maxDetached"])) &&
    (value["detached"] === undefined || isCount(value["detached"])) &&
    (value["revive"] === undefined || typeof value["revive"] === "boolean") &&
    Array.isArray(value["models"]) &&
    value["models"].every(
      (entry) =>
        isRecord(entry) &&
        isText(entry["model"]) &&
        Array.isArray(entry["efforts"]) &&
        entry["efforts"].every(isText),
    )
  );
}

export function isChildRolesResult(value: unknown): value is ChildRolesResult {
  return (
    isRecord(value) &&
    isText(value["parentRunId"]) &&
    isText(value["contextRevision"]) &&
    Array.isArray(value["roles"]) &&
    value["roles"].every(isChildRoleBinding) &&
    isChildWorkLimits(value["effectiveLimits"]) &&
    (value["spawn"] === undefined || isSpawnOffer(value["spawn"]))
  );
}

const isOneOf = (value: unknown, options: readonly string[]): boolean =>
  typeof value === "string" && options.includes(value);

const isIds = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && keys.every((key) => isText(value[key]));

const isChildWorkRef = (value: unknown): boolean =>
  isRecord(value) &&
  isText(value["submissionId"]) &&
  isIds(value["identity"], ["runtimeId", "historyId", "sessionId"]) &&
  isIds(value["execution"], ["profileId", "runId", "generation", "configRevision"]);

/**
 * The shape a plugin relies on in a `child.start`, `child.status` or `child.await` answer. The
 * optional `handoffs` and `served` fields are accepted when they are arrays and objects.
 */
export function isChildWorkSnapshot(value: unknown): value is ChildWorkSnapshot {
  return (
    isRecord(value) &&
    isChildWorkRef(value["child"]) &&
    isChildWorkRef(value["parent"]) &&
    isChildRoleBinding(value["role"]) &&
    isText(value["version"]) &&
    isOneOf(value["lifecycle"], ["queued", "running", "stopping", "terminal"]) &&
    (value["outcome"] === null ||
      isOneOf(value["outcome"], ["completed", "denied", "failed", "interrupted", "unknown"])) &&
    isOneOf(value["retirement"], ["active", "requested", "quiescent", "unknown"]) &&
    (value["result"] === null ||
      (isRecord(value["result"]) &&
        isText(value["result"]["revision"]) &&
        isText(value["result"]["text"]))) &&
    (value["handoffs"] === undefined || Array.isArray(value["handoffs"])) &&
    (value["served"] === undefined || isRecord(value["served"]))
  );
}

/** The `child.roles` answer, or a thrown error naming what came back instead. */
export function expectChildRoles(value: unknown): ChildRolesResult {
  if (!isChildRolesResult(value))
    throw new TypeError("The host answered child.roles with an unexpected value");
  return value;
}

/** A child's snapshot from `child.start`, `child.status` or `child.await`, or a thrown error. */
export function expectChildSnapshot(value: unknown): ChildWorkSnapshot {
  if (!isChildWorkSnapshot(value))
    throw new TypeError("The host answered a child effect with an unexpected value");
  return value;
}
