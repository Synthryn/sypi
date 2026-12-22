import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { isAbsolute } from "node:path";
import { DEFAULT_CHILD_DELEGATION, type ChildDelegationPolicy } from "./child-delegation-policy.ts";
import { exactKeys } from "./rpc-frames.ts";

/** The user's child-agent settings, as the client sends them with its runtime policy. */
export interface ChildWorkPolicy {
  /** Where child worktrees live; empty keeps the runtime's own folder. */
  readonly worktreeBase: string;
  readonly branchPrefix: string;
  readonly keepWorktrees: boolean;
  /** Whether a child may work in its own worktree at all. */
  readonly isolation: boolean;
  /** Whether a finished child's changes are applied to the workspace without a request. */
  readonly autoApply: boolean;
  /** Longest a child may run before it is stopped; 0 sets none. */
  readonly maxRuntimeSeconds: number;
}

/** What the runtime reads of the policy at each child start and end. */
export interface ChildSettings {
  readonly isolation: boolean;
  readonly autoApply: boolean;
  readonly maxRuntimeMs: number;
  /** What an agent may choose per spawn, and how isolated and background children behave. */
  readonly delegation: ChildDelegationPolicy;
}

export const DEFAULT_CHILD_SETTINGS: ChildSettings = {
  isolation: true,
  autoApply: false,
  maxRuntimeMs: 0,
  delegation: DEFAULT_CHILD_DELEGATION,
};

// Names git accepts as the start of a branch, without separators that leave the namespace.
const PREFIX = /^(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/u;

/** Checks the child-work part of an untrusted policy; `undefined` when the client names none. */
export function parseChildWorkPolicy(value: unknown): ChildWorkPolicy | undefined | "invalid" {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "worktreeBase",
      "branchPrefix",
      "keepWorktrees",
      "isolation",
      "autoApply",
      "maxRuntimeSeconds",
    ]) ||
    typeof value["worktreeBase"] !== "string" ||
    (value["worktreeBase"] !== "" &&
      (!isAbsolute(value["worktreeBase"]) ||
        value["worktreeBase"].length > 4096 ||
        value["worktreeBase"].includes("\0"))) ||
    typeof value["branchPrefix"] !== "string" ||
    !PREFIX.test(value["branchPrefix"]) ||
    typeof value["keepWorktrees"] !== "boolean" ||
    typeof value["isolation"] !== "boolean" ||
    typeof value["autoApply"] !== "boolean" ||
    typeof value["maxRuntimeSeconds"] !== "number" ||
    !Number.isInteger(value["maxRuntimeSeconds"]) ||
    value["maxRuntimeSeconds"] < 0 ||
    value["maxRuntimeSeconds"] > 86_400
  )
    return "invalid";
  return value as unknown as ChildWorkPolicy;
}
