import type { PermissionApprovalHost } from "./permission-approval-host.ts";
import type { PermissionAuthorityService } from "./permission-authority-service.ts";
import type { SessionMode } from "./session-mode.ts";
import type { AuthorityCeiling } from "./tool-authority-ceiling.ts";
import type { AuthorityDecider } from "./tool-authority-contract.ts";
import type { EscalationOutcome, LedgerEntry } from "./tool-authority-ledger.ts";
import type { ToolAuthority } from "./tool-authority.ts";

export interface AuthorityState {
  readonly mandatoryFloor: AuthorityDecider[];
  readonly deciders: AuthorityDecider[];
  readonly ledger: Map<string, LedgerEntry>;
  readonly coarseRefusals: Map<string, LedgerEntry>;
  readonly openEscalations: Map<string, Promise<EscalationOutcome>>;
  bypass: boolean;
  ceiling: AuthorityCeiling | undefined;
  sessionMode: SessionMode | undefined;
  sessionPosture: string;
  permissionApprovalHost: PermissionApprovalHost | undefined;
  permissionAuthorityService: PermissionAuthorityService | undefined;
  compatibilityDeciders: Set<AuthorityDecider>;
}

export type PermissionPromptMode = "allow" | "deny" | "forward";

export function permissionPromptMode(
  authority: Pick<ToolAuthority, "currentSessionMode" | "ceiling">,
  tool: string,
): PermissionPromptMode {
  if (tool === "agent") return "allow";
  if (authority.currentSessionMode() === "auto") return "allow";
  return authority.ceiling().tools === undefined ? "forward" : "deny";
}

export function getAuthorityState(
  authority: ToolAuthority,
  states: WeakMap<ToolAuthority, AuthorityState>,
): AuthorityState {
  const state = states.get(authority);
  if (state === undefined) throw new Error("tool authority is not initialized");
  return state;
}

export function replaceMandatoryDecider(state: AuthorityState, decider: AuthorityDecider): void {
  const existing = state.mandatoryFloor.findIndex((candidate) => candidate.name === decider.name);
  if (existing === -1) state.mandatoryFloor.push(decider);
  else state.mandatoryFloor[existing] = decider;
}
