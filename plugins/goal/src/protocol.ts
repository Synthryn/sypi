import { types } from "node:util";
import {
  isPluginHostId,
  isPluginHostRevision,
  isPluginHostPackage,
  isPluginHostScope,
  type PluginHostId as Id,
  type PluginHostRevision as Revision,
  type PluginHostPackage,
  type PluginHostScope,
} from "../../../packages/protocol/src/plugin-host-contract.ts";
import { parseControlFrame } from "../../../packages/protocol/src/session-contract.ts";

export type { Id, Revision };
export type Ref = Id;
export type Phase = "running" | "stopping" | "stopped" | "completed" | "unknown";
export interface PayloadV1 {
  readonly schemaVersion: 1;
  readonly goalText: string;
  readonly progressNote: string;
  readonly phase: Phase;
  readonly checkpointId: Ref;
  readonly receiptCursorRef: Ref;
}
export interface EnvelopeV1 {
  readonly formatVersion: 1;
  readonly workflowId: Id;
  readonly revision: Revision;
  readonly namespace: Ref;
  readonly package: PluginHostPackage;
  readonly original: {
    readonly scope: PluginHostScope;
    readonly snapshotRef: Ref;
    readonly historyCutRef: Ref;
  };
  readonly currentWorkId: Ref | null;
  readonly lastResume: null | {
    readonly requestId: Id;
    readonly sourceRevision: Revision;
    readonly linkedWorkId: Ref;
    readonly admittedRevision: Revision;
  };
  readonly retainedReferences: readonly Ref[];
  readonly payload: PayloadV1;
}

const encoder = new TextEncoder();
function invalid(): never {
  throw new TypeError("invalid goal data");
}
export class IncompatibleGoalDataError extends TypeError {}

function wellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

// Inspect descriptors before reading: a capture must not invoke caller code.
function copyData(value: unknown, depth = 0): unknown {
  if (depth > 16) return invalid();
  if (Object.hasOwn(Object.prototype, "toJSON") || Object.hasOwn(Array.prototype, "toJSON"))
    return invalid();
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (!wellFormedUnicode(value) || value.includes("\0")) return invalid();
    return value;
  }
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : invalid();
  if (typeof value !== "object" || types.isProxy(value)) return invalid();
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype)
    return invalid();
  const result: Record<string, unknown> = Object.create(null);
  const items: unknown[] = [];
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== (value as unknown[]).length + 1) return invalid();
  for (const key of keys) {
    if (array && key === "length") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      typeof key !== "string" ||
      !wellFormedUnicode(key) ||
      key.includes("\0") ||
      !descriptor?.enumerable ||
      !Object.hasOwn(descriptor, "value")
    )
      return invalid();
    if (array) {
      if (key !== String(items.length)) return invalid();
      items.push(copyData(descriptor.value, depth + 1));
    } else result[key] = copyData(descriptor.value, depth + 1);
  }
  return Object.freeze(array ? items : result);
}
export function exactGoalObject(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
export function captureGoalData(value: unknown): unknown {
  return copyData(value);
}
export function isGoalText(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    wellFormedUnicode(value) &&
    !value.includes("\0") &&
    encoder.encode(value).length <= maximum
  );
}
function bounded(value: unknown, maximum: number): void {
  if (encoder.encode(JSON.stringify(value)).length > maximum) return invalid();
}
function payload(value: unknown): PayloadV1 {
  if (
    !exactGoalObject(value, [
      "schemaVersion",
      "goalText",
      "progressNote",
      "phase",
      "checkpointId",
      "receiptCursorRef",
    ])
  )
    return invalid();
  if (value["schemaVersion"] !== 1) throw new IncompatibleGoalDataError("unsupported goal schema");
  if (
    !isGoalText(value["goalText"], 8192) ||
    !value["goalText"].trim() ||
    !isGoalText(value["progressNote"], 2048) ||
    typeof value["phase"] !== "string" ||
    !["running", "stopping", "stopped", "completed", "unknown"].includes(value["phase"]) ||
    !isPluginHostId(value["checkpointId"]) ||
    !isPluginHostId(value["receiptCursorRef"])
  )
    return invalid();
  bounded(value, 16384);
  return value as unknown as PayloadV1;
}
export function captureGoalPayload(value: unknown): PayloadV1 {
  return payload(copyData(value));
}
export function captureGoalEnvelope(input: unknown): EnvelopeV1 {
  const value = copyData(input);
  if (
    !exactGoalObject(value, [
      "formatVersion",
      "workflowId",
      "revision",
      "namespace",
      "package",
      "original",
      "currentWorkId",
      "lastResume",
      "retainedReferences",
      "payload",
    ])
  )
    return invalid();
  if (value["formatVersion"] !== 1) throw new IncompatibleGoalDataError("unsupported goal format");
  const original = value["original"];
  const resume = value["lastResume"];
  const references = value["retainedReferences"];
  if (
    !isPluginHostId(value["workflowId"]) ||
    !isPluginHostRevision(value["revision"]) ||
    !isPluginHostId(value["namespace"]) ||
    !isPluginHostPackage(value["package"]) ||
    !exactGoalObject(original, ["scope", "snapshotRef", "historyCutRef"]) ||
    !isPluginHostScope(original["scope"]) ||
    !isPluginHostId(original["snapshotRef"]) ||
    !isPluginHostId(original["historyCutRef"]) ||
    !(value["currentWorkId"] === null || isPluginHostId(value["currentWorkId"])) ||
    !(
      resume === null ||
      (exactGoalObject(resume, [
        "requestId",
        "sourceRevision",
        "linkedWorkId",
        "admittedRevision",
      ]) &&
        isPluginHostId(resume["requestId"]) &&
        isPluginHostRevision(resume["sourceRevision"]) &&
        isPluginHostId(resume["linkedWorkId"]) &&
        isPluginHostRevision(resume["admittedRevision"]))
    ) ||
    !Array.isArray(references) ||
    references.length > 128 ||
    !references.every(
      (item: unknown, index: number) =>
        isPluginHostId(item) && (index === 0 || references[index - 1] < item),
    )
  )
    return invalid();
  payload(value["payload"]);
  bounded(value, 32768);
  return value as unknown as EnvelopeV1;
}

// Private LF-delimited JSON only; no public transport method is registered.
function parse(frame: Uint8Array, maximum: number): unknown {
  if (frame.length === 0 || frame.length - 1 > maximum) return invalid();
  return parseControlFrame(frame).value;
}
export function decodeGoalPayload(frame: Uint8Array): PayloadV1 {
  return captureGoalPayload(parse(frame, 16384));
}
export function decodeGoalEnvelope(frame: Uint8Array): EnvelopeV1 {
  return captureGoalEnvelope(parse(frame, 32768));
}

export type AdmissionFailure =
  | "conflict"
  | "already-active"
  | "already-completed"
  | "uncertain"
  | "revoked"
  | "unavailable"
  | "capacity"
  | "invalid";
export type AdmittedV1 = {
  readonly status: "admitted";
  readonly workflowId: Id;
  readonly workId: Ref;
  readonly revision: Revision;
};
export interface StoredAdmissionV1 {
  readonly requestId: Id;
  readonly workflowId: Id;
  readonly sourceRevision: Revision | null;
  readonly originalSnapshotRef: Ref;
  readonly result: AdmittedV1 | { readonly status: AdmissionFailure };
}
export type AdmissionResultV1 =
  | AdmittedV1
  | { readonly status: "existing"; readonly result: StoredAdmissionV1 }
  | { readonly status: AdmissionFailure };
export type ReconciliationResultV1 =
  | {
      readonly status: "reconciled";
      readonly disposition: "stopped" | "completed";
      readonly envelope: EnvelopeV1;
      readonly retiredWorkId: Ref;
    }
  | {
      readonly status: "reconciled";
      readonly disposition: "unknown";
      readonly envelope: EnvelopeV1;
      readonly retiredWorkId: null;
    }
  | { readonly status: "conflict" | "revoked" | "incompatible" | "unavailable" };

declare const scopedHandle: unique symbol;
declare const trustedRequest: unique symbol;
declare const currentOwner: unique symbol;
// These private nominal types describe required host capabilities, not implementations.
export type ScopedHostHandle = { readonly [scopedHandle]: true };
export type TrustedUserRequest = { readonly [trustedRequest]: true };
export type VerifiedCurrentOwnerEpoch = { readonly [currentOwner]: true };
export interface GoalPortsV1 {
  read(
    handle: ScopedHostHandle,
    workflowId: Id,
  ): Promise<
    | { readonly status: "found"; readonly envelope: EnvelopeV1 }
    | { readonly status: "absent" | "incompatible" | "unavailable" | "revoked" }
  >;
  compareReplace(
    handle: ScopedHostHandle,
    workflowId: Id,
    expectedRevision: Revision,
    update: { readonly progressNote: string; readonly receiptCursorRef: Ref },
    retainedReferenceProposal: readonly Ref[],
  ): Promise<
    | { readonly status: "committed"; readonly envelope: EnvelopeV1 }
    | {
        readonly status:
          | "conflict"
          | "invalid"
          | "capacity"
          | "revoked"
          | "unavailable"
          | "uncertain";
      }
  >;
  admitLinkedContinuation(
    user: TrustedUserRequest,
    input: {
      readonly requestId: Id;
      readonly workflowId: Id;
      readonly sourceRevision: Revision;
      readonly originalSnapshotRef: Ref;
    },
  ): Promise<AdmissionResultV1>;
  lookupAdmission(
    user: TrustedUserRequest,
    requestId: Id,
  ): Promise<
    | { readonly status: "found"; readonly result: StoredAdmissionV1 }
    | { readonly status: "absent" | "revoked" | "unavailable" | "uncertain" }
  >;
  createWorkflow(
    user: TrustedUserRequest,
    input: { readonly requestId: Id; readonly goalText: string },
  ): Promise<AdmissionResultV1>;
  deleteWorkflow(
    user: TrustedUserRequest,
    workflowId: Id,
    expectedRevision: Revision,
  ): Promise<{
    readonly status: "deleted" | "conflict" | "busy" | "uncertain" | "revoked" | "unavailable";
  }>;
  reconcileInterruptedAdmission(
    owner: VerifiedCurrentOwnerEpoch,
    handle: ScopedHostHandle,
    input: {
      readonly workflowId: Id;
      readonly expectedRevision: Revision;
      readonly expectedWorkId: Ref;
    },
  ): Promise<ReconciliationResultV1>;
}
