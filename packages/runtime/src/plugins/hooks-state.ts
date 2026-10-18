import {
  copyPluginHookValue,
  isPluginContinuation,
  isPluginControllerOutput,
  isPluginHookPhase,
  type PluginContinuation,
  type PluginContinuationCause,
  type PluginControllerOutput,
  type PluginHookFailure,
  type PluginHookPhase,
} from "../../../protocol/src/plugin-hooks-contract.ts";
import {
  isPluginHostHandler,
  isPluginHostId,
  isPluginHostRevision,
  isPluginHostScope,
  type PluginHostHandler,
  type PluginHostId,
  type PluginHostRevision,
  type PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";

export interface PluginHookSelection {
  readonly registrationId: PluginHostId;
  readonly handler: PluginHostHandler;
  readonly generation: PluginHostId;
  readonly phase: PluginHookPhase;
}
export interface PluginHookPolicy {
  readonly deadlineMs: number;
  readonly transformerFailure: "abort-phase" | "skip-transform";
  readonly observerFailure: "detach" | "record";
  readonly maxDepth: number;
  readonly maxContinuations: number;
}
export interface PluginHookAdmission {
  readonly scope: PluginHostScope;
  readonly order: readonly PluginHookSelection[];
  readonly policy: PluginHookPolicy;
}
export interface PluginHookLiveState {
  readonly stopEpoch: PluginHostRevision;
  readonly revocationEpoch: PluginHostRevision;
  readonly eligibilityEpoch: PluginHostRevision;
  readonly active: boolean;
  readonly authorityValid: boolean;
  readonly referencesRetained: boolean;
  readonly stopped: boolean;
  readonly revoked: boolean;
  readonly disabled: boolean;
  readonly disposed: boolean;
  readonly callbackActive: boolean;
  readonly unknownOutcome: boolean;
}
export type PluginContinuationRefusal = PluginHookFailure | "settled" | "limit" | "unknown-outcome";
export type PluginContinuationResult =
  | { readonly status: "created"; readonly record: PluginContinuation }
  | {
      readonly status: "consumed";
      readonly record: PluginContinuation;
      readonly suggestion: PluginControllerOutput;
    }
  | { readonly status: "refused"; readonly reason: PluginContinuationRefusal };

function exact(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === fields.length &&
    fields.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor?.enumerable === true && "value" in descriptor;
    })
  );
}
function bounded(value: unknown, maximum: number, minimum = 0): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}
function admission(value: unknown): value is PluginHookAdmission {
  if (
    !exact(value, ["scope", "order", "policy"]) ||
    !isPluginHostScope(value["scope"]) ||
    !Array.isArray(value["order"]) ||
    value["order"].length > 128 ||
    Object.getPrototypeOf(value["order"]) !== Array.prototype ||
    Reflect.ownKeys(value["order"]).length !== value["order"].length + 1 ||
    !exact(value["policy"], [
      "deadlineMs",
      "transformerFailure",
      "observerFailure",
      "maxDepth",
      "maxContinuations",
    ])
  )
    return false;
  const policy = value["policy"];
  if (
    !bounded(policy["deadlineMs"], 30000, 1) ||
    !bounded(policy["maxDepth"], 8) ||
    !bounded(policy["maxContinuations"], 32) ||
    (policy["transformerFailure"] !== "abort-phase" &&
      policy["transformerFailure"] !== "skip-transform") ||
    (policy["observerFailure"] !== "detach" && policy["observerFailure"] !== "record")
  )
    return false;
  const ids = new Set<string>();
  for (let index = 0; index < value["order"].length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value["order"], String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return false;
    const entry: unknown = descriptor.value;
    if (
      !exact(entry, ["registrationId", "handler", "generation", "phase"]) ||
      !isPluginHostId(entry["registrationId"]) ||
      !isPluginHostHandler(entry["handler"]) ||
      !isPluginHostId(entry["generation"]) ||
      !isPluginHookPhase(entry["phase"]) ||
      ids.has(entry["registrationId"])
    )
      return false;
    ids.add(entry["registrationId"]);
  }
  return true;
}
function live(value: unknown): value is PluginHookLiveState {
  const flags = [
    "active",
    "authorityValid",
    "referencesRetained",
    "stopped",
    "revoked",
    "disabled",
    "disposed",
    "callbackActive",
    "unknownOutcome",
  ];
  return (
    exact(value, ["stopEpoch", "revocationEpoch", "eligibilityEpoch", ...flags]) &&
    isPluginHostRevision(value["stopEpoch"]) &&
    isPluginHostRevision(value["revocationEpoch"]) &&
    isPluginHostRevision(value["eligibilityEpoch"]) &&
    flags.every((key) => typeof value[key] === "boolean")
  );
}
function fence(value: PluginHookLiveState): PluginContinuationRefusal | undefined {
  if (value.stopped) return "cancelled";
  if (value.revoked || !value.authorityValid) return "revoked";
  if (value.disposed) return "disposed";
  if (value.disabled || !value.referencesRetained) return "disabled";
  if (!value.active) return "settled";
  if (value.callbackActive) return "reentry";
  if (value.unknownOutcome) return "unknown-outcome";
  return undefined;
}
function sameScope(left: PluginHostScope, right: PluginHostScope): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId &&
    left.profileId === right.profileId &&
    left.runId === right.runId &&
    left.operationId === right.operationId &&
    left.generation === right.generation &&
    left.configRevision === right.configRevision
  );
}
function sameHandler(left: PluginHostHandler, right: PluginHostHandler): boolean {
  return (
    left.id === right.id &&
    left.inputContract === right.inputContract &&
    left.outputContract === right.outputContract
  );
}
function causeKey(value: PluginContinuationCause): string {
  switch (value.kind) {
    case "provider-complete":
      return JSON.stringify([value.kind, value.requestId]);
    case "tools-complete":
      return JSON.stringify([value.kind, value.batchId]);
    case "controller":
      return JSON.stringify([value.kind, value.continuationId]);
  }
}

/** Ephemeral run-owner bookkeeping only. No deserialization, callbacks, scheduling or authority production. */
export class PluginHooksState {
  readonly snapshot: PluginHookAdmission;
  readonly #records = new Map<PluginHostId, PluginContinuation>();
  readonly #causes = new Set<string>();
  #depth = 0;
  #ordinal = 0;
  #settled = false;

  private constructor(snapshot: PluginHookAdmission) {
    this.snapshot = copyPluginHookValue(snapshot);
  }

  /** Caller must separately resolve eligible registry records and trusted user policy before capture. */
  static capture(value: unknown): PluginHooksState | undefined {
    try {
      return admission(value) ? new PluginHooksState(value) : undefined;
    } catch {
      return undefined;
    }
  }

  ordered(phase: PluginHookPhase): readonly PluginHookSelection[] {
    return Object.freeze(this.snapshot.order.filter((entry) => entry.phase === phase));
  }

  createContinuation(
    continuationId: PluginHostId,
    handler: PluginHostHandler,
    cause: PluginContinuationCause,
    current: PluginHookLiveState,
  ): PluginContinuationResult {
    try {
      const candidate = {
        continuationId,
        scope: this.snapshot.scope,
        handler,
        cause,
        stopEpoch: current.stopEpoch,
        revocationEpoch: current.revocationEpoch,
        eligibilityEpoch: current.eligibilityEpoch,
        depth: this.#depth,
        ordinal: this.#ordinal,
        state: "pending" as const,
      };
      if (!live(current) || !isPluginContinuation(candidate))
        return { status: "refused", reason: "invalid-output" };
      const reason = fence(current);
      if (reason) {
        if (reason !== "reentry") this.#settled = true;
        return { status: "refused", reason };
      }
      if (this.#settled) return { status: "refused", reason: "settled" };
      if (!this.ordered("run.before_settle").some((entry) => sameHandler(entry.handler, handler)))
        return { status: "refused", reason: "unsupported-contract" };
      if (
        this.#records.has(continuationId) ||
        this.#causes.has(causeKey(cause)) ||
        [...this.#records.values()].some((record) => record.state === "pending")
      )
        return { status: "refused", reason: "stale" };
      if (cause.kind === "controller") {
        const parent = this.#records.get(cause.continuationId);
        if (!parent || parent.state !== "consumed") return { status: "refused", reason: "stale" };
      }
      if (this.#records.size >= 33) return { status: "refused", reason: "capacity" };
      const record = copyPluginHookValue(candidate);
      this.#records.set(continuationId, record);
      this.#causes.add(causeKey(cause));
      return { status: "created", record };
    } catch {
      return { status: "refused", reason: "invalid-output" };
    }
  }

  consume(
    record: PluginContinuation,
    output: unknown,
    current: PluginHookLiveState,
  ): PluginContinuationResult {
    try {
      if (!isPluginContinuation(record) || !live(current))
        return { status: "refused", reason: "invalid-output" };
      const owned = this.#records.get(record.continuationId);
      if (
        !owned ||
        !sameScope(owned.scope, record.scope) ||
        !sameHandler(owned.handler, record.handler) ||
        causeKey(owned.cause) !== causeKey(record.cause) ||
        owned.depth !== record.depth ||
        owned.ordinal !== record.ordinal ||
        owned.stopEpoch !== record.stopEpoch ||
        owned.revocationEpoch !== record.revocationEpoch ||
        owned.eligibilityEpoch !== record.eligibilityEpoch ||
        record.state !== "pending" ||
        owned.state !== "pending"
      )
        return { status: "refused", reason: "stale" };
      const reason =
        fence(current) ??
        (this.#settled ? "settled" : undefined) ??
        (owned.stopEpoch !== current.stopEpoch ||
        owned.revocationEpoch !== current.revocationEpoch ||
        owned.eligibilityEpoch !== current.eligibilityEpoch
          ? "stale"
          : undefined) ??
        (!isPluginControllerOutput(output) ? "invalid-output" : undefined);
      if (reason) {
        this.#records.set(
          owned.continuationId,
          copyPluginHookValue({ ...owned, state: "refused" }),
        );
        if (reason !== "reentry" && reason !== "invalid-output") this.#settled = true;
        return { status: "refused", reason };
      }
      if (!isPluginControllerOutput(output)) return { status: "refused", reason: "invalid-output" };
      if (
        output.decision === "continue" &&
        (owned.depth >= this.snapshot.policy.maxDepth ||
          owned.ordinal >= this.snapshot.policy.maxContinuations)
      ) {
        this.#records.set(
          owned.continuationId,
          copyPluginHookValue({ ...owned, state: "refused" }),
        );
        this.#settled = true;
        return { status: "refused", reason: "limit" };
      }
      const consumed = copyPluginHookValue({ ...owned, state: "consumed" as const });
      this.#records.set(owned.continuationId, consumed);
      if (output.decision === "settle") this.#settled = true;
      else {
        this.#depth++;
        this.#ordinal++;
      }
      return { status: "consumed", record: consumed, suggestion: copyPluginHookValue(output) };
    } catch {
      return { status: "refused", reason: "invalid-output" };
    }
  }
}

/** Cancellation overrides captured failure policy; no implicit untransformed fallback. */
export function pluginTransformFailureDisposition(
  policy: PluginHookPolicy,
  failure: PluginHookFailure,
): "abort-phase" | "skip-transform" {
  return failure === "cancelled" ||
    failure === "revoked" ||
    failure === "disabled" ||
    failure === "disposed"
    ? "abort-phase"
    : policy.transformerFailure;
}
