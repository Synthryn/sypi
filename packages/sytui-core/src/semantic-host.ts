import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractError,
  type ContractResult,
  type JsonObject,
  type JsonValue,
} from "@sytui/spec";

import {
  emptySceneIdScopes,
  findReusedSceneId,
  mergeSceneIdScopes,
  normalizeSceneCandidate,
  type SceneIdScopes,
} from "./scene-admission.ts";

export interface CommittedScene {
  readonly canonicalJson: string;
  readonly ids: SceneIdScopes;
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
  #historicalIds: SceneIdScopes;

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
    this.#historicalIds = emptySceneIdScopes();
  }

  get state(): SemanticHostState {
    return this.#state;
  }

  replaceScene(candidate: unknown): ContractResult<CommittedScene> {
    const normalized = normalizeSceneCandidate(candidate);
    if (!normalized.ok) return failure(normalized.error);

    const scene = asObject(normalized.value.value);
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

    const activeIds = this.#state.committed?.ids ?? emptySceneIdScopes();
    const reused = findReusedSceneId(this.#historicalIds, activeIds, normalized.value.ids);
    if (reused !== null) {
      return admissionFailure(
        "SYTUI_CROSS_REFERENCE_INVALID",
        "invalid-input",
        [`an unused ${reused.scope} ID in session generation ${this.#state.sessionGeneration}`],
        [`reused ${reused.scope} ID ${reused.id}`],
        "allocate a new ID for removed scene content and retry the replacement",
      );
    }

    const nextEpoch = this.#state.invalidationEpoch + 1n;
    const committed = Object.freeze({
      canonicalJson: normalized.value.canonicalJson,
      ids: normalized.value.ids,
      invalidationEpoch: nextEpoch,
      revision: candidateRevision,
      semanticHash: normalized.value.semanticHash,
      sessionGeneration: candidateGeneration,
      value: normalized.value.value,
    });
    this.#historicalIds = mergeSceneIdScopes(this.#historicalIds, normalized.value.ids);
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
    | "SYTUI_CROSS_REFERENCE_INVALID"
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
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}
