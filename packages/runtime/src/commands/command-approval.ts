import {
  approvalDisplayAction,
  commandReviewBindings,
  normalizeCommandReviewCriteria,
  normalizeCommandReviewerSelection,
  reviewCommand,
  reviewerTimeoutSignal,
  type ChatReviewerSelection,
  type CommandAction,
  type CommandAuthorizationSnapshot,
  type CommandExecutionIdentity,
  type CommandReviewBackends,
  type CommandReviewBindings,
  type CommandReviewContext,
  type CommandReviewCriteria,
  type CommandReviewResult,
  type CommandReviewerSelection,
} from "./command-review.ts";

/** Ask always, independent model review, or Approve all (danger), respectively. */
export type CommandApprovalMode = "always-ask" | "auto-approve" | "approve-all";
export type CommandApprovalStage = "before-decision" | "before-execute";
export type CommandApprovalFallbackReason =
  | "always-ask"
  | "user-approval-required"
  | "review-unavailable"
  | "review-timeout"
  | "review-aborted"
  | "review-unsupported"
  | "review-malformed"
  | "review-uncertain"
  | "context-unavailable"
  | "stale-review-context"
  | "permission-now-requires-user"
  | "trusted-settings-unavailable";

/** Supplied by a trusted runtime snapshot; never read from a tool/model request. */
export interface TrustedCommandApprovalSettings {
  readonly revision: string;
  readonly mode?: CommandApprovalMode;
  readonly reviewer?: CommandReviewerSelection;
  readonly criteria?: CommandReviewCriteria;
}

export interface CommandApprovalCall {
  readonly callId: string;
  readonly execution: CommandExecutionIdentity;
  readonly action: CommandAction;
  readonly signal?: AbortSignal;
}

export type CurrentCommandAuthorization =
  | { readonly status: "denied"; readonly reason: string }
  | CommandAuthorizationSnapshot;

export interface CommandUserApprovalRequest {
  readonly callId: string;
  readonly execution: CommandExecutionIdentity;
  readonly mode: CommandApprovalMode;
  readonly reason: CommandApprovalFallbackReason;
  readonly action: Readonly<Record<string, unknown>>;
  readonly bindings: CommandReviewBindings;
}

export type CommandUserApprovalResponse =
  | { readonly status: "approved"; readonly binding: string }
  | { readonly status: "denied"; readonly binding: string };

export interface CommandDecisionReceipt {
  readonly mode: CommandApprovalMode;
  readonly source: "mode" | "user" | "review";
  readonly binding: string;
  readonly actionBinding: string;
  readonly contextBinding: string;
  readonly policyBinding: string;
  readonly review?: Extract<CommandReviewResult, { readonly status: "reviewed" }>;
}

export interface ExecuteAuthorizedCommand {
  readonly callId: string;
  readonly execution: CommandExecutionIdentity;
  readonly action: CommandAction;
  /** Snapshot for the effect consumer's immediate, same-owner authority guard. */
  readonly authorization: CommandAuthorizationSnapshot;
  readonly decision: CommandDecisionReceipt;
  readonly signal?: AbortSignal;
}

export type CommandApprovalResult<T> =
  | {
      readonly status: "executed";
      readonly result: T;
      readonly decision: CommandDecisionReceipt;
    }
  | {
      readonly status: "denied";
      readonly reason:
        | "hard-policy"
        | "authorization-unavailable"
        | "user-denied"
        | "approval-unavailable"
        | "review-denied"
        | "stale-decision";
      readonly explanation?: string;
      readonly review?: Extract<CommandReviewResult, { readonly status: "reviewed" }>;
      readonly next?: "change-action-or-trusted-review-settings";
    }
  | { readonly status: "cancelled" }
  | { readonly status: "execution-unknown" };

type CommandApprovalDenial = Extract<CommandApprovalResult<never>, { readonly status: "denied" }>;

export interface CommandApprovalBoundaryPorts<T> {
  /** This port resolves only the admitted, user-owned settings snapshot. */
  readonly resolveSettings: (
    execution: CommandExecutionIdentity,
  ) =>
    | TrustedCommandApprovalSettings
    | undefined
    | Promise<TrustedCommandApprovalSettings | undefined>;
  /** Must enforce hard permissions and live revocation independently of mode at both checkpoints. */
  readonly currentAuthorization: (
    call: CommandApprovalCall,
    stage: CommandApprovalStage,
  ) => CurrentCommandAuthorization | Promise<CurrentCommandAuthorization>;
  /** Remembered human consent never overrides a manual gate or independent review. */
  readonly hasPersistentConsent?: (call: CommandApprovalCall) => boolean;
  /** Returns current causal context; changed content invalidates a pending decision. */
  readonly readReviewContext: (
    call: CommandApprovalCall,
  ) => CommandReviewContext | Promise<CommandReviewContext>;
  /** Trusted runtime/UI boundary; only a user-originated response may approve. */
  readonly requestUserApproval: (request: CommandUserApprovalRequest) => unknown;
  readonly reviewBackends?: CommandReviewBackends;
  /** The sole effect port: revalidate same-owner authority immediately before the effect. */
  readonly executeAuthorized: (input: ExecuteAuthorizedCommand) => Promise<T>;
}

interface SettingsSnapshot {
  readonly mode: CommandApprovalMode;
  readonly revision: string;
  readonly reviewer?: CommandReviewerSelection;
  readonly criteria?: CommandReviewCriteria;
  readonly invalid: boolean;
}

interface ContextSnapshot {
  readonly value: CommandReviewContext;
  readonly available: boolean;
  readonly serialized: string;
}

const EMPTY_CONTEXT: CommandReviewContext = Object.freeze({
  userRequest: "",
  taskObjective: "",
  priorHistory: Object.freeze([]),
  localEvidence: Object.freeze([]),
  agentRationale: "",
});
const REVIEW_HISTORY_SOURCES = new Set(["user", "agent", "tool", "repository", "approval"]);
const REVIEW_EVIDENCE_SOURCES = new Set(["tool", "repository", "local-runtime"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function isDenseArray(value: unknown, maxLength: number): value is unknown[] {
  if (
    !Array.isArray(value) ||
    value.length > maxLength ||
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    return false;
  }
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) return false;
  }
  return true;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    isRecord(value) &&
    typeof value["aborted"] === "boolean" &&
    typeof value["addEventListener"] === "function" &&
    typeof value["removeEventListener"] === "function"
  );
}

function hasExactKeys(value: object, keys: readonly string[]): boolean {
  const actual = Reflect.ownKeys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return (
        descriptor !== undefined && descriptor.enumerable && Object.hasOwn(descriptor, "value")
      );
    })
  );
}

function checkedText(value: unknown, label: string, maxBytes = 256): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    Buffer.byteLength(value, "utf8") > maxBytes
  ) {
    throw new TypeError(`${label} is invalid`);
  }
  return value;
}

function snapshotIdentity(value: unknown): CommandExecutionIdentity {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, ["profileId", "runId", "generation", "configRevision"])
  ) {
    throw new TypeError("command execution identity is invalid");
  }
  return Object.freeze({
    profileId: checkedText(value["profileId"], "profile id"),
    runId: checkedText(value["runId"], "run id"),
    generation: checkedText(value["generation"], "generation"),
    configRevision: checkedText(value["configRevision"], "configuration revision"),
  });
}

function snapshotAction(value: unknown): CommandAction {
  if (!isPlainRecord(value) || !hasExactKeys(value, ["executable", "argv", "cwd", "environment"])) {
    throw new TypeError("command action is invalid");
  }
  if (!isDenseArray(value["argv"], 256)) {
    throw new TypeError("command argv is not bounded");
  }
  if (!isPlainRecord(value["environment"]) || Reflect.ownKeys(value["environment"]).length > 128) {
    throw new TypeError("command environment is not bounded");
  }
  const environment: Record<string, string> = Object.create(null);
  const seen = new Set<string>();
  for (const key of Reflect.ownKeys(value["environment"])) {
    if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) {
      throw new TypeError("command environment key is invalid");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value["environment"], key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("command environment must contain data values");
    }
    const folded = key.toLowerCase();
    if (seen.has(folded)) throw new TypeError("command environment keys collide");
    seen.add(folded);
    const entry = descriptor.value;
    if (
      typeof entry !== "string" ||
      entry.includes("\0") ||
      Buffer.byteLength(entry, "utf8") > 8 * 1024
    ) {
      throw new TypeError("command environment value is invalid");
    }
    environment[key] = entry;
  }
  const orderedEnvironment: Record<string, string> = Object.create(null);
  for (const [key, entry] of Object.entries(environment).toSorted(([left], [right]) =>
    left.localeCompare(right, "en"),
  )) {
    orderedEnvironment[key] = entry;
  }
  const argv = Object.freeze(
    value["argv"].map((item) => {
      if (
        typeof item !== "string" ||
        item.includes("\0") ||
        Buffer.byteLength(item, "utf8") > 8 * 1024
      ) {
        throw new TypeError("command argument is invalid");
      }
      return item;
    }),
  );
  const executable = checkedText(value["executable"], "command executable", 8 * 1024);
  const cwd = checkedText(value["cwd"], "command cwd", 8 * 1024);
  const action = Object.freeze({
    executable,
    argv,
    cwd,
    environment: Object.freeze(orderedEnvironment),
  });
  if (Buffer.byteLength(JSON.stringify(action), "utf8") > 32 * 1024) {
    throw new RangeError("command action exceeds its byte limit");
  }
  return action;
}

function snapshotCall(value: unknown): CommandApprovalCall {
  if (!isPlainRecord(value)) throw new TypeError("command call is invalid");
  const keys = Reflect.ownKeys(value);
  const allowedKeys = ["callId", "execution", "action", "signal"];
  if (
    keys.some((key) => typeof key !== "string" || !allowedKeys.includes(key)) ||
    !["callId", "execution", "action"].every((key) => Object.hasOwn(value, key))
  ) {
    throw new TypeError("command call has unknown or missing fields");
  }
  const signal = value["signal"];
  if (signal !== undefined && !isAbortSignal(signal)) {
    throw new TypeError("command signal is invalid");
  }
  return Object.freeze({
    callId: checkedText(value["callId"], "command call id"),
    execution: snapshotIdentity(value["execution"]),
    action: snapshotAction(value["action"]),
    ...(signal === undefined ? {} : { signal }),
  });
}

function snapshotAuthorization(value: unknown): CurrentCommandAuthorization {
  if (!isPlainRecord(value) || typeof value["status"] !== "string") {
    throw new TypeError("current authorization is invalid");
  }
  if (value["status"] === "denied") {
    if (!hasExactKeys(value, ["status", "reason"])) throw new TypeError("hard denial is malformed");
    checkedText(value["reason"], "denial reason", 2048);
    return Object.freeze({
      status: "denied",
      reason: "Current runtime policy denies this action.",
    });
  }
  if (
    value["status"] !== "allowed" ||
    !hasExactKeys(value, ["status", "userApprovalRequired", "authorizedScope", "evidence"]) ||
    typeof value["userApprovalRequired"] !== "boolean" ||
    !Array.isArray(value["authorizedScope"]) ||
    value["authorizedScope"].length > 12 ||
    !Array.isArray(value["evidence"]) ||
    value["evidence"].length > 12
  ) {
    throw new TypeError("current authorization is malformed");
  }
  const authorizedScope = Object.freeze(
    value["authorizedScope"].map((item) => checkedText(item, "authorized scope", 4096)),
  );
  const evidence = Object.freeze(
    value["evidence"].map((item) => {
      if (!isPlainRecord(item) || !hasExactKeys(item, ["label", "value"])) {
        throw new TypeError("current authorization evidence is malformed");
      }
      return Object.freeze({
        label: checkedText(item["label"], "authorization label", 1024),
        value: checkedText(item["value"], "authorization evidence", 4096),
      });
    }),
  );
  return Object.freeze({
    status: "allowed",
    userApprovalRequired: value["userApprovalRequired"],
    authorizedScope,
    evidence,
  });
}

function checkedMode(value: unknown): value is CommandApprovalMode {
  return value === "always-ask" || value === "auto-approve" || value === "approve-all";
}

function settingsSnapshot(value: unknown, execution: CommandExecutionIdentity): SettingsSnapshot {
  if (value === undefined) {
    return Object.freeze({
      mode: "always-ask",
      revision: execution.configRevision,
      invalid: false,
    });
  }
  if (
    !isPlainRecord(value) ||
    Reflect.ownKeys(value).some(
      (key) =>
        typeof key !== "string" || !["revision", "mode", "reviewer", "criteria"].includes(key),
    )
  ) {
    return Object.freeze({ mode: "always-ask", revision: execution.configRevision, invalid: true });
  }
  const revision = value["revision"];
  if (typeof revision !== "string" || revision !== execution.configRevision) {
    return Object.freeze({ mode: "always-ask", revision: execution.configRevision, invalid: true });
  }
  const selectedMode = value["mode"];
  if (selectedMode === undefined) {
    return Object.freeze({ mode: "always-ask", revision, invalid: false });
  }
  if (!checkedMode(selectedMode)) {
    return Object.freeze({ mode: "always-ask", revision, invalid: true });
  }
  let reviewer: CommandReviewerSelection | undefined;
  let criteria: CommandReviewCriteria | undefined;
  if (
    selectedMode === "auto-approve" &&
    value["reviewer"] !== undefined &&
    value["criteria"] !== undefined
  ) {
    try {
      reviewer = normalizeCommandReviewerSelection(value["reviewer"]);
      criteria = normalizeCommandReviewCriteria(value["criteria"]);
    } catch {
      return Object.freeze({ mode: "always-ask", revision, invalid: true });
    }
  }
  return Object.freeze({
    mode: selectedMode,
    revision,
    ...(reviewer === undefined ? {} : { reviewer }),
    ...(criteria === undefined ? {} : { criteria }),
    invalid: false,
  });
}

function isReviewContext(value: unknown): value is CommandReviewContext {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, [
      "userRequest",
      "taskObjective",
      "priorHistory",
      "localEvidence",
      "agentRationale",
    ]) ||
    typeof value["userRequest"] !== "string" ||
    typeof value["taskObjective"] !== "string" ||
    typeof value["agentRationale"] !== "string" ||
    !isDenseArray(value["priorHistory"], 12) ||
    !isDenseArray(value["localEvidence"], 12)
  ) {
    return false;
  }
  return (
    value["priorHistory"].every(
      (entry) =>
        isPlainRecord(entry) &&
        hasExactKeys(entry, ["source", "label", "content"]) &&
        typeof entry["source"] === "string" &&
        REVIEW_HISTORY_SOURCES.has(entry["source"]) &&
        typeof entry["label"] === "string" &&
        typeof entry["content"] === "string",
    ) &&
    value["localEvidence"].every(
      (entry) =>
        isPlainRecord(entry) &&
        hasExactKeys(entry, ["source", "label", "content"]) &&
        typeof entry["source"] === "string" &&
        REVIEW_EVIDENCE_SOURCES.has(entry["source"]) &&
        typeof entry["label"] === "string" &&
        typeof entry["content"] === "string",
    )
  );
}

function contextSnapshot(value: unknown): ContextSnapshot {
  if (value === undefined) {
    return Object.freeze({ value: EMPTY_CONTEXT, available: false, serialized: "unavailable" });
  }
  try {
    if (!isReviewContext(value)) {
      return Object.freeze({ value: EMPTY_CONTEXT, available: false, serialized: "unavailable" });
    }
    const snapshot: CommandReviewContext = Object.freeze({
      userRequest: value.userRequest,
      taskObjective: value.taskObjective,
      priorHistory: Object.freeze(
        value.priorHistory.map((entry) =>
          Object.freeze({ source: entry.source, label: entry.label, content: entry.content }),
        ),
      ),
      localEvidence: Object.freeze(
        value.localEvidence.map((entry) =>
          Object.freeze({ source: entry.source, label: entry.label, content: entry.content }),
        ),
      ),
      agentRationale: value.agentRationale,
    });
    const serialized = JSON.stringify(snapshot);
    if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > 48 * 1024) {
      return Object.freeze({ value: EMPTY_CONTEXT, available: false, serialized: "unavailable" });
    }
    return Object.freeze({ value: snapshot, available: true, serialized });
  } catch {
    return Object.freeze({ value: EMPTY_CONTEXT, available: false, serialized: "unavailable" });
  }
}

function policyValue(
  settings: SettingsSnapshot,
  execution: CommandExecutionIdentity,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    settingsRevision: settings.revision,
    mode: settings.mode,
    reviewer: settings.reviewer ?? null,
    criteria: settings.criteria ?? null,
    execution,
  });
}

function bindingsFor(input: {
  readonly call: CommandApprovalCall;
  readonly settings: SettingsSnapshot;
  readonly authorization: CurrentCommandAuthorization;
  readonly context: ContextSnapshot;
  readonly includeContext: boolean;
}): CommandReviewBindings {
  const { call, settings, authorization, context, includeContext } = input;
  const action = {
    callId: call.callId,
    execution: call.execution,
    action: call.action,
  };
  const contextValue = includeContext
    ? {
        available: context.available,
        serialized: context.serialized,
        authorization,
      }
    : { mode: "no-review-context" };
  return commandReviewBindings({
    action,
    context: contextValue,
    policy: policyValue(settings, call.execution),
  });
}

function decisionReceipt(input: {
  readonly mode: CommandApprovalMode;
  readonly source: CommandDecisionReceipt["source"];
  readonly bindings: CommandReviewBindings;
  readonly review?: Extract<CommandReviewResult, { readonly status: "reviewed" }>;
}): CommandDecisionReceipt {
  return Object.freeze({
    mode: input.mode,
    source: input.source,
    binding: input.bindings.decision,
    actionBinding: input.bindings.action,
    contextBinding: input.bindings.context,
    policyBinding: input.bindings.policy,
    ...(input.review === undefined ? {} : { review: input.review }),
  });
}

function failurePromptReason(
  reason: Extract<CommandReviewResult, { readonly status: "unavailable" }>["reason"],
): CommandApprovalFallbackReason {
  switch (reason) {
    case "timeout":
      return "review-timeout";
    case "aborted":
      return "review-aborted";
    case "unsupported":
      return "review-unsupported";
    case "malformed":
      return "review-malformed";
    case "uncertain":
      return "review-uncertain";
    case "incomplete-context":
      return "context-unavailable";
    case "transport":
      return "review-unavailable";
  }
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort))
      .catch(reject);
  });
}

function sameDecision(left: CommandReviewBindings, right: CommandReviewBindings): boolean {
  return (
    left.action === right.action &&
    left.context === right.context &&
    left.policy === right.policy &&
    left.decision === right.decision
  );
}

function deniedForAuthorization(
  authorization: CurrentCommandAuthorization | undefined,
): CommandApprovalDenial | undefined {
  if (authorization === undefined) {
    return { status: "denied", reason: "authorization-unavailable" };
  }
  if (authorization.status === "denied") {
    return {
      status: "denied",
      reason: "hard-policy",
      explanation: "Current runtime authorization policy denies this action.",
    };
  }
  return undefined;
}

export function createCommandApprovalBoundary<T>(ports: CommandApprovalBoundaryPorts<T>): {
  readonly execute: (call: CommandApprovalCall) => Promise<CommandApprovalResult<T>>;
} {
  const readAuthorization = async (
    call: CommandApprovalCall,
    stage: CommandApprovalStage,
  ): Promise<CurrentCommandAuthorization | undefined> => {
    if (call.signal?.aborted) return undefined;
    try {
      return snapshotAuthorization(await ports.currentAuthorization(call, stage));
    } catch {
      return undefined;
    }
  };

  const readContext = async (call: CommandApprovalCall): Promise<ContextSnapshot> => {
    if (call.signal?.aborted) return contextSnapshot(undefined);
    try {
      return contextSnapshot(await ports.readReviewContext(call));
    } catch {
      return contextSnapshot(undefined);
    }
  };

  const readSettings = async (call: CommandApprovalCall): Promise<SettingsSnapshot> => {
    try {
      return settingsSnapshot(await ports.resolveSettings(call.execution), call.execution);
    } catch {
      return Object.freeze({
        mode: "always-ask",
        revision: call.execution.configRevision,
        invalid: true,
      });
    }
  };

  const invoke = async (
    call: CommandApprovalCall,
    settings: SettingsSnapshot,
    bindings: CommandReviewBindings,
    source: CommandDecisionReceipt["source"],
    review?: Extract<CommandReviewResult, { readonly status: "reviewed" }>,
  ): Promise<CommandApprovalResult<T>> => {
    if (call.signal?.aborted) return { status: "cancelled" };
    const includeContext = source !== "mode";
    const context = includeContext ? await readContext(call) : contextSnapshot(undefined);
    if (call.signal?.aborted) return { status: "cancelled" };
    const authorization = await readAuthorization(call, "before-execute");
    const authorizationError = deniedForAuthorization(authorization);
    if (authorizationError) return authorizationError;
    if (authorization === undefined || authorization.status !== "allowed") {
      return { status: "denied", reason: "authorization-unavailable" };
    }
    if (authorization.userApprovalRequired && source !== "user") {
      return askFor(call, settings, "permission-now-requires-user");
    }
    const currentBindings = bindingsFor({
      call,
      settings,
      authorization,
      context,
      includeContext,
    });
    if (!sameDecision(currentBindings, bindings)) {
      if (source === "review") return askFor(call, settings, "stale-review-context");
      return { status: "denied", reason: "stale-decision" };
    }
    if (call.signal?.aborted) return { status: "cancelled" };
    const decision = decisionReceipt({
      mode: settings.mode,
      source,
      bindings,
      ...(review === undefined ? {} : { review }),
    });
    try {
      const result = await ports.executeAuthorized({
        callId: call.callId,
        execution: call.execution,
        action: call.action,
        authorization,
        decision,
        ...(call.signal === undefined ? {} : { signal: call.signal }),
      });
      return { status: "executed", result, decision };
    } catch {
      return { status: "execution-unknown" };
    }
  };

  const askFor = async (
    call: CommandApprovalCall,
    settings: SettingsSnapshot,
    reason: CommandApprovalFallbackReason,
  ): Promise<CommandApprovalResult<T>> => {
    if (call.signal?.aborted) return { status: "cancelled" };
    const context = await readContext(call);
    if (call.signal?.aborted) return { status: "cancelled" };
    const authorization = await readAuthorization(call, "before-decision");
    const authorizationError = deniedForAuthorization(authorization);
    if (authorizationError) return authorizationError;
    if (authorization === undefined || authorization.status !== "allowed") {
      return { status: "denied", reason: "authorization-unavailable" };
    }
    const bindings = bindingsFor({ call, settings, authorization, context, includeContext: true });
    const request: CommandUserApprovalRequest = Object.freeze({
      callId: call.callId,
      execution: call.execution,
      mode: settings.mode,
      reason,
      action: approvalDisplayAction(call.action),
      bindings,
    });
    let response: unknown;
    try {
      response = await raceAbort(Promise.resolve(ports.requestUserApproval(request)), call.signal);
    } catch {
      return call.signal?.aborted
        ? { status: "cancelled" }
        : { status: "denied", reason: "approval-unavailable" };
    }
    if (
      !isPlainRecord(response) ||
      !hasExactKeys(response, ["status", "binding"]) ||
      response["binding"] !== bindings.decision ||
      (response["status"] !== "approved" && response["status"] !== "denied")
    ) {
      return { status: "denied", reason: "stale-decision" };
    }
    if (response["status"] === "denied") return { status: "denied", reason: "user-denied" };
    return invoke(call, settings, bindings, "user");
  };

  const execute = async (value: CommandApprovalCall): Promise<CommandApprovalResult<T>> => {
    let call: CommandApprovalCall;
    try {
      call = snapshotCall(value);
    } catch {
      return { status: "denied", reason: "hard-policy" };
    }
    if (call.signal?.aborted) return { status: "cancelled" };
    const initialAuthorization = await readAuthorization(call, "before-decision");
    const authorizationError = deniedForAuthorization(initialAuthorization);
    if (authorizationError) return authorizationError;
    if (initialAuthorization === undefined || initialAuthorization.status !== "allowed") {
      return { status: "denied", reason: "authorization-unavailable" };
    }
    const settings = await readSettings(call);
    if (call.signal?.aborted) return { status: "cancelled" };
    if (initialAuthorization.userApprovalRequired) {
      return askFor(call, settings, "user-approval-required");
    }
    if (settings.invalid) return askFor(call, settings, "trusted-settings-unavailable");
    if (settings.mode === "always-ask" && !ports.hasPersistentConsent?.(call))
      return askFor(call, settings, "always-ask");

    if (settings.mode === "approve-all" || settings.mode === "always-ask") {
      // This omits only per-command review; invoke still refreshes live authorization before effect.
      const context = contextSnapshot(undefined);
      const bindings = bindingsFor({
        call,
        settings,
        authorization: initialAuthorization,
        context,
        includeContext: false,
      });
      return invoke(call, settings, bindings, "mode");
    }

    if (!settings.reviewer || !settings.criteria) {
      return askFor(call, settings, "review-unsupported");
    }
    const context = await readContext(call);
    if (call.signal?.aborted) return { status: "cancelled" };
    const currentAuthorization = await readAuthorization(call, "before-decision");
    const currentAuthorizationError = deniedForAuthorization(currentAuthorization);
    if (currentAuthorizationError) return currentAuthorizationError;
    if (currentAuthorization === undefined || currentAuthorization.status !== "allowed") {
      return { status: "denied", reason: "authorization-unavailable" };
    }
    if (currentAuthorization.userApprovalRequired) {
      return askFor(call, settings, "user-approval-required");
    }
    const bindings = bindingsFor({
      call,
      settings,
      authorization: currentAuthorization,
      context,
      includeContext: true,
    });
    const deadline = reviewerTimeoutSignal(call.signal);
    let reviewed: CommandReviewResult;
    try {
      const request = reviewCommand(
        {
          action: call.action,
          callId: call.callId,
          execution: call.execution,
          authorization: currentAuthorization,
          context: context.value,
          contextAvailable: context.available,
          selection: settings.reviewer,
          criteria: settings.criteria,
          bindings,
          signal: deadline.signal,
        },
        ports.reviewBackends ?? {},
      );
      reviewed = await raceAbort(request, deadline.signal);
    } catch {
      if (call.signal?.aborted) return { status: "cancelled" };
      const reason = deadline.timeout.aborted ? "review-timeout" : "review-unavailable";
      return askFor(call, settings, reason);
    }
    if (call.signal?.aborted) return { status: "cancelled" };
    if (reviewed.status === "unavailable") {
      return askFor(
        call,
        settings,
        failurePromptReason(deadline.timeout.aborted ? "timeout" : reviewed.reason),
      );
    }
    if (reviewed.bindings.decision !== bindings.decision) {
      return askFor(call, settings, "review-malformed");
    }
    if (reviewed.decision === "deny") {
      return {
        status: "denied",
        reason: "review-denied",
        explanation: reviewed.rationale,
        review: reviewed,
        next: "change-action-or-trusted-review-settings",
      };
    }
    return invoke(call, settings, bindings, "review", reviewed);
  };

  return Object.freeze({ execute });
}

export type {
  ChatReviewerSelection,
  CommandAction,
  CommandAuthorizationSnapshot,
  CommandExecutionIdentity,
  CommandReviewBackends,
  CommandReviewBindings,
  CommandReviewContext,
  CommandReviewCriteria,
  CommandReviewResult,
  CommandReviewerSelection,
};
