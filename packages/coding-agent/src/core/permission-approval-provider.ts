import { Check } from "typebox/value";
import { Type } from "typebox";
import { clampPosture } from "./tool-authority.ts";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";
import { resolvePermissionProfile } from "./permission-profile.ts";
import type {
  PermissionApprovalHost,
  PermissionApprovalOperation,
  PermissionApprovalResult,
} from "./permission-approval-host.ts";

export type PermissionPosture = "suggest" | "copilot" | "autopilot";
export interface PermissionApprovalConfig {
  readonly posture: PermissionPosture;
  readonly autoApprove: readonly string[];
}
export const DEFAULT_PERMISSION_APPROVAL: PermissionApprovalConfig = {
  posture: "suggest",
  autoApprove: [],
};

const POSTURE_SCHEMA = Type.Union([
  Type.Literal("suggest"),
  Type.Literal("copilot"),
  Type.Literal("autopilot"),
]);
const APPROVAL_SCHEMA = Type.Object({
  posture: Type.Optional(POSTURE_SCHEMA),
  autoApprove: Type.Optional(Type.Array(Type.String())),
});

/** Host-owned, trust-gated approval settings; invalid data never widens approval. */
export function readPermissionApprovalConfig(
  options: EffectiveProfileOptions,
): PermissionApprovalConfig {
  const block = readProfileBlock(options, "approval");
  if (block === undefined || !Check(APPROVAL_SCHEMA, block)) return DEFAULT_PERMISSION_APPROVAL;
  return {
    posture: clampPosture(
      block.posture ?? DEFAULT_PERMISSION_APPROVAL.posture,
    ) as PermissionPosture,
    autoApprove: block.autoApprove ?? DEFAULT_PERMISSION_APPROVAL.autoApprove,
  };
}

export interface PermissionApprovalHostOptions {
  readonly cwd: string;
  readonly agentDir: string;
  readonly isProjectTrusted: () => boolean;
  readonly autoApprove?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "autoApprove" }>,
  ) => unknown;
  readonly prompt?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "prompt" }>,
  ) => Promise<unknown>;
  readonly remember?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "remember" }>,
  ) => Promise<unknown>;
  readonly clearLedger?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "clearLedger" }>,
  ) => unknown;
}

/** Internal host for future mandatory permission policy; no extension service participates. */
export function createPermissionApprovalHost(
  options: PermissionApprovalHostOptions,
): PermissionApprovalHost {
  const effectiveOptions = (): EffectiveProfileOptions => ({
    cwd: options.cwd,
    agentDir: options.agentDir,
    projectTrusted: options.isProjectTrusted(),
  });
  return {
    operate: async (operation: PermissionApprovalOperation): Promise<PermissionApprovalResult> => {
      if (operation.op === "resolve") {
        const selection = resolvePermissionProfile(effectiveOptions());
        if (!selection.ok) throw new Error(selection.message);
        return {
          op: "resolve",
          posture: readPermissionApprovalConfig(effectiveOptions()).posture,
          ruleset: selection.ruleset,
        };
      }
      if (operation.op === "autoApprove")
        return { op: "autoApprove", allowed: options.autoApprove?.(operation) === true };
      if (operation.op === "prompt") {
        const choice = await options.prompt?.(operation);
        return typeof choice === "string" && operation.options.includes(choice)
          ? { op: "prompt", choice }
          : { op: "prompt" };
      }
      if (operation.op === "remember") {
        const selection = resolvePermissionProfile(effectiveOptions());
        if (!selection.ok || selection.ruleset !== operation.ruleset)
          return { op: "remember", written: false };
        return { op: "remember", written: (await options.remember?.(operation)) === true };
      }
      options.clearLedger?.(operation);
      return { op: "clearLedger" };
    },
  };
}
