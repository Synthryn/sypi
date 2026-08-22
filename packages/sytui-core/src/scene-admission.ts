import {
  canonicalizeContractValue,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  SYTUI_CORE_REVISION,
  validateContractValue,
  type ContractResult,
  type JsonObject,
  type JsonValue,
  type SceneSnapshot,
} from "@sytui/spec";

export interface SceneIdScopes {
  readonly surfaceIds: readonly string[];
  readonly nodeIds: readonly string[];
  readonly actionIds: readonly string[];
}

export interface NormalizedScene {
  readonly canonicalJson: string;
  readonly semanticHash: string;
  readonly value: JsonValue;
  readonly ids: SceneIdScopes;
}

/**
 * Project a schema-admitted JSON value back to the typed scene contract.
 * Admission owns the runtime proof; this guard keeps that proof at the type boundary.
 */
export function admittedSceneSnapshot(normalized: NormalizedScene): SceneSnapshot {
  if (!isAdmittedSceneValue(normalized.value)) {
    throw new Error("admitted scene lost its validated shape");
  }
  return normalized.value;
}

export function normalizeSceneCandidate(candidate: unknown): ContractResult<NormalizedScene> {
  const validated = validateContractValue("SceneSnapshot", candidate);
  if (!validated.ok) return validated;
  const canonical = canonicalizeContractValue("SceneSnapshot", validated.value);
  if (!canonical.ok) return canonical;
  const ids = collectSceneIdScopes(validated.value);
  if (!ids.ok) return ids;
  return contractSuccess(
    Object.freeze({
      canonicalJson: canonical.value.canonicalJson,
      semanticHash: canonical.value.sha256,
      value: validated.value,
      ids: ids.value,
    }),
  );
}

export function collectSceneIdScopes(value: JsonValue): ContractResult<SceneIdScopes> {
  const scene = asObject(value);
  const surfaces = asArray(scene?.surfaces);
  const nodes = asArray(scene?.nodes);
  if (scene === null || surfaces === null || nodes === null) {
    return invalidSceneShape("a validated SceneSnapshot object with surfaces and nodes");
  }

  const surfaceIds = collectIds(surfaces, "surface");
  if (!surfaceIds.ok) return surfaceIds;
  const nodeIds = collectIds(nodes, "node");
  if (!nodeIds.ok) return nodeIds;

  const actionIds: string[] = [];
  const actionSet: string[] = [];
  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const node = asObject(nodes[nodeIndex]);
    const bindings = asArray(node?.bindings);
    if (bindings === null) return invalidSceneShape(`node ${nodeIndex} bindings`);
    for (let bindingIndex = 0; bindingIndex < bindings.length; bindingIndex += 1) {
      const binding = asObject(bindings[bindingIndex]);
      const actionId = stringField(binding, "actionId");
      if (actionId === null) return invalidSceneShape(`node ${nodeIndex} action ${bindingIndex}`);
      if (actionSet.includes(actionId)) {
        return invalidSceneShape(`duplicate action ID ${actionId}`);
      }
      actionSet.push(actionId);
      actionIds.push(actionId);
    }
  }

  return contractSuccess(
    Object.freeze({
      surfaceIds: sortDecimalIds(surfaceIds.value),
      nodeIds: sortDecimalIds(nodeIds.value),
      actionIds: sortDecimalIds(actionIds),
    }),
  );
}

export function mergeSceneIdScopes(previous: SceneIdScopes, next: SceneIdScopes): SceneIdScopes {
  return Object.freeze({
    surfaceIds: mergeIds(previous.surfaceIds, next.surfaceIds),
    nodeIds: mergeIds(previous.nodeIds, next.nodeIds),
    actionIds: mergeIds(previous.actionIds, next.actionIds),
  });
}

export function findReusedSceneId(
  historical: SceneIdScopes,
  active: SceneIdScopes,
  candidate: SceneIdScopes,
): Readonly<{ readonly scope: keyof SceneIdScopes; readonly id: string }> | null {
  const scopes: readonly (keyof SceneIdScopes)[] = ["surfaceIds", "nodeIds", "actionIds"];
  for (const scope of scopes) {
    for (const id of candidate[scope]) {
      if (historical[scope].includes(id) && !active[scope].includes(id)) {
        return Object.freeze({ scope, id });
      }
    }
  }
  return null;
}

export function emptySceneIdScopes(): SceneIdScopes {
  return Object.freeze({ surfaceIds: [], nodeIds: [], actionIds: [] });
}

function collectIds(
  values: readonly JsonValue[],
  scope: string,
): ContractResult<readonly string[]> {
  const ids: string[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const id = stringField(asObject(values[index]), "id");
    if (id === null) return invalidSceneShape(`${scope} ${index} ID`);
    if (ids.includes(id)) return invalidSceneShape(`duplicate ${scope} ID ${id}`);
    ids.push(id);
  }
  return contractSuccess(Object.freeze(ids));
}

function mergeIds(previous: readonly string[], next: readonly string[]): readonly string[] {
  const merged = [...previous];
  for (const id of next) {
    if (!merged.includes(id)) merged.push(id);
  }
  return Object.freeze(sortDecimalIds(merged));
}

function sortDecimalIds(ids: readonly string[]): string[] {
  const sorted: string[] = [];
  for (const id of ids) {
    const value = BigInt(id);
    let insertion = sorted.length;
    for (let index = 0; index < sorted.length; index += 1) {
      const existing = sorted[index];
      if (existing !== undefined && value < BigInt(existing)) {
        insertion = index;
        break;
      }
    }
    sorted.splice(insertion, 0, id);
  }
  return sorted;
}

function invalidSceneShape(received: string): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_CROSS_REFERENCE_INVALID",
    class: "invalid-input",
    operation: "scene.admit",
    expected: ["unique scene ID scopes after closed-schema validation"],
    received: [received],
    remedy: "send one complete scene with unique surface, node, and action IDs",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return isJsonObject(value) ? value : null;
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

function isAdmittedSceneValue(value: JsonValue): value is JsonObject & SceneSnapshot {
  if (!isJsonObject(value)) return false;
  const spec = asObject(value.spec);
  return (
    spec?.contractId === "sytui.core" &&
    spec.revision === SYTUI_CORE_REVISION &&
    typeof value.sessionGeneration === "string" &&
    (value.baseRevision === null || typeof value.baseRevision === "string") &&
    typeof value.revision === "string" &&
    asArray(value.surfaces) !== null &&
    asArray(value.roots) !== null &&
    asArray(value.nodes) !== null
  );
}

function stringField(value: JsonObject | null, key: string): string | null {
  const field = value?.[key];
  return typeof field === "string" ? field : null;
}
