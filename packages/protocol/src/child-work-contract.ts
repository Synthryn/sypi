import type { EventHistoryIdentity } from "./event-contract.ts";
import type { ExecutionIdentity } from "./handshake-contract.ts";
import type { ToolTarget } from "./plugin-customization-contract.ts";

/** Nonsecret, user-selected execution bindings. A package cannot grant these to itself. */
export interface ChildRoleBinding {
  readonly origin: string;
  readonly packageId: string;
  readonly contributionId: string;
  readonly roleId: string;
  readonly revision: string;
  readonly label: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly effort: string | null;
  readonly instructions: string;
  readonly tools: readonly ToolTarget[];
  readonly fileGrantIds: readonly string[];
}
export interface ChildWorkLimits {
  readonly providerRequests: number;
  readonly active: number;
  readonly queued: number;
  readonly total: number;
}
export const DEFAULT_CHILD_WORK_LIMITS: ChildWorkLimits = Object.freeze({
  providerRequests: 2,
  active: 2,
  queued: 8,
  total: 16,
});
export interface HostChildWork {
  readonly roles: readonly ChildRoleBinding[];
  readonly limits: ChildWorkLimits;
}
export interface ChildWorkRef {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: ExecutionIdentity;
}
export interface ChildHandoffReceipt {
  readonly id: string;
  readonly key: string;
  readonly parentRunId: string;
  readonly childRunId: string;
  readonly resultRevision: string;
  readonly previousContextRevision: string;
  readonly contextRevision: string;
  readonly summary: string;
  readonly sequence: string;
}
export interface ChildWorkSnapshot {
  readonly child: ChildWorkRef;
  readonly parent: ChildWorkRef;
  readonly role: ChildRoleBinding;
  readonly version: string;
  readonly lifecycle: "queued" | "running" | "stopping" | "terminal";
  readonly outcome: null | "completed" | "denied" | "failed" | "interrupted" | "unknown";
  readonly retirement: "active" | "requested" | "quiescent" | "unknown";
  readonly result: null | { readonly revision: string; readonly text: string };
  readonly handoffs?: readonly ChildHandoffReceipt[];
}
export interface ChildWorkStatus extends Pick<
  ChildWorkSnapshot,
  "child" | "parent" | "lifecycle" | "outcome" | "retirement"
> {
  readonly roleLabel: string;
  readonly handoff?: "available" | "accepted" | null;
}
export type ChildWorkEffect =
  | {
      readonly kind: "child.delegate";
      readonly parentRunId: string;
      readonly roleId: string;
      readonly task: string;
    }
  | { readonly kind: "child.roles"; readonly parentRunId: string }
  | {
      readonly kind: "child.status" | "child.await";
      readonly parentRunId: string;
      readonly childRunId: string;
    }
  | {
      readonly kind: "child.start";
      readonly parentRunId: string;
      readonly expectedContextRevision: string;
      readonly delegationKey: string;
      readonly roleId: string;
      readonly expectedRoleBindingRevision: string;
      readonly task: string;
      readonly context: readonly string[];
    }
  | {
      readonly kind: "child.cancel";
      readonly parentRunId: string;
      readonly childRunId: string;
      readonly expectedVersion: string;
    }
  | {
      readonly kind: "child.handoff";
      readonly parentRunId: string;
      readonly childRunId: string;
      readonly expectedContextRevision: string;
      readonly expectedResultRevision: string;
      readonly handoffKey: string;
      readonly summary: string;
    };

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0");
const keys = (value: Record<string, unknown>, names: readonly string[]) =>
  Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name));
export function isChildWorkEffect(value: unknown): value is ChildWorkEffect {
  if (!object(value) || !id(value["parentRunId"])) return false;
  switch (value["kind"]) {
    case "child.delegate":
      return (
        keys(value, ["kind", "parentRunId", "roleId", "task"]) &&
        id(value["roleId"]) &&
        typeof value["task"] === "string" &&
        value["task"].trim().length > 0 &&
        value["task"].length <= 16384
      );
    case "child.roles":
      return keys(value, ["kind", "parentRunId"]);
    case "child.status":
    case "child.await":
      return keys(value, ["kind", "parentRunId", "childRunId"]) && id(value["childRunId"]);
    case "child.start":
      return (
        keys(value, [
          "kind",
          "parentRunId",
          "expectedContextRevision",
          "delegationKey",
          "roleId",
          "expectedRoleBindingRevision",
          "task",
          "context",
        ]) &&
        [
          value["expectedContextRevision"],
          value["delegationKey"],
          value["roleId"],
          value["expectedRoleBindingRevision"],
        ].every(id) &&
        typeof value["task"] === "string" &&
        value["task"].trim().length > 0 &&
        value["task"].length <= 16384 &&
        Array.isArray(value["context"]) &&
        value["context"].length <= 16 &&
        value["context"].every((text) => typeof text === "string" && text.length <= 16384)
      );
    case "child.cancel":
      return (
        keys(value, ["kind", "parentRunId", "childRunId", "expectedVersion"]) &&
        id(value["childRunId"]) &&
        id(value["expectedVersion"])
      );
    case "child.handoff":
      return (
        keys(value, [
          "kind",
          "parentRunId",
          "childRunId",
          "expectedContextRevision",
          "expectedResultRevision",
          "handoffKey",
          "summary",
        ]) &&
        [
          value["childRunId"],
          value["expectedContextRevision"],
          value["expectedResultRevision"],
          value["handoffKey"],
        ].every(id) &&
        typeof value["summary"] === "string" &&
        value["summary"].length <= 16384
      );
    default:
      return false;
  }
}

export function isChildWorkStatus(value: unknown): value is ChildWorkStatus {
  const ref = (candidate: unknown) =>
    object(candidate) &&
    keys(candidate, ["identity", "submissionId", "execution"]) &&
    id(candidate["submissionId"]) &&
    object(candidate["identity"]) &&
    keys(candidate["identity"], ["runtimeId", "historyId", "sessionId"]) &&
    Object.values(candidate["identity"]).every(id) &&
    object(candidate["execution"]) &&
    keys(candidate["execution"], ["profileId", "runId", "generation", "configRevision"]) &&
    Object.values(candidate["execution"]).every(id);
  return (
    object(value) &&
    (keys(value, ["child", "parent", "roleLabel", "lifecycle", "outcome", "retirement"]) ||
      keys(value, [
        "child",
        "parent",
        "roleLabel",
        "lifecycle",
        "outcome",
        "retirement",
        "handoff",
      ])) &&
    (value["handoff"] === undefined ||
      value["handoff"] === null ||
      value["handoff"] === "available" ||
      value["handoff"] === "accepted") &&
    ref(value["child"]) &&
    ref(value["parent"]) &&
    typeof value["roleLabel"] === "string" &&
    value["roleLabel"].length <= 256 &&
    typeof value["lifecycle"] === "string" &&
    ["queued", "running", "stopping", "terminal"].includes(value["lifecycle"]) &&
    (value["outcome"] === null ||
      (typeof value["outcome"] === "string" &&
        ["completed", "denied", "failed", "interrupted", "unknown"].includes(value["outcome"]))) &&
    typeof value["retirement"] === "string" &&
    ["active", "requested", "quiescent", "unknown"].includes(value["retirement"])
  );
}
