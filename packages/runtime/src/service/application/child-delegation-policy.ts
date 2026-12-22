import { isAbsolute } from "node:path";
import type { ChildModelRef } from "../../../../protocol/src/child-work-contract.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { exactKeys } from "./rpc-frames.ts";

/** Reasoning efforts from least to most; a per-spawn cap compares positions in this list. */
export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type EffortName = (typeof EFFORT_ORDER)[number];
const STRENGTHS = ["low", "balanced", "high"] as const;
export type DelegationStrength = (typeof STRENGTHS)[number];

/** A model the user approved for agents to pick when delegating. */
interface AllowedChildModel extends ChildModelRef {
  /** Efforts an agent may ask for on it; empty means the role's own effort only. */
  readonly efforts: readonly EffortName[];
}

/** The user's delegation settings: what an agent may choose per spawn, and how isolated and background children behave. */
export interface ChildDelegationPolicy {
  readonly delegation: DelegationStrength;
  readonly structured: boolean;
  readonly maxBackground: number;
  /** Agents that may keep running after the turn that started them (0, off), revived ones included. */
  readonly maxDetached: number;
  /** A finished or stopped agent may be revived from its saved transcript, on its own grants. */
  readonly revive: boolean;
  /** The model is told to coordinate workers (assign, message, collect) instead of doing the work. */
  readonly directorMode: boolean;
  readonly allowedModels: readonly AllowedChildModel[];
  readonly maxEffort: EffortName;
  readonly isolatedCommands: "ask" | "deny";
  readonly isolationBackend: "git-worktree" | "copy-on-write";
  /** The `ovnfs` executable for copy-on-write copies; empty looks it up on the PATH. */
  readonly ovnfsPath: string;
  /** Absolute folders of agent role files, read after the workspace's own `.sypi/agents`. */
  readonly roleDirs: readonly string[];
}

export const DEFAULT_CHILD_DELEGATION: ChildDelegationPolicy = {
  delegation: "balanced",
  structured: true,
  maxBackground: 3,
  maxDetached: 0,
  revive: true,
  directorMode: false,
  allowedModels: [],
  maxEffort: "high",
  isolatedCommands: "deny",
  isolationBackend: "git-worktree",
  ovnfsPath: "",
  roleDirs: [],
};

const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);

/** Checks the delegation part of an untrusted policy; `undefined` when the client names none. */
export function parseChildDelegation(
  value: unknown,
): ChildDelegationPolicy | undefined | "invalid" {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "delegation",
      "structured",
      "maxBackground",
      "maxDetached",
      "revive",
      "directorMode",
      "allowedModels",
      "maxEffort",
      "isolatedCommands",
      "isolationBackend",
      "ovnfsPath",
      "roleDirs",
    ]) ||
    !oneOf(STRENGTHS, value["delegation"]) ||
    typeof value["structured"] !== "boolean" ||
    !Number.isInteger(value["maxBackground"]) ||
    (value["maxBackground"] as number) < 0 ||
    (value["maxBackground"] as number) > 16 ||
    !Number.isInteger(value["maxDetached"]) ||
    (value["maxDetached"] as number) < 0 ||
    (value["maxDetached"] as number) > 16 ||
    typeof value["revive"] !== "boolean" ||
    typeof value["directorMode"] !== "boolean" ||
    !oneOf(EFFORT_ORDER, value["maxEffort"]) ||
    !oneOf(["ask", "deny"] as const, value["isolatedCommands"]) ||
    !oneOf(["git-worktree", "copy-on-write"] as const, value["isolationBackend"]) ||
    typeof value["ovnfsPath"] !== "string" ||
    value["ovnfsPath"].length > 4096 ||
    value["ovnfsPath"].includes("\0") ||
    !Array.isArray(value["roleDirs"]) ||
    value["roleDirs"].length > 16 ||
    !value["roleDirs"].every((dir) => text(dir, 4096) && isAbsolute(dir)) ||
    !Array.isArray(value["allowedModels"]) ||
    value["allowedModels"].length > 32 ||
    !value["allowedModels"].every(
      (entry) =>
        isRecord(entry) &&
        exactKeys(entry, ["credentialReference", "modelReference", "efforts"]) &&
        text(entry["credentialReference"], 256) &&
        text(entry["modelReference"], 256) &&
        Array.isArray(entry["efforts"]) &&
        entry["efforts"].length <= EFFORT_ORDER.length &&
        entry["efforts"].every((effort) => oneOf(EFFORT_ORDER, effort)),
    )
  )
    return "invalid";
  return value as unknown as ChildDelegationPolicy;
}

/** Most sessions one policy names approvals for, and the sessions the runtime keeps them for. */
const HELPER_SESSIONS_PER_POLICY = 16;
export const HELPER_SESSIONS_KEPT = 256;

/** Models a person approved for helpers of one session; the credential and model are all the runtime takes. */
export type HelperModels = ReadonlyMap<string, readonly ChildModelRef[]>;

/** Checks the per-session helper approvals of an untrusted policy; `undefined` when the client names none. */
export function parseHelperModels(value: unknown): HelperModels | undefined | "invalid" {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return "invalid";
  const sessions = Object.entries(value);
  if (sessions.length > HELPER_SESSIONS_PER_POLICY) return "invalid";
  for (const [sessionId, models] of sessions)
    if (
      !text(sessionId, 256) ||
      !Array.isArray(models) ||
      models.length > 32 ||
      !models.every(
        (entry) =>
          isRecord(entry) &&
          exactKeys(entry, ["credentialReference", "modelReference"]) &&
          text(entry["credentialReference"], 256) &&
          text(entry["modelReference"], 256),
      )
    )
      return "invalid";
  return new Map(sessions as [string, readonly ChildModelRef[]][]);
}

/** The user's delegation policy plus the models one session approved; nothing else in it changes. */
export function withApprovedModels(
  policy: ChildDelegationPolicy,
  approved: readonly ChildModelRef[],
): ChildDelegationPolicy {
  const extra = approved
    .filter(
      (entry) =>
        !policy.allowedModels.some(
          (item) =>
            item.credentialReference === entry.credentialReference &&
            item.modelReference === entry.modelReference,
        ),
    )
    .map((entry) => ({
      credentialReference: entry.credentialReference,
      modelReference: entry.modelReference,
      efforts: [] as readonly EffortName[],
    }));
  return extra.length === 0
    ? policy
    : { ...policy, allowedModels: [...policy.allowedModels, ...extra] };
}

/** How a spawn spreads over the approved accounts of its model. */
export type AccountPoolStrategy = "round-robin" | "least-used";

/**
 * The model and effort a spawn asked for, checked against the user's approved list and cap.
 * `model` names a `modelReference` on that list; the credential always comes from the list. With
 * `accountPool`, when the list holds the model on several signed-in accounts, the usable one with
 * the lowest `load` runs it (the first listed wins a tie); otherwise the first listed does.
 * Returns the binding to run on, or the reason it is refused.
 */
export function pickSpawnModel(
  policy: ChildDelegationPolicy,
  request: {
    readonly model?: string;
    readonly effort?: string;
    readonly accountPool?: AccountPoolStrategy;
  },
  pool?: {
    readonly load: (ref: ChildModelRef, strategy: AccountPoolStrategy) => number;
    readonly usable: (ref: ChildModelRef) => boolean;
  },
): { readonly binding?: ChildModelRef; readonly effort?: string } | { readonly refusal: string } {
  if (request.model === undefined && request.effort === undefined) return {};
  if (request.model === undefined)
    return { refusal: "an effort needs a model from subagents.allowedModels" };
  const matching = policy.allowedModels.filter((item) => item.modelReference === request.model);
  const { accountPool: strategy } = request;
  const usable =
    strategy === undefined || pool === undefined
      ? []
      : matching.filter((item) => pool.usable(item));
  const entry =
    strategy === undefined || pool === undefined || usable.length === 0
      ? matching[0]
      : usable.reduce((best, item) =>
          pool.load(item, strategy) < pool.load(best, strategy) ? item : best,
        );
  if (entry === undefined)
    return {
      refusal: `model ${request.model} is not in the approved list (subagents.allowedModels)`,
    };
  const binding = {
    credentialReference: entry.credentialReference,
    modelReference: entry.modelReference,
  };
  if (request.effort === undefined) return { binding };
  if (!oneOf(EFFORT_ORDER, request.effort) || !entry.efforts.includes(request.effort))
    return { refusal: `effort ${request.effort} is not approved for ${request.model}` };
  if (EFFORT_ORDER.indexOf(request.effort) > EFFORT_ORDER.indexOf(policy.maxEffort))
    return { refusal: `effort ${request.effort} is above the cap ${policy.maxEffort}` };
  return { binding, effort: request.effort };
}
