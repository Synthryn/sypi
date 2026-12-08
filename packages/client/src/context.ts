import type { ContextReadback, CompactionOffer } from "../../runtime/src/context/compaction.ts";
import {
  assessContextCapacity,
  modelContextLimits,
  type ContextCapacity,
} from "../../runtime/src/context/capacity.ts";
import type { ContextDecisionTarget } from "../../runtime/src/service/context-control.ts";
import { oneOf } from "../../protocol/src/value-guards.ts";
import { checkedAs } from "./remote-profile-peer/wire.ts";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(text);
}
function capacity(value: unknown): ContextCapacity {
  if (!object(value) || !object(value["input"]) || !object(value["limits"]))
    throw new Error("invalid Context capacity");
  const observation = value["input"];
  if (
    !["known", "estimated", "unknown"].includes(String(observation["status"])) ||
    !text(observation["source"]) ||
    typeof value["outputReserve"] !== "number"
  )
    throw new Error("invalid Context capacity");
  // The cast fields are range-checked by assessContextCapacity, which throws on a bad count.
  const parsed = assessContextCapacity({
    observation: checkedAs<ContextCapacity["input"]>(observation),
    limits: modelContextLimits(value["limits"]),
    outputReserve: value["outputReserve"],
    warningThreshold: 100,
    ...(object(value["conversation"])
      ? { conversation: checkedAs<ContextCapacity["conversation"]>(value["conversation"]) }
      : {}),
  });
  if (
    value["inputAllowance"] !== parsed.inputAllowance ||
    value["ratio"] !== parsed.ratio ||
    !oneOf(
      [
        "none",
        "warning",
        "estimated-overflow",
        "known-overflow",
        "conversation-record-limit",
        "conversation-byte-limit",
        "request-byte-limit",
      ],
      value["trigger"],
    ) ||
    // A provider's own overflow refusal is a fact the estimate cannot reproduce.
    (value["trigger"] !== "known-overflow" &&
      ((parsed.trigger.endsWith("overflow") &&
        parsed.trigger !== value["trigger"] &&
        value["trigger"] !== "request-byte-limit") ||
        (!parsed.trigger.endsWith("overflow") && value["trigger"].endsWith("overflow")) ||
        (parsed.trigger.startsWith("conversation-") && parsed.trigger !== value["trigger"]) ||
        (value["trigger"].startsWith("conversation-") && parsed.trigger !== value["trigger"])))
  )
    throw new Error("invalid Context capacity");
  return { ...parsed, trigger: value["trigger"] };
}
function offer(value: unknown): CompactionOffer | null {
  if (value === null) return null;
  if (
    !object(value) ||
    !object(value["plan"]) ||
    !strings(value["retainedRecordIds"]) ||
    !strings(value["removedRecordIds"]) ||
    !Array.isArray(value["originals"]) ||
    !value["originals"].every((original) => {
      if (!object(original)) return false;
      const scope = original["scope"];
      if (!object(scope)) return false;
      const identity = scope["identity"];
      return (
        object(identity) &&
        ["clientId", "submissionId", "profileId"].every((key) => text(scope[key])) &&
        ["runtimeId", "historyId", "sessionId"].every((key) => text(identity[key])) &&
        text(original["effectId"]) &&
        (original["pinned"] === null || typeof original["pinned"] === "boolean") &&
        (original["expired"] === null || typeof original["expired"] === "boolean") &&
        (original["expiresAt"] === null ||
          (typeof original["expiresAt"] === "number" &&
            Number.isFinite(original["expiresAt"]) &&
            original["expiresAt"] >= 0))
      );
    }) ||
    !text(value["disclosure"])
  )
    throw new Error("invalid Context offer");
  const plan = value["plan"];
  const scope = plan["scope"];
  const identity = object(scope) ? scope["identity"] : undefined;
  if (
    !object(scope) ||
    !object(identity) ||
    !["runtimeId", "historyId", "sessionId"].every((key) => text(identity[key])) ||
    !["clientId", "submissionId", "profileId"].every((key) => text(scope[key])) ||
    ![
      "id",
      "requestId",
      "sourceSequence",
      "providerId",
      "accountBindingId",
      "model",
      "configRevision",
      "promptDigest",
    ].every((key) => text(plan[key])) ||
    (plan["parentId"] !== null && !text(plan["parentId"])) ||
    !["summary", "truncate", "snapcompact"].includes(String(plan["method"])) ||
    !["next-request", "next-run"].includes(String(plan["boundary"])) ||
    !["sourceSequences", "retainedSequences", "originalReferences"].every((key) =>
      strings(plan[key]),
    )
  )
    throw new Error("invalid Context plan");
  // Funnel kept: the fields are checked by key-list loops (`keys.every(key => text(value[key]))`).
  return { ...checkedAs<CompactionOffer>(value), capacity: capacity(value["capacity"]) };
}
export function parseContextReadback(value: unknown): ContextReadback | null {
  if (value === null) return null;
  if (
    !object(value) ||
    !["profileId", "runId", "requestId", "model", "reason"].every((key) => text(value[key])) ||
    ![
      "ready",
      "awaiting-consent",
      "preparing",
      "committed",
      "declined",
      "failed",
      "cancelled",
      "blocked",
    ].includes(String(value["state"]))
  )
    throw new Error("invalid Context readback");
  if (value["summary"] !== undefined && typeof value["summary"] !== "string")
    throw new Error("invalid Context readback");
  const parsedOffer = offer(value["offer"]);
  if (
    parsedOffer &&
    (parsedOffer.plan.scope.profileId !== value["profileId"] ||
      parsedOffer.plan.requestId !== value["requestId"])
  )
    throw new Error("invalid Context offer identity");
  return {
    // Funnel kept: the fields are checked by key-list loops, which TypeScript cannot narrow.
    ...checkedAs<ContextReadback>(value),
    capacity: capacity(value["capacity"]),
    offer: parsedOffer,
  };
}
export function parseContextConsent(value: unknown): {
  readonly target: ContextDecisionTarget;
  readonly offer: CompactionOffer;
} {
  if (!object(value) || !object(value["target"])) throw new Error("invalid Context consent");
  const target = value["target"];
  const parsedOffer = offer(value["offer"]);
  if (
    !parsedOffer ||
    Object.keys(target).length !== 4 ||
    !["planId", "profileId", "runId", "requestId"].every((key) => text(target[key])) ||
    target["planId"] !== parsedOffer.plan.id ||
    target["profileId"] !== parsedOffer.plan.scope.profileId ||
    target["requestId"] !== parsedOffer.plan.requestId
  )
    throw new Error("invalid Context consent target");
  // Funnel kept: the four target ids are checked by a key-list loop, which TypeScript cannot narrow.
  return { target: checkedAs<ContextDecisionTarget>(target), offer: parsedOffer };
}
