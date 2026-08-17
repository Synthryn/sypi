import {
  canonicalizeContractValue,
  contractErrorContext,
  contractFailure,
  validateContractValue,
  type ContractError,
  type ContractResult,
  type JsonObject,
  type JsonValue,
} from "@sytui/spec";

export interface CommittedScene {
  readonly canonicalJson: string;
  readonly invalidationEpoch: bigint;
  readonly revision: bigint;
  readonly semanticHash: string;
  readonly sessionGeneration: bigint;
  readonly value: JsonValue;
}

export interface SemanticHostState {
  readonly committed: CommittedScene | null;
  readonly committedRevision: bigint | null;
  readonly invalidationEpoch: bigint;
  readonly sessionGeneration: bigint;
}

export class SemanticHost {
  #state: SemanticHostState;

  constructor(sessionGeneration: bigint) {
    if (sessionGeneration < 0n) {
      throw new RangeError("session generation must be non-negative");
    }
    this.#state = freezeState({
      committed: null,
      committedRevision: null,
      invalidationEpoch: 0n,
      sessionGeneration,
    });
  }

  get state(): SemanticHostState {
    return this.#state;
  }

  replaceScene(candidate: unknown): ContractResult<CommittedScene> {
    const normalized = validateContractValue("SceneSnapshot", candidate);
    if (!normalized.ok) return failure(normalized.error);
    const canonical = canonicalizeContractValue("SceneSnapshot", normalized.value);
    if (!canonical.ok) return failure(canonical.error);

    const scene = asObject(normalized.value);
    if (scene === null) {
      return admissionFailure(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        "invalid-input",
        ["a validated scene snapshot"],
        ["non-object"],
        "send one complete closed scene snapshot",
      );
    }

    const candidateGeneration = readUint64(scene, "sessionGeneration");
    if (candidateGeneration !== this.#state.sessionGeneration) {
      return admissionFailure(
        "SYTUI_STALE_GENERATION",
        "stale-generation",
        [`session generation ${this.#state.sessionGeneration.toString()}`],
        [`session generation ${candidateGeneration.toString()}`],
        "refresh the current session generation and resend the complete scene",
      );
    }

    const candidateBaseRevision = readNullableUint64(scene, "baseRevision");
    if (candidateBaseRevision !== this.#state.committedRevision) {
      return admissionFailure(
        "SYTUI_BASE_REVISION_MISMATCH",
        "stale-generation",
        [formatRevision(this.#state.committedRevision)],
        [formatRevision(candidateBaseRevision)],
        "refresh the committed scene and resend a complete replacement",
      );
    }

    const candidateRevision = readUint64(scene, "revision");
    if (
      candidateRevision === 0n ||
      (this.#state.committedRevision !== null && candidateRevision <= this.#state.committedRevision)
    ) {
      return admissionFailure(
        "SYTUI_BASE_REVISION_MISMATCH",
        "stale-generation",
        [formatNextRevision(this.#state.committedRevision)],
        [`revision ${candidateRevision.toString()}`],
        "use a strictly newer revision based on the current committed scene",
      );
    }

    const nextEpoch = this.#state.invalidationEpoch + 1n;
    const committed = Object.freeze({
      canonicalJson: canonical.value.canonicalJson,
      invalidationEpoch: nextEpoch,
      revision: candidateRevision,
      semanticHash: canonical.value.sha256,
      sessionGeneration: candidateGeneration,
      value: normalized.value,
    });
    this.#state = freezeState({
      committed,
      committedRevision: candidateRevision,
      invalidationEpoch: nextEpoch,
      sessionGeneration: this.#state.sessionGeneration,
    });
    return Object.freeze({ ok: true, value: committed });
  }
}

export function createSemanticHost(sessionGeneration: bigint): SemanticHost {
  return new SemanticHost(sessionGeneration);
}

function asObject(value: JsonValue): JsonObject | null {
  return isJsonObject(value) ? value : null;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUint64(value: JsonObject, key: string): bigint {
  const field = value[key];
  if (typeof field !== "string") throw new Error(`validated scene field ${key} is not a string`);
  return BigInt(field);
}

function readNullableUint64(value: JsonObject, key: string): bigint | null {
  const field = value[key];
  return field === null ? null : readUint64(value, key);
}

function formatRevision(revision: bigint | null): string {
  return revision === null ? "base revision null" : `base revision ${revision.toString()}`;
}

function formatNextRevision(revision: bigint | null): string {
  return revision === null
    ? "revision greater than zero"
    : `revision greater than ${revision.toString()}`;
}

function freezeState(state: SemanticHostState): SemanticHostState {
  return Object.freeze(state);
}

function failure(error: ContractError): ContractResult<never> {
  return Object.freeze({ ok: false, error });
}

function admissionFailure(
  code:
    | "SYTUI_BASE_REVISION_MISMATCH"
    | "SYTUI_SCHEMA_VALIDATION_FAILED"
    | "SYTUI_STALE_GENERATION",
  errorClass: "invalid-input" | "stale-generation",
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): ContractResult<never> {
  return contractFailure({
    code,
    class: errorClass,
    operation: "scene.admit",
    expected,
    received,
    remedy,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: "0.2",
    }),
  });
}
