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
import {
  bindPermissionApprovalRequest,
  type PermissionApprovalHost,
} from "./permission-approval-host.ts";
import { isMutatingTool, isPlanMode } from "./plan-mode.ts";
import type { PermissionAuthorityService } from "./permission-authority-service.ts";
import type { QuarantineState } from "./permission-quarantine.ts";

/**
 * How a rejection behaves. Declared as data rather than left to each decider's discretion, because
 * the whole point of deciding here is that the degradation rules are not the policy layer's to pick.
 */
export type GateClass = "security" | "correctness" | "policy";

export interface GateClassContract {
  /** A rejection is replayed on an identical later call instead of being decided again. */
  readonly retryStable: boolean;
  /** A rejection must name what the caller can do about it. Enforced in the verdict type. */
  readonly requiresRemedy: boolean;
  /**
   * A rejection can be lifted for one call, but only by a person answering a fresh prompt. Never
   * by the caller repeating itself: repetition is not consent, and a model steered by injected text
   * repeats for free.
   */
  readonly advisoryAfterRejection: boolean;
}

/**
 * `security` never degrades and never becomes advisory, and its rejection is replayed, so a caller
 * repeating the call cannot re-litigate a decision that already stands.
 *
 * `correctness` never degrades either, and always says what would make the call answerable - but it
 * is deliberately not replayed. It is a statement about the context ("nobody can answer this here"),
 * and its remedy is usually to change that context; memoizing it would make the remedy a lie.
 *
 * `policy` rejects once with its remedy, and a caller that insists gets the question put to the
 * user rather than an automatic pass - so a convention cannot deadlock the loop, and cannot be
 * talked past either. With nobody to ask, the rejection stands.
 */
export const GATE_CLASS_CONTRACT: Readonly<Record<GateClass, GateClassContract>> = {
  security: { retryStable: true, requiresRemedy: false, advisoryAfterRejection: false },
  correctness: { retryStable: false, requiresRemedy: true, advisoryAfterRejection: false },
  policy: { retryStable: false, requiresRemedy: true, advisoryAfterRejection: true },
};

/** Level a subagent may not exceed. Higher is more autonomous. */
export const POSTURE_ORDER: readonly string[] = ["suggest", "copilot", "autopilot"];

/**
 * What a parent process grants a child. A child never widens this: it may lower each field, never
 * raise one, so authority a parent does not hold cannot appear in a subagent.
 */
export interface AuthorityCeiling {
  /** Tool names the child may call. `undefined` leaves the host's own tool allowlist in charge. */
  readonly tools?: readonly string[];
  /** May this process stand its deciders down for the session. */
  readonly bypassAllowed: boolean;
  /** Highest posture the policy layer may resolve to. One of {@link POSTURE_ORDER}. */
  readonly posture: string;
}

/** Unrestricted: what a top-level session holds when no parent handed it a ceiling. */
const OWNER_CEILING: AuthorityCeiling = { bypassAllowed: true, posture: "autopilot" };

/**
 * What a subagent gets when its parent published no ceiling. A child that cannot prove what it was
 * granted is treated as granted the least, so a spawn path that forgets to publish fails closed.
 */
const UNDECLARED_CHILD_CEILING: AuthorityCeiling = { bypassAllowed: false, posture: "suggest" };

/** Environment variable carrying the parent's ceiling to a child process, JSON-encoded. */
export const AUTHORITY_CEILING_ENV = "SYPI_AUTHORITY_CEILING";

/** Marker a spawned subagent carries. Set by the spawning side, read here only to fail closed. */
const SUBAGENT_ENV = "SYPI_SUBAGENT";

export interface AuthorityRequest {
  readonly tool: string;
  readonly toolCallId: string;
  /** The arguments that will execute, after the whole `tool_call` chain. */
  readonly args: Record<string, unknown>;
  readonly cwd: string;
  /** Honor project-scoped profile policy only after host trust resolution. */
  readonly projectTrusted?: boolean;
  /**
   * Ask the user to choose between `options`, resolving to the chosen one or `undefined` when they
   * dismiss it. Absent when no human can answer - a decider must then fail closed rather than
   * assume consent.
   */
  readonly prompt?: (title: string, options: readonly string[]) => Promise<string | undefined>;
  readonly notify: (message: string, level: "info" | "warning" | "error") => void;
}

/**
 * A rejection's shape is its class's contract in the type system: `correctness` and `policy` cannot
 * be written without the remedy their contract requires.
 */
export type AuthorityVerdict =
  | { readonly outcome: "allow" }
  | {
      readonly outcome: "reject";
      readonly gate: "security";
      readonly reason: string;
      readonly remedy?: string;
      /**
       * The question went unanswered rather than being answered no - the user dismissed the
       * prompt. Not recorded, so dismissing has no lasting effect and the next identical call
       * asks again. A decision is what the ledger holds; this is the absence of one.
       */
      readonly transient?: boolean;
    }
  | {
      readonly outcome: "reject";
      readonly gate: "correctness";
      readonly reason: string;
      readonly remedy: string;
    }
  | {
      readonly outcome: "reject";
      readonly gate: "policy";
      readonly reason: string;
      readonly remedy: string;
    };

type CorrectnessRejection = Extract<
  AuthorityVerdict,
  { readonly outcome: "reject"; readonly gate: "correctness" }
>;

function deciderFailureVerdict(name: string, error: unknown): CorrectnessRejection {
  const message = error instanceof Error ? error.message : String(error);
  return {
    outcome: "reject",
    gate: "correctness",
    reason: `sypi authority: the "${name}" policy source failed - ${message}`,
    remedy: `repair or remove this policy source, then retry the call (source: "${name}")`,
  };
}

export interface AuthorityDecider {
  /** Recorded against every decision this decider makes. */
  readonly name: string;
  decide(request: AuthorityRequest): Promise<AuthorityVerdict>;
}

/** Outcome the agent loop acts on. */
export interface AuthorityDecision {
  readonly authorized: boolean;
  readonly reason?: string;
}

interface LedgerEntry {
  readonly gate: GateClass;
  /**
   * The user was asked to lift this rejection and said no. Recorded so an advisory class stops
   * asking: a caller that repeats after a refusal is answered from here, and cannot wear the user
   * down by making the same request until one prompt is misread.
   */
  readonly escalationRefused?: boolean;
  readonly decider: string;
  readonly reason: string;
}

function parseCeiling(raw: string): AuthorityCeiling | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const value = parsed as Record<string, unknown>;
  const posture =
    typeof value["posture"] === "string" && POSTURE_ORDER.includes(value["posture"])
      ? value["posture"]
      : "suggest";
  const tools = Array.isArray(value["tools"])
    ? value["tools"].filter((t): t is string => typeof t === "string")
    : undefined;
  return {
    bypassAllowed: value["bypassAllowed"] === true,
    posture,
    ...(tools === undefined ? {} : { tools }),
  };
}

interface AuthorityState {
  readonly mandatoryFloor: AuthorityDecider[];
  readonly deciders: AuthorityDecider[];
  readonly ledger: Map<string, LedgerEntry>;
  bypass: boolean;
  ceiling: AuthorityCeiling | undefined;
  sessionPosture: string;
  permissionApprovalHost: PermissionApprovalHost | undefined;
  permissionAuthorityService: PermissionAuthorityService | undefined;
  compatibilityDeciders: Set<AuthorityDecider>;
}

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
      bypass: false,
      ceiling: undefined,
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
    state.bypass = false;
    state.ceiling = undefined;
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
    state.bypass = false;
    state.sessionPosture = "suggest";
    state.permissionAuthorityService?.resetSession();
  }

  ceiling(): AuthorityCeiling {
    const state = stateOf(this);
    if (state.ceiling !== undefined) return state.ceiling;
    const raw = process.env[AUTHORITY_CEILING_ENV];
    const declared = raw === undefined || raw === "" ? undefined : parseCeiling(raw);
    state.ceiling =
      declared ?? (process.env[SUBAGENT_ENV] === "1" ? UNDECLARED_CHILD_CEILING : OWNER_CEILING);
    return state.ceiling;
  }

  clampPosture(local: string): string {
    const limit = POSTURE_ORDER.indexOf(this.ceiling().posture);
    const wanted = POSTURE_ORDER.indexOf(local);
    if (limit === -1 || wanted === -1) return local;
    if (wanted <= limit) return local;
    const clamped = POSTURE_ORDER[limit];
    return clamped === undefined ? local : clamped;
  }

  setSessionPosture(posture: string): void {
    if (POSTURE_ORDER.includes(posture)) stateOf(this).sessionPosture = posture;
  }

  currentSessionPosture(): string {
    return stateOf(this).sessionPosture;
  }

  childCeiling(tools?: readonly string[]): string {
    const current = this.ceiling();
    const granted: AuthorityCeiling = {
      bypassAllowed: false,
      posture: this.clampPosture(this.currentSessionPosture()),
      ...(tools === undefined
        ? current.tools === undefined
          ? {}
          : { tools: current.tools }
        : {
            tools:
              current.tools === undefined
                ? tools
                : tools.filter((tool) => current.tools?.includes(tool)),
          }),
    };
    return JSON.stringify(granted);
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
    const ledger = stateOf(this).ledger;
    if (ledger.size === 0) return;
    const cleared = ledger.size;
    ledger.clear();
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
          this.permissionApprovalHostFor(request) ?? service.dependencies().approvalHost,
        ),
    };
    if (existing === -1) state.mandatoryFloor.push(decider);
    else state.mandatoryFloor[existing] = decider;
  }

  permissionAuthorityService(): PermissionAuthorityService | undefined {
    return stateOf(this).permissionAuthorityService;
  }

  /** Private bridge for mandatory policy. Extensions receive neither UI nor ledger access. */
  permissionApprovalHostFor(request: AuthorityRequest): PermissionApprovalHost | undefined {
    const host = stateOf(this).permissionApprovalHost;
    return host === undefined
      ? undefined
      : bindPermissionApprovalRequest(host, {
          ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
          clearLedger: (reason) => this.clearLedger(reason),
        });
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

/** Bind compatibility facade calls to one session without a process-global current pointer. */
export function runWithToolAuthority<T>(authority: ToolAuthority, operation: () => T): T {
  return authorityContext.run(authority, operation);
}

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

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${stableStringify(member)}`).join(",")}}`;
}

/** Identity of a call for ledger purposes: same tool, same arguments, same answer. */
function ledgerKey(request: AuthorityRequest): string {
  return `${request.tool} ${stableStringify(request.args)}`;
}

/** The part of a call worth naming in the log. Never the whole argument object. */
function auditDetail(args: Record<string, unknown>): string | undefined {
  for (const field of ["command", "path", "file", "filePath", "url"]) {
    const value = args[field];
    if (typeof value === "string") return value;
  }
  return undefined;
}

/** L16's `"<what> - <action>"` shape, so the model reads the remedy as the next step. */
function rejectionText(reason: string, remedy: string | undefined): string {
  return remedy === undefined ? reason : `${reason} - ${remedy}`;
}

/**
 * Deny with the ceiling's own voice. A subagent asking for a tool its parent did not grant is not a
 * policy question, so no decider is consulted and no prompt can widen it.
 */
function ceilingRejection(
  authority: ToolAuthority,
  request: AuthorityRequest,
): AuthorityVerdict | undefined {
  const tools = authority.ceiling().tools;
  if (tools === undefined || tools.includes(request.tool)) return undefined;
  return {
    outcome: "reject",
    gate: "security",
    reason: `sypi authority: this subagent was not granted the \`${request.tool}\` tool`,
    remedy: "ask the owning session to run it, or spawn the subagent with that tool granted",
  };
}

const KEEP_REJECTION = "keep the rejection";
const RUN_ANYWAY = "run it anyway";

/**
 * Put an advisory rejection back to the user, once, for one call. Insisting is what gets the
 * question asked; only the answer gets the call through. No prompt means no one to ask, which is a
 * no - the same rule a decider follows - and a prompt that fails is read the same way.
 */
async function userLiftsRejection(
  request: AuthorityRequest,
  recorded: LedgerEntry,
): Promise<boolean> {
  if (request.prompt === undefined) return false;
  try {
    const choice = await request.prompt(`${recorded.reason} - run this anyway?`, [
      KEEP_REJECTION,
      RUN_ANYWAY,
    ]);
    return choice === RUN_ANYWAY;
  } catch {
    return false;
  }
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

  // Plan (read-only) mode is a user-imposed session mode, so it gates before
  // the policy deciders, the retry ledger, and even a /fuckit bypass: the
  // read-only promise holds until the user toggles the mode off. Rejected here
  // means rejected every time while the mode is on (never recorded, so the
  // same call is re-evaluated the moment the mode ends).
  if (isPlanMode() && isMutatingTool(request.tool)) {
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
  const recorded = state.ledger.get(key);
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
      // replayed from here on, so refusing once ends the question for the session.
      if (await userLiftsRejection(request, recorded)) {
        state.ledger.delete(key);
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
      state.ledger.set(key, { ...recorded, escalationRefused: true });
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
        verdict = await decider.decide(request);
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
