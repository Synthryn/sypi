import { isToolTarget } from "./plugin-turn-validation.ts";
import { ALL_TIERS } from "./model-controls.ts";
import { isRecord, oneOf } from "./value-guards.ts";
import type { EventHistoryIdentity } from "./event-contract.ts";
import type { ExecutionIdentity } from "./handshake-contract.ts";
import type { ToolTarget } from "./plugin-customization-contract.ts";
import type { PluginHostJson } from "./plugin-host-contract.ts";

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
/** An alternative provider/model a role falls back to; the role's own binding is always tried first. */
export interface ChildModelRef {
  readonly credentialReference: string;
  readonly modelReference: string;
}
/** What the user lets a delegating package choose per spawn, sent with the role offers. */
export interface ChildSpawnOffer {
  /** Whether a child's answer may be asked in a structured form (`outputSchema`). */
  readonly structured: boolean;
  /** Children that may run in the background at once, and how many do now. */
  readonly maxBackground: number;
  readonly background: number;
  /** Detached agents (they outlive the turn) that may run at once, and how many do now; 0 is off. */
  readonly maxDetached: number;
  readonly detached: number;
  /** Whether a finished or stopped agent may be revived with a message. */
  readonly revive: boolean;
  /** Approved models with the efforts each allows, already under the user's cap. */
  readonly models: readonly { readonly model: string; readonly efforts: readonly string[] }[];
  /** How an isolated copy is made, and whether the `ovnfs` copy-on-write tool is installed. */
  readonly isolation: "git-worktree" | "copy-on-write";
  readonly ovnfs: boolean;
}
export interface HostChildWork {
  readonly roles: readonly ChildRoleBinding[];
  readonly limits: ChildWorkLimits;
  /** Ordered fallback chain per `roleId`; absent means the role never falls back. */
  readonly fallbacks?: Readonly<Record<string, readonly ChildModelRef[]>>;
}
/** Why a model in a chain did not serve the child. */
type ChildFallbackReason = "unavailable" | "provider-error" | "rate-limit";
export interface ChildFallbackNote {
  readonly model: string;
  readonly reason: ChildFallbackReason;
}
/** The model that actually served a child (`null`: none of the chain could run) and the ones passed over. */
export interface ChildServedModel {
  readonly model: string | null;
  readonly fellBackFrom: readonly ChildFallbackNote[];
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
  readonly served?: ChildServedModel;
  /** The first line of the task it was started with. */
  readonly task?: string;
}
/** What a child's provider calls reported so far, summed; whole numbers only. Input includes cached input. */
export interface ChildUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  /** Cost the provider reported, in millionths of a US dollar; absent when none of the calls reported one. */
  readonly costMicroUsd?: number;
}
/** A running child's live progress: what it is doing and for how long. Not stored; read from the runtime. */
export interface ChildProgress {
  /** When the child began running, in milliseconds since the epoch. */
  readonly startedAtMs: number;
  /** The child's latest stated intent. */
  readonly intent?: string;
  /** The tool it is running now. */
  readonly tool?: string;
  /** Tokens its provider calls reported so far; input includes cached input. */
  readonly inputTokens: number;
  readonly outputTokens: number;
}
export interface ChildWorkStatus extends Pick<
  ChildWorkSnapshot,
  "child" | "parent" | "lifecycle" | "outcome" | "retirement" | "served" | "task"
> {
  readonly roleLabel: string;
  /** The role's own model reference, so a client can name the model before anything served. */
  readonly model?: string;
  readonly handoff?: "available" | "accepted" | null;
  /** The child works in its own git worktree. */
  readonly isolated?: boolean;
  /** The finished child's result text (bounded), for the client's child view. */
  readonly resultText?: string;
  /** What the running child says it is doing now (its latest tool intent). */
  readonly intent?: string;
  /** Tokens and cost of the child's provider calls so far. */
  readonly usage?: ChildUsage;
  /** Live progress of a running child; absent while queued and once finished. */
  readonly progress?: ChildProgress;
}
/** Compaction settings one child runs on in place of its parent's. */
export interface ChildCompaction {
  /** Estimated input tokens at which the child compacts. */
  readonly thresholdTokens?: number;
  readonly nativeCompaction?: boolean;
}

export type ChildWorkEffect =
  | {
      readonly kind: "child.delegate";
      readonly parentRunId: string;
      readonly roleId: string;
      readonly task: string;
    }
  | {
      /**
       * A command hands off to the package's own tool: the host admits a model-free run in the
       * session and invokes the tool there under its ordinary consent, deadline and child limits.
       * The effect answers once the run is admitted; the tool's text lands in the transcript.
       */
      readonly kind: "child.delegate";
      readonly parentRunId: string;
      readonly tool: string;
      readonly input: PluginHostJson;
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
      /** `worktree`: the child works in its own git worktree and branch, never in the parent's files. */
      readonly isolation?: "worktree";
      /** A `modelReference` from the user's approved list; the host picks the credential. */
      readonly model?: string;
      /** An effort approved for `model`, at or under the user's cap. */
      readonly effort?: string;
      /** A service tier for this child's requests (a model that does not take it ignores it). */
      readonly serviceTier?: string;
      /** This child's compaction; a field left out inherits the parent's setting. */
      readonly compaction?: ChildCompaction;
      /**
       * With `model` on several of the user's approved accounts, spread children over them:
       * `round-robin` picks the account with the fewest children started this session,
       * `least-used` the one with the fewest running now.
       */
      readonly accountPool?: "round-robin" | "least-used";
      /** The caller does not await the child; its result is delivered to the session when it ends. */
      readonly background?: true;
      /**
       * Like `background`, but the child keeps running after the turn that started it ends, bound
       * only by the session and the user's detached cap; its result reaches the session later.
       */
      readonly detached?: true;
    }
  | {
      /**
       * A follow-up for a child of this session, by any package turn: a live child reads it at its
       * next step, a finished or stopped one is resumed with it from its saved transcript.
       */
      readonly kind: "child.message";
      readonly parentRunId: string;
      readonly childRunId: string;
      readonly text: string;
    }
  | {
      /** Resumes a finished or stopped child from its saved transcript, under the grants it started with. */
      readonly kind: "child.revive";
      readonly parentRunId: string;
      readonly childRunId: string;
      readonly text?: string;
      /** The caller awaits the revived child in this turn: it is not detached, and its result is not delivered again. */
      readonly awaited?: true;
    }
  | {
      /** What an isolated child changed (`diff`), merging it into the workspace (`apply`), or dropping it (`discard`). */
      readonly kind: "child.worktree";
      readonly parentRunId: string;
      readonly childRunId: string;
      readonly action: "diff" | "apply" | "discard";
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

const id = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0");
const keys = (
  value: Record<string, unknown>,
  names: readonly string[],
  optional: readonly string[] = [],
) =>
  names.every((name) => Object.hasOwn(value, name)) &&
  Object.keys(value).every((name) => names.includes(name) || optional.includes(name));
const compaction = (value: unknown): value is ChildCompaction => {
  if (!isRecord(value) || !keys(value, [], ["thresholdTokens", "nativeCompaction"])) return false;
  const { thresholdTokens, nativeCompaction } = value;
  return (
    (thresholdTokens === undefined ||
      (typeof thresholdTokens === "number" &&
        Number.isSafeInteger(thresholdTokens) &&
        thresholdTokens > 0)) &&
    (nativeCompaction === undefined || typeof nativeCompaction === "boolean")
  );
};
export function isChildWorkEffect(value: unknown): value is ChildWorkEffect {
  if (!isRecord(value) || !id(value["parentRunId"])) return false;
  switch (value["kind"]) {
    case "child.delegate":
      return (
        (keys(value, ["kind", "parentRunId", "roleId", "task"]) &&
          id(value["roleId"]) &&
          typeof value["task"] === "string" &&
          value["task"].trim().length > 0 &&
          value["task"].length <= 16384) ||
        (keys(value, ["kind", "parentRunId", "tool", "input"]) &&
          id(value["tool"]) &&
          isRecord(value["input"]) &&
          JSON.stringify(value["input"]).length <= 16384)
      );
    case "child.roles":
      return keys(value, ["kind", "parentRunId"]);
    case "child.status":
    case "child.await":
      return keys(value, ["kind", "parentRunId", "childRunId"]) && id(value["childRunId"]);
    case "child.start":
      return (
        keys(
          value,
          [
            "kind",
            "parentRunId",
            "expectedContextRevision",
            "delegationKey",
            "roleId",
            "expectedRoleBindingRevision",
            "task",
            "context",
          ],
          [
            "isolation",
            "model",
            "effort",
            "background",
            "detached",
            "accountPool",
            "serviceTier",
            "compaction",
          ],
        ) &&
        (value["compaction"] === undefined || compaction(value["compaction"])) &&
        (value["isolation"] === undefined || value["isolation"] === "worktree") &&
        (value["model"] === undefined || id(value["model"])) &&
        (value["effort"] === undefined || id(value["effort"])) &&
        (value["serviceTier"] === undefined || oneOf(ALL_TIERS, value["serviceTier"])) &&
        (value["accountPool"] === undefined ||
          oneOf(["round-robin", "least-used"], value["accountPool"])) &&
        (value["background"] === undefined || value["background"] === true) &&
        (value["detached"] === undefined || value["detached"] === true) &&
        (value["detached"] === undefined || value["background"] === undefined) &&
        (value["detached"] === undefined || value["isolation"] === undefined) &&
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
    case "child.message":
      return (
        keys(value, ["kind", "parentRunId", "childRunId", "text"]) &&
        id(value["childRunId"]) &&
        typeof value["text"] === "string" &&
        value["text"].trim().length > 0 &&
        value["text"].length <= 16384
      );
    case "child.revive":
      return (
        keys(value, ["kind", "parentRunId", "childRunId"], ["text", "awaited"]) &&
        id(value["childRunId"]) &&
        (value["awaited"] === undefined || value["awaited"] === true) &&
        (value["text"] === undefined ||
          (typeof value["text"] === "string" &&
            value["text"].trim().length > 0 &&
            value["text"].length <= 16384))
      );
    case "child.worktree":
      return (
        keys(value, ["kind", "parentRunId", "childRunId", "action"]) &&
        id(value["childRunId"]) &&
        oneOf(["diff", "apply", "discard"], value["action"])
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

const REASONS = ["unavailable", "provider-error", "rate-limit"] as const;
function isServedModel(value: unknown): boolean {
  return (
    isRecord(value) &&
    keys(value, ["model", "fellBackFrom"]) &&
    (value["model"] === null || id(value["model"])) &&
    Array.isArray(value["fellBackFrom"]) &&
    value["fellBackFrom"].length <= 16 &&
    value["fellBackFrom"].every(
      (note) =>
        isRecord(note) &&
        keys(note, ["model", "reason"]) &&
        id(note["model"]) &&
        oneOf(REASONS, note["reason"]),
    )
  );
}

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function isChildUsage(value: unknown): boolean {
  return (
    isRecord(value) &&
    keys(value, ["inputTokens", "outputTokens", "cachedInputTokens"], ["costMicroUsd"]) &&
    count(value["inputTokens"]) &&
    count(value["outputTokens"]) &&
    count(value["cachedInputTokens"]) &&
    (value["costMicroUsd"] === undefined || count(value["costMicroUsd"]))
  );
}

function isChildProgress(value: unknown): boolean {
  return (
    isRecord(value) &&
    keys(value, ["startedAtMs", "inputTokens", "outputTokens"], ["intent", "tool"]) &&
    count(value["startedAtMs"]) &&
    count(value["inputTokens"]) &&
    count(value["outputTokens"]) &&
    (value["intent"] === undefined ||
      (typeof value["intent"] === "string" && value["intent"].length <= 4096)) &&
    (value["tool"] === undefined || id(value["tool"]))
  );
}

function isChildWorkRef(candidate: unknown): candidate is ChildWorkRef {
  return (
    isRecord(candidate) &&
    keys(candidate, ["identity", "submissionId", "execution"]) &&
    id(candidate["submissionId"]) &&
    isRecord(candidate["identity"]) &&
    keys(candidate["identity"], ["runtimeId", "historyId", "sessionId"]) &&
    Object.values(candidate["identity"]).every(id) &&
    isRecord(candidate["execution"]) &&
    keys(candidate["execution"], ["profileId", "runId", "generation", "configRevision"]) &&
    Object.values(candidate["execution"]).every(id)
  );
}

/** What a task is shown as: its first line, cut to a row's length. */
export const taskLine = (task: string): string =>
  (task.trim().split("\n", 1)[0] ?? "").trim().slice(0, TASK_LINE);
const TASK_LINE = 200;
const isTaskLine = (value: unknown): boolean =>
  typeof value === "string" && value.length <= TASK_LINE;

export function isChildWorkStatus(value: unknown): value is ChildWorkStatus {
  return (
    isRecord(value) &&
    ["child", "parent", "roleLabel", "lifecycle", "outcome", "retirement"].every((name) =>
      Object.hasOwn(value, name),
    ) &&
    Object.keys(value).every((name) =>
      [
        "child",
        "parent",
        "roleLabel",
        "lifecycle",
        "outcome",
        "retirement",
        "handoff",
        "isolated",
        "model",
        "served",
        "task",
        "resultText",
        "intent",
        "usage",
        "progress",
      ].includes(name),
    ) &&
    (value["handoff"] === undefined ||
      value["handoff"] === null ||
      value["handoff"] === "available" ||
      value["handoff"] === "accepted") &&
    (value["isolated"] === undefined || typeof value["isolated"] === "boolean") &&
    (value["model"] === undefined || id(value["model"])) &&
    (value["intent"] === undefined ||
      (typeof value["intent"] === "string" && value["intent"].length <= 4096)) &&
    (value["usage"] === undefined || isChildUsage(value["usage"])) &&
    (value["progress"] === undefined || isChildProgress(value["progress"])) &&
    (value["resultText"] === undefined ||
      (typeof value["resultText"] === "string" && value["resultText"].length <= 65536)) &&
    (value["served"] === undefined || isServedModel(value["served"])) &&
    (value["task"] === undefined || isTaskLine(value["task"])) &&
    isChildWorkRef(value["child"]) &&
    isChildWorkRef(value["parent"]) &&
    typeof value["roleLabel"] === "string" &&
    value["roleLabel"].length <= 256 &&
    oneOf(["queued", "running", "stopping", "terminal"], value["lifecycle"]) &&
    (value["outcome"] === null ||
      oneOf(["completed", "denied", "failed", "interrupted", "unknown"], value["outcome"])) &&
    oneOf(["active", "requested", "quiescent", "unknown"], value["retirement"])
  );
}

const str = (value: unknown): value is string => typeof value === "string";
const ROLE_TEXT = [
  "origin",
  "packageId",
  "contributionId",
  "roleId",
  "revision",
  "label",
  "credentialReference",
  "modelReference",
  "instructions",
] as const;
function isChildRoleBinding(value: unknown): value is ChildRoleBinding {
  return (
    isRecord(value) &&
    keys(value, [...ROLE_TEXT, "effort", "tools", "fileGrantIds"]) &&
    ROLE_TEXT.every((name) => str(value[name])) &&
    (value["effort"] === null || str(value["effort"])) &&
    Array.isArray(value["tools"]) &&
    value["tools"].every(isToolTarget) &&
    Array.isArray(value["fileGrantIds"]) &&
    value["fileGrantIds"].every(str)
  );
}
function isChildHandoffReceipt(value: unknown): value is ChildHandoffReceipt {
  const names = [
    "id",
    "key",
    "parentRunId",
    "childRunId",
    "resultRevision",
    "previousContextRevision",
    "contextRevision",
    "summary",
    "sequence",
  ];
  return isRecord(value) && keys(value, names) && names.every((name) => str(value[name]));
}
/**
 * A stored snapshot read back from the journal: checks every field's type, not the bounds the
 * admission path already enforced, so a damaged row is refused instead of acted on.
 */
export function isChildWorkSnapshot(value: unknown): value is ChildWorkSnapshot {
  return (
    isRecord(value) &&
    keys(
      value,
      ["child", "parent", "role", "version", "lifecycle", "outcome", "retirement", "result"],
      ["handoffs", "served", "task"],
    ) &&
    (value["task"] === undefined || isTaskLine(value["task"])) &&
    isChildWorkRef(value["child"]) &&
    isChildWorkRef(value["parent"]) &&
    isChildRoleBinding(value["role"]) &&
    typeof value["version"] === "string" &&
    /^(?:0|[1-9][0-9]*)$/u.test(value["version"]) &&
    oneOf(["queued", "running", "stopping", "terminal"], value["lifecycle"]) &&
    (value["outcome"] === null ||
      oneOf(["completed", "denied", "failed", "interrupted", "unknown"], value["outcome"])) &&
    oneOf(["active", "requested", "quiescent", "unknown"], value["retirement"]) &&
    (value["result"] === null ||
      (isRecord(value["result"]) &&
        keys(value["result"], ["revision", "text"]) &&
        str(value["result"]["revision"]) &&
        str(value["result"]["text"]))) &&
    (value["handoffs"] === undefined ||
      (Array.isArray(value["handoffs"]) && value["handoffs"].every(isChildHandoffReceipt))) &&
    (value["served"] === undefined || isServedModel(value["served"]))
  );
}
