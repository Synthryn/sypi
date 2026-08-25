/** Credential-free host surface for one future mandatory permission decider. */
import type { PermissionQuery, PermissionRule } from "./permission-rules.ts";
import type { SimpleCommand } from "./permission-command-guard.ts";

export type PermissionApprovalOperation =
  | { readonly op: "resolve"; readonly cwd: string; readonly projectTrusted: boolean }
  | {
      readonly op: "autoApprove";
      readonly cwd: string;
      readonly query: PermissionQuery;
      readonly commands: readonly SimpleCommand[];
    }
  | {
      readonly op: "prompt";
      readonly title: string;
      readonly query: PermissionQuery;
      readonly options: readonly string[];
    }
  | { readonly op: "remember"; readonly ruleset: string; readonly rule: PermissionRule }
  | { readonly op: "clearLedger"; readonly reason: string };

export type PermissionApprovalResult =
  | {
      readonly op: "resolve";
      readonly posture: "suggest" | "copilot" | "autopilot";
      readonly ruleset: string;
    }
  | { readonly op: "autoApprove"; readonly allowed: boolean }
  | { readonly op: "prompt"; readonly choice?: string }
  | { readonly op: "remember"; readonly written: boolean }
  | { readonly op: "clearLedger" };

export interface PermissionApprovalHost {
  operate(operation: PermissionApprovalOperation): Promise<PermissionApprovalResult>;
}

/** Request-owned callbacks that must never escape one authority decision. */
export interface PermissionApprovalRequestContext {
  readonly prompt?: (title: string, options: readonly string[]) => Promise<string | undefined>;
  readonly clearLedger: (reason: string) => void;
}

/** Bind UI and ledger to one live request without exposing either to extensions. */
export function bindPermissionApprovalRequest(
  host: PermissionApprovalHost,
  context: PermissionApprovalRequestContext,
): PermissionApprovalHost {
  return {
    operate: async (operation): Promise<PermissionApprovalResult> => {
      if (operation.op === "prompt" && context.prompt !== undefined) {
        const choice = await context.prompt(operation.title, operation.options);
        return choice !== undefined && operation.options.includes(choice)
          ? { op: "prompt", choice }
          : { op: "prompt" };
      }
      if (operation.op === "clearLedger") {
        context.clearLedger(operation.reason);
        return { op: "clearLedger" };
      }
      return await host.operate(operation);
    },
  };
}
