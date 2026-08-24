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

type SceneIdAdmissionOperation = "membership-check" | "sort-comparison";

interface SceneIdAdmissionProbe {
  readonly onOperation?: (operation: SceneIdAdmissionOperation) => void;
}

interface CollectedIds {
  readonly ids: readonly string[];
  readonly set: ReadonlySet<string>;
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

export function normalizeSceneCandidate(
  candidate: unknown,
  probe?: SceneIdAdmissionProbe,
): ContractResult<NormalizedScene> {
  const validated = validateContractValue("SceneSnapshot", candidate);
  if (!validated.ok) return validated;
  const canonical = canonicalizeContractValue("SceneSnapshot", validated.value);
  if (!canonical.ok) return canonical;
  const ids = collectSceneIdScopes(validated.value, probe);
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

export function collectSceneIdScopes(
  value: JsonValue,
  probe?: SceneIdAdmissionProbe,
): ContractResult<SceneIdScopes> {
  const scene = asObject(value);
  const surfaces = asArray(scene?.surfaces);
  const nodes = asArray(scene?.nodes);
  if (scene === null || surfaces === null || nodes === null) {
    return invalidSceneShape("a validated SceneSnapshot object with surfaces and nodes");
  }

  const surfaceIds = collectIds(surfaces, "surface", probe);
  if (!surfaceIds.ok) return surfaceIds;
  const nodeIds = collectIds(nodes, "node", probe);
  if (!nodeIds.ok) return nodeIds;

  const actionIds: string[] = [];
  const actionSet = new Set<string>();
  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const node = asObject(nodes[nodeIndex]);
    const bindings = asArray(node?.bindings);
    if (bindings === null) return invalidSceneShape(`node ${nodeIndex} bindings`);
    for (let bindingIndex = 0; bindingIndex < bindings.length; bindingIndex += 1) {
      const binding = asObject(bindings[bindingIndex]);
      const actionId = stringField(binding, "actionId");
      if (actionId === null) return invalidSceneShape(`node ${nodeIndex} action ${bindingIndex}`);
      recordOperation(probe, "membership-check");
      if (actionSet.has(actionId)) {
        return invalidSceneShape(`duplicate action ID ${actionId}`);
      }
      actionSet.add(actionId);
      actionIds.push(actionId);
    }
  }

  return contractSuccess(
    Object.freeze({
      surfaceIds: sortDecimalIds(surfaceIds.value.ids, probe),
      nodeIds: sortDecimalIds(nodeIds.value.ids, probe),
      actionIds: sortDecimalIds(actionIds, probe),
    }),
  );
}

export function mergeSceneIdScopes(
  previous: SceneIdScopes,
  next: SceneIdScopes,
  probe?: SceneIdAdmissionProbe,
): SceneIdScopes {
  return Object.freeze({
    surfaceIds: mergeIds(previous.surfaceIds, next.surfaceIds, probe),
    nodeIds: mergeIds(previous.nodeIds, next.nodeIds, probe),
    actionIds: mergeIds(previous.actionIds, next.actionIds, probe),
  });
}

export function findReusedSceneId(
  historical: SceneIdScopes,
  active: SceneIdScopes,
  candidate: SceneIdScopes,
  probe?: SceneIdAdmissionProbe,
): Readonly<{ readonly scope: keyof SceneIdScopes; readonly id: string }> | null {
  const scopes: readonly (keyof SceneIdScopes)[] = ["surfaceIds", "nodeIds", "actionIds"];
  for (const scope of scopes) {
    const historicalIds = new Set<string>(historical[scope]);
    const activeIds = new Set<string>(active[scope]);
    for (const id of candidate[scope]) {
      recordOperation(probe, "membership-check");
      if (historicalIds.has(id)) {
        recordOperation(probe, "membership-check");
        if (activeIds.has(id)) continue;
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
  probe?: SceneIdAdmissionProbe,
): ContractResult<CollectedIds> {
  const ids: string[] = [];
  const idSet = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const id = stringField(asObject(values[index]), "id");
    if (id === null) return invalidSceneShape(`${scope} ${index} ID`);
    recordOperation(probe, "membership-check");
    if (idSet.has(id)) return invalidSceneShape(`duplicate ${scope} ID ${id}`);
    idSet.add(id);
    ids.push(id);
  }
  return contractSuccess(
    Object.freeze({
      ids: Object.freeze(ids),
      set: idSet,
    }),
  );
}

function mergeIds(
  previous: readonly string[],
  next: readonly string[],
  probe?: SceneIdAdmissionProbe,
): readonly string[] {
  const merged = [...previous];
  const mergedSet = new Set<string>(previous);
  for (const id of next) {
    recordOperation(probe, "membership-check");
    if (!mergedSet.has(id)) {
      mergedSet.add(id);
      merged.push(id);
    }
  }
  return Object.freeze(sortDecimalIds(merged, probe));
}

function sortDecimalIds(ids: readonly string[], probe?: SceneIdAdmissionProbe): string[] {
  const sorted = [...ids];
  sorted.sort((left, right) => {
    recordOperation(probe, "sort-comparison");
    const leftValue = BigInt(left);
    const rightValue = BigInt(right);
    if (leftValue < rightValue) return -1;
    if (leftValue > rightValue) return 1;
    return 0;
  });
  return sorted;
}

function recordOperation(
  probe: SceneIdAdmissionProbe | undefined,
  operation: SceneIdAdmissionOperation,
): void {
  probe?.onOperation?.(operation);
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
