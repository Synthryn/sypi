/**
 * Tool-call authority: the one point at which a tool call the MODEL asked for is authorized.
 *
 * Scope, stated once and relied on everywhere below. This authorizes calls the model makes through
 * the agent loop. It does not observe extension code, which runs in this process at the user's uid
 * and reaches `node:fs`, `node:child_process`, and the network without asking anyone; `audit-log.ts`
 * records some of that, and recording is all it can do. It does not observe MCP server processes.
 * So every claim here is a claim about the model, never about an extension.
 *
 * What moving the decision here does buy, against the old arrangement where an extension decided
 * inside the `tool_call` handler chain:
 * - The agent loop calls this after the whole chain has run, on the argument object `execute`
 *   receives. The authorized arguments are the executed arguments; handler load order can no longer
 *   rewrite an approved command into a different one.
 * - Deciders supply policy but not enforcement. Class contracts, retry stability, the subagent
 *   ceiling, and the audit record are applied here and a decider cannot opt out of them.
 * - A denial that carries a class contract of `retryStable` is replayed from the session ledger, so
 *   the model asking again gets the same answer rather than another chance at a prompt.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { auditGateDecision, auditPostureChange } from "./audit-log.ts";
import { ceilingRejection, requestForPolicy } from "./tool-authority-guards.ts";
import {
  bindPermissionApprovalRequest,
  type PermissionApprovalHost,
} from "./permission-approval-host.ts";
import type { PermissionAuthorityService } from "./permission-authority-service.ts";
import type { QuarantineState } from "./permission-quarantine.ts";
import { isMutatingTool, nextSessionMode, type SessionMode } from "./session-mode.ts";
import {
  clampPostureWithin,
  grantChildCeiling,
  POSTURE_ORDER,
  resolveEnvironmentCeiling,
  type AuthorityCeiling,
} from "./tool-authority-ceiling.ts";
import {
  GATE_CLASS_CONTRACT,
  rejectionText,
  type AuthorityDecider,
  type AuthorityDecision,
  type AuthorityRequest,
  type AuthorityVerdict,
  type CorrectnessRejection,
} from "./tool-authority-contract.ts";
import {
  askToLiftRejection,
  auditDetail,
  coarseLedgerKey,
  ledgerKey,
  type EscalationOutcome,
  type LedgerEntry,
} from "./tool-authority-ledger.ts";

export {
  AUTHORITY_CEILING_ENV,
  POSTURE_ORDER,
  type AuthorityCeiling,
} from "./tool-authority-ceiling.ts";
export {
  GATE_CLASS_CONTRACT,
  type AuthorityDecider,
  type AuthorityDecision,
  type AuthorityRequest,
  type AuthorityVerdict,
  type GateClass,
  type GateClassContract,
} from "./tool-authority-contract.ts";
export type { SessionMode } from "./session-mode.ts";

function deciderFailureVerdict(name: string, error: unknown): CorrectnessRejection {
  const message = error instanceof Error ? error.message : String(error);
  return {
    outcome: "reject",
    gate: "correctness",
    reason: `sypi authority: the "${name}" policy source failed - ${message}`,
    remedy: `repair or remove this policy source, then retry the call (source: "${name}")`,
  };
}

interface AuthorityState {
  readonly mandatoryFloor: AuthorityDecider[];
  readonly deciders: AuthorityDecider[];
  readonly ledger: Map<string, LedgerEntry>;
  /**
   * Refusals indexed by what the call does rather than by its exact arguments, so respacing a
   * command or adding a field the tool ignores replays the refusal instead of asking again.
   */
  readonly coarseRefusals: Map<string, LedgerEntry>;
  /**
   * The escalation currently open for one action, keyed as {@link escalateOnce} describes. Tool
   * calls run in parallel, so an assistant message holding the same call twice would otherwise put
   * the same question twice and let whichever answer settled last stand - erasing a refusal with a
   * duplicate's yes.
   */
  readonly openEscalations: Map<string, Promise<EscalationOutcome>>;
  bypass: boolean;
  ceiling: AuthorityCeiling | undefined;
  sessionMode: SessionMode | undefined;
  sessionPosture: string;
  permissionApprovalHost: PermissionApprovalHost | undefined;
  permissionAuthorityService: PermissionAuthorityService | undefined;
  compatibilityDeciders: Set<AuthorityDecider>;
}

type PermissionPromptMode = "allow" | "deny" | "forward";

const authorityStates = new WeakMap<ToolAuthority, AuthorityState>();

function stateOf(authority: ToolAuthority): AuthorityState {
  const state = authorityStates.get(authority);
  if (state === undefined) throw new Error("tool authority is not initialized");
  return state;
}

/** Session-owned tool authority. Deciders and mutable decisions never cross instances. */
export class ToolAuthority {
  /**
   * Mandatory policy is supplied only while the host constructs the authority. It is kept apart
   * from the replaceable public policy registry, so an extension cannot shadow it by name.
   */
  constructor(mandatoryFloor: readonly AuthorityDecider[] = []) {
    authorityStates.set(this, {
      mandatoryFloor: [...mandatoryFloor],
      deciders: [],
      ledger: new Map(),
      coarseRefusals: new Map(),
      openEscalations: new Map(),
      bypass: false,
      ceiling: undefined,
      sessionMode: undefined,
      sessionPosture: "suggest",
      permissionApprovalHost: undefined,
      permissionAuthorityService: undefined,
      compatibilityDeciders: new Set(),
    });
  }

  registerDecider(decider: AuthorityDecider): void {
    const deciders = stateOf(this).deciders;
    const existing = deciders.findIndex((candidate) => candidate.name === decider.name);
    if (existing === -1) deciders.push(decider);
    else deciders[existing] = decider;
  }

  reset(): void {
    const state = stateOf(this);
    state.deciders.length = 0;
    state.compatibilityDeciders.clear();
    state.ledger.clear();
    state.coarseRefusals.clear();
    state.openEscalations.clear();
    state.bypass = false;
    state.ceiling = undefined;
    state.sessionMode = undefined;
    state.sessionPosture = "suggest";
  }

  resetSession(): void {
    const state = stateOf(this);
    for (const group of [state.mandatoryFloor, state.deciders]) {
      for (const decider of group) {
        if ("resetSession" in decider && typeof decider.resetSession === "function") {
          decider.resetSession();
        }
      }
    }
    state.ledger.clear();
    state.coarseRefusals.clear();
    state.openEscalations.clear();
    state.bypass = false;
    state.sessionMode = this.ceiling().initialMode;
    state.sessionPosture = "suggest";
    state.permissionAuthorityService?.resetSession();
  }

  ceiling(): AuthorityCeiling {
    const state = stateOf(this);
    state.ceiling ??= resolveEnvironmentCeiling();
    return state.ceiling;
  }

  setSessionMode(mode: SessionMode): boolean {
    const state = stateOf(this);
    if (mode === "auto" && !this.ceiling().autoApproveAllowed) return false;
    const from = this.currentSessionMode();
    state.sessionMode = mode;
    if (from !== mode) auditPostureChange("session mode", from, mode);
    return true;
  }

  currentSessionMode(): SessionMode {
    const state = stateOf(this);
    state.sessionMode ??= this.ceiling().initialMode;
    return state.sessionMode;
  }

  cycleSessionMode(): SessionMode {
    let mode = nextSessionMode(this.currentSessionMode());
    if (mode === "auto" && !this.ceiling().autoApproveAllowed) mode = "normal";
    this.setSessionMode(mode);
    return mode;
  }

  clampPosture(local: string): string {
    return clampPostureWithin(this.ceiling().posture, local);
  }

  setSessionPosture(posture: string): void {
    if (POSTURE_ORDER.includes(posture)) stateOf(this).sessionPosture = posture;
  }

  currentSessionPosture(): string {
    return stateOf(this).sessionPosture;
  }

  childCeiling(tools?: readonly string[]): string {
    return grantChildCeiling(
      this.ceiling(),
      this.clampPosture(this.currentSessionPosture()),
      this.currentSessionMode(),
      tools,
    );
  }

  setBypass(on: boolean): boolean {
    if (on && !this.ceiling().bypassAllowed) return false;
    const state = stateOf(this);
    const from = state.bypass;
    state.bypass = on;
    if (from !== state.bypass) auditPostureChange("bypass", String(from), String(state.bypass));
    return true;
  }

  isBypassed(): boolean {
    return stateOf(this).bypass;
  }

  clearLedger(reason: string): void {
    const state = stateOf(this);
    const cleared = state.ledger.size;
    if (cleared === 0 && state.coarseRefusals.size === 0) return;
    state.ledger.clear();
    state.coarseRefusals.clear();
    auditPostureChange("ledger", `${cleared} recorded`, `cleared: ${reason}`);
  }

  authorize(request: AuthorityRequest): Promise<AuthorityDecision> {
    return authorizeWith(this, request);
  }

  bindPermissionApprovalHost(host: PermissionApprovalHost | undefined): void {
    stateOf(this).permissionApprovalHost = host;
  }

  permissionApprovalHost(): PermissionApprovalHost | undefined {
    return stateOf(this).permissionApprovalHost;
  }

  bindPermissionAuthorityService(service: PermissionAuthorityService | undefined): void {
    const state = stateOf(this);
    state.permissionAuthorityService = service;
    const name = "sypi-permissions-core";
    const existing = state.mandatoryFloor.findIndex((candidate) => candidate.name === name);
    if (service === undefined) {
      if (existing !== -1) state.mandatoryFloor.splice(existing, 1);
      return;
    }
    for (let index = state.deciders.length - 1; index >= 0; index -= 1) {
      const candidate = state.deciders[index];
      if (candidate !== undefined && state.compatibilityDeciders.has(candidate)) {
        state.deciders.splice(index, 1);
      }
    }
    state.compatibilityDeciders.clear();
    const decider: AuthorityDecider = {
      name,
      decide: async (request) =>
        await service.decide(
          request,
          this.permissionApprovalHostFor(request, service.dependencies().approvalHost) ??
            service.dependencies().approvalHost,
        ),
    };
    if (existing === -1) state.mandatoryFloor.push(decider);
    else state.mandatoryFloor[existing] = decider;
  }

  permissionAuthorityService(): PermissionAuthorityService | undefined {
    return stateOf(this).permissionAuthorityService;
  }

  /** Private bridge for mandatory policy. Extensions receive neither UI nor ledger access. */
  permissionApprovalHostFor(
    request: AuthorityRequest,
    fallback?: PermissionApprovalHost,
  ): PermissionApprovalHost | undefined {
    const host = stateOf(this).permissionApprovalHost ?? fallback;
    if (host === undefined) return undefined;
    const bound = bindPermissionApprovalRequest(host, {
      ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
      clearLedger: (reason) => this.clearLedger(reason),
    });
    const mode = permissionPromptMode(this, request.tool);
    if (mode === "forward") return bound;
    return {
      operate: async (operation) =>
        operation.op === "prompt"
          ? mode === "allow"
            ? operation.options.includes("allow once")
              ? { op: "prompt", choice: "allow once" }
              : { op: "prompt" }
            : { op: "prompt" }
          : await bound.operate(operation),
    };
  }
}

/** Install host-owned policy that public extension registration cannot replace or reorder. */
export function registerMandatoryAuthorityDecider(
  authority: ToolAuthority,
  decider: AuthorityDecider,
): void {
  const floor = stateOf(authority).mandatoryFloor;
  const existing = floor.findIndex((candidate) => candidate.name === decider.name);
  if (existing === -1) floor.push(decider);
  else floor[existing] = decider;
}

const authorityContext = new AsyncLocalStorage<ToolAuthority>();
const fallbackAuthority = new ToolAuthority();

/** Bind every compatibility facade call inside `operation` to this session's authority. */
export function runWithToolAuthority<T>(authority: ToolAuthority, operation: () => T): T {
  return authorityContext.run(authority, operation);
}

/**
 * A bound call reaches its own session's authority; an unbound one shares `fallbackAuthority`,
 * so mode, posture, and bypass set outside `runWithToolAuthority` are process-wide, not per-session.
 */
function activeAuthority(): ToolAuthority {
  return authorityContext.getStore() ?? fallbackAuthority;
}

/** Register a policy source on the authority of the loading or running session. */
export function registerAuthorityDecider(decider: AuthorityDecider): void {
  activeAuthority().registerDecider(decider);
}

/** Register a transitional adapter that core removes once it owns the policy. */
export function registerCompatibilityAuthorityDecider(decider: AuthorityDecider): void {
  const authority = activeAuthority();
  const state = stateOf(authority);
  if (state.permissionAuthorityService !== undefined) return;
  authority.registerDecider(decider);
  state.compatibilityDeciders.add(decider);
}

/** Drop registered deciders and state from the active authority. Tests and runtime replacement. */
export function resetToolAuthority(): void {
  activeAuthority().reset();
}

/** Clear session-scoped decisions without dropping deciders. */
export function resetAuthoritySession(): void {
  activeAuthority().resetSession();
}

export function authorityCeiling(): AuthorityCeiling {
  return activeAuthority().ceiling();
}

export function setSessionMode(mode: SessionMode): boolean {
  return activeAuthority().setSessionMode(mode);
}

export function currentSessionMode(): SessionMode {
  return activeAuthority().currentSessionMode();
}

export function cycleSessionMode(): SessionMode {
  return activeAuthority().cycleSessionMode();
}

export function clampPosture(local: string): string {
  return activeAuthority().clampPosture(local);
}

export function setSessionPosture(posture: string): void {
  activeAuthority().setSessionPosture(posture);
}

export function currentSessionPosture(): string {
  return activeAuthority().currentSessionPosture();
}

export function childCeiling(tools?: readonly string[]): string {
  return activeAuthority().childCeiling(tools);
}

export function setAuthorityBypass(on: boolean): boolean {
  return activeAuthority().setBypass(on);
}

export function authorityBypassed(): boolean {
  return activeAuthority().isBypassed();
}

/** True only when this session has package-owned mandatory permission policy. */
export function hasCorePermissionAuthorityService(): boolean {
  return activeAuthority().permissionAuthorityService() !== undefined;
}

/** Read package-owned quarantine state for the compatibility status adapter. */
export function corePermissionQuarantineState(): QuarantineState | undefined {
  return activeAuthority().permissionAuthorityService()?.quarantineState();
}

/** Rearm package-owned quarantine from the compatibility command adapter. */
export function rearmCorePermissionQuarantine(): boolean {
  return activeAuthority().permissionAuthorityService()?.rearm() ?? false;
}

/** Record a policy-layer posture change so the log shows what authority was in force and when. */
export function recordPostureChange(change: string, from: string, to: string): void {
  auditPostureChange(change, from, to);
}

export function clearAuthorityLedger(reason: string): void {
  activeAuthority().clearLedger(reason);
}

export function permissionPromptMode(authority: ToolAuthority, tool: string): PermissionPromptMode {
  // Delegation is an internal capability: explicit rules and safety floors still decide first,
  // but an unmatched `agent` call never needs user consent. A child may not escalate any other
  // unmatched tool call because its parent already fixed the child's grant in the ceiling.
  if (tool === "agent") return "allow";
  if (authority.currentSessionMode() === "auto") return "allow";
  return authority.ceiling().tools === undefined ? "forward" : "deny";
}

/**
 * Ask about one rejection at a time, and apply the answer where it was asked. A call that arrives
 * while the same question is already open joins that answer instead of raising a second prompt: one
 * action is one question, and one question gets one decision, so a duplicate cannot overwrite a
 * refusal by settling after it. Recording inside the shared promise closes the same door for a
 * duplicate arriving just after the answer, which finds the ledger updated rather than a stale gap.
 *
 * Waiting is keyed on the coarse identity where there is one, so a caller that emits the same
 * action a dozen ways in one parallel batch gets one prompt rather than a dozen. Recording still
 * uses both keys: the exact one answers a byte-identical repeat, the coarse one a dressed-up repeat.
 */
function escalateOnce(
  state: AuthorityState,
  keys: { readonly exact: string; readonly coarse: string | undefined },
  request: AuthorityRequest,
  recorded: LedgerEntry,
): Promise<EscalationOutcome> {
  const asked = keys.coarse ?? keys.exact;
  const open = state.openEscalations.get(asked);
  if (open !== undefined) return open;
  const asking = askToLiftRejection(request, recorded).then((outcome) => {
    if (outcome === "lifted") {
      state.ledger.delete(keys.exact);
      if (keys.coarse !== undefined) state.coarseRefusals.delete(keys.coarse);
    } else if (outcome === "refused") {
      const refusal: LedgerEntry = { ...recorded, escalationRefused: true };
      state.ledger.set(keys.exact, refusal);
      if (keys.coarse !== undefined) state.coarseRefusals.set(keys.coarse, refusal);
    }
    state.openEscalations.delete(asked);
    return outcome;
  });
  state.openEscalations.set(asked, asking);
  return asking;
}

/**
 * Authorize one tool call. Called by the agent loop after the `tool_call` chain, on the arguments
 * that will execute.
 */
async function authorizeWith(
  authority: ToolAuthority,
  request: AuthorityRequest,
): Promise<AuthorityDecision> {
  const state = stateOf(authority);
  const detail = auditDetail(request.args);

  const ceilingVerdict = ceilingRejection(authority, request);
  if (ceilingVerdict !== undefined && ceilingVerdict.outcome === "reject") {
    const text = rejectionText(ceilingVerdict.reason, ceilingVerdict.remedy);
    auditGateDecision({
      tool: request.tool,
      call: request.toolCallId,
      verdict: "reject",
      gate: "security",
      decider: "ceiling",
      detail,
      reason: text,
    });
    return { authorized: false, reason: text };
  }

  const policyRequest = requestForPolicy(authority, request);

  // Plan (read-only) mode is a user-imposed session mode, so it gates before
  // the policy deciders, the retry ledger, and even a session bypass: the
  // read-only promise holds until the user toggles the mode off. Rejected here
  // means rejected every time while the mode is on (never recorded, so the
  // same call is re-evaluated the moment the mode ends).
  if (state.sessionMode === "plan" && isMutatingTool(request.tool)) {
    const text = rejectionText(
      `plan mode: \`${request.tool}\` denied`,
      "exit plan mode with Shift+Tab to allow mutations",
    );
    auditGateDecision({
      tool: request.tool,
      call: request.toolCallId,
      verdict: "reject",
      gate: "security",
      decider: "plan-mode",
      detail,
      reason: text,
    });
    return { authorized: false, reason: text };
  }

  if (state.bypass) {
    auditGateDecision({
      tool: request.tool,
      call: request.toolCallId,
      verdict: "bypass",
      decider: "session",
      detail,
    });
    return { authorized: true };
  }

  const key = ledgerKey(request);
  const coarseKey = coarseLedgerKey(request);
  const recorded =
    state.ledger.get(key) ??
    (coarseKey === undefined ? undefined : state.coarseRefusals.get(coarseKey));
  if (recorded !== undefined) {
    if (GATE_CLASS_CONTRACT[recorded.gate].retryStable || recorded.escalationRefused === true) {
      auditGateDecision({
        tool: request.tool,
        call: request.toolCallId,
        verdict: "replay",
        gate: recorded.gate,
        decider: recorded.decider,
        detail,
        reason: recorded.reason,
      });
      return { authorized: false, reason: recorded.reason };
    }
    if (GATE_CLASS_CONTRACT[recorded.gate].advisoryAfterRejection) {
      // A yes is spent on this one call - the entry goes, so the next identical call is
      // decided from scratch instead of inheriting this answer. A no is recorded and
      // replayed from here on, so refusing once ends the question for the session. A
      // prompt nobody answered records neither, and the next call asks again.
      const outcome = await escalateOnce(
        state,
        { exact: key, coarse: coarseKey },
        policyRequest,
        recorded,
      );
      if (outcome === "lifted") {
        auditGateDecision({
          tool: request.tool,
          call: request.toolCallId,
          verdict: "override",
          gate: recorded.gate,
          decider: recorded.decider,
          detail,
          reason: recorded.reason,
        });
        return { authorized: true };
      }
      auditGateDecision({
        tool: request.tool,
        call: request.toolCallId,
        verdict: "replay",
        gate: recorded.gate,
        decider: recorded.decider,
        detail,
        reason: recorded.reason,
      });
      return { authorized: false, reason: recorded.reason };
    }
  }

  for (const group of [state.mandatoryFloor, state.deciders]) {
    for (const decider of group) {
      let verdict: AuthorityVerdict;
      try {
        verdict = await decider.decide(policyRequest);
      } catch (error) {
        const failure = deciderFailureVerdict(decider.name, error);
        const text = rejectionText(failure.reason, failure.remedy);
        state.ledger.set(key, { gate: "correctness", decider: decider.name, reason: text });
        auditGateDecision({
          tool: request.tool,
          call: request.toolCallId,
          verdict: "reject",
          gate: "correctness",
          decider: decider.name,
          detail,
          reason: text,
        });
        return { authorized: false, reason: text };
      }
      if (verdict.outcome === "allow") continue;
      const text = rejectionText(verdict.reason, verdict.remedy);
      if (verdict.gate !== "security" || verdict.transient !== true) {
        state.ledger.set(key, { gate: verdict.gate, decider: decider.name, reason: text });
      }
      auditGateDecision({
        tool: request.tool,
        call: request.toolCallId,
        verdict: "reject",
        gate: verdict.gate,
        decider: decider.name,
        detail,
        reason: text,
      });
      return { authorized: false, reason: text };
    }
  }

  auditGateDecision({ tool: request.tool, call: request.toolCallId, verdict: "allow", detail });
  return { authorized: true };
}

export function authorizeToolCall(request: AuthorityRequest): Promise<AuthorityDecision> {
  return activeAuthority().authorize(request);
}
