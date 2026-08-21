import {
  asArray,
  asObject,
  booleanValue,
  optional,
  required,
  stringValue,
  type JsonObject,
  type JsonValue,
} from "./json.js";
import { IDENTIFIER, asEnvelope, decimalId, errorMessage, uniqueIds } from "./solver-utils.js";
import type { VectorResult } from "./solver-types.js";

export function solveSemanticCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "semantic fixture", "semantic-snapshots");
  return asArray(required(root, "cases", "semantic fixture"), "semantic cases").map(
    (entry, index) => {
      const vector = asObject(entry, `semantic case ${index}`);
      const id = stringValue(
        required(vector, "id", `semantic case ${index}`),
        `semantic case ${index} id`,
      );
      try {
        const snapshot = asObject(
          required(vector, "snapshot", `semantic case ${id}`),
          `semantic snapshot ${id}`,
        );
        const currentGenerationValue = optional(vector, "currentGeneration");
        const currentGeneration =
          currentGenerationValue === undefined
            ? undefined
            : decimalId(currentGenerationValue, `semantic current generation ${id}`);
        const output = solveSemanticSnapshot(snapshot, currentGeneration);
        const expected = asObject(
          required(vector, "expected", `semantic case ${id}`),
          `semantic expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `semantic expected ${id}`),
          "expected status",
        );
        const expectedReason = optional(expected, "reason");
        const expectedReasonText =
          expectedReason === undefined || expectedReason === null
            ? null
            : stringValue(expectedReason, `semantic expected ${id} reason`);
        const status: VectorResult["status"] =
          output.status === expectedStatus && output.reason === expectedReasonText
            ? "agreed"
            : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : "expected semantic outcome differs",
          output,
        };
      } catch (cause: unknown) {
        const expected = optional(vector, "expected");
        const expectedObject =
          expected === undefined ? null : asObject(expected, `semantic expected ${id}`);
        const expectedStatus =
          expectedObject === null
            ? "refused"
            : stringValue(
                required(expectedObject, "status", `semantic expected ${id}`),
                "expected status",
              );
        const expectedReason = expectedObject === null ? null : optional(expectedObject, "reason");
        const expectedReasonText =
          expectedReason === undefined || expectedReason === null
            ? null
            : stringValue(expectedReason, `semantic expected ${id} reason`);
        const reason = errorMessage(cause);
        const status: VectorResult["status"] =
          expectedStatus === "refused" &&
          expectedReasonText !== null &&
          reason.startsWith(expectedReasonText)
            ? "agreed"
            : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : reason,
          output: { status: "refused", reason },
        };
      }
    },
  );
}

interface SemanticOutput extends JsonObject {
  readonly status: "accepted" | "refused";
  readonly reason: string | null;
  readonly revision: string | null;
  readonly nodeCount: number;
  readonly surfaceCount: number;
  readonly actionCount: number;
}

function solveSemanticSnapshot(snapshot: JsonObject, currentGeneration?: string): SemanticOutput {
  const spec = asObject(required(snapshot, "spec", "scene snapshot"), "scene spec");
  if (stringValue(required(spec, "contractId", "scene spec"), "scene contract") !== "sytui.core") {
    throw new Error("SYTUI_CONTRACT_ID_UNSUPPORTED");
  }
  const revision = stringValue(required(spec, "revision", "scene spec"), "scene revision");
  if (revision !== "0.2") throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  const sessionGeneration = decimalId(
    required(snapshot, "sessionGeneration", "scene snapshot"),
    "session generation",
  );
  if (currentGeneration !== undefined && sessionGeneration !== currentGeneration) {
    throw new Error("SYTUI_STALE_GENERATION");
  }
  const baseRevisionValue = required(snapshot, "baseRevision", "scene snapshot");
  const baseRevision =
    baseRevisionValue === null ? null : decimalId(baseRevisionValue, "base revision");
  const sceneRevision = decimalId(
    required(snapshot, "revision", "scene snapshot"),
    "scene revision",
  );
  if (baseRevision !== null && BigInt(baseRevision) >= BigInt(sceneRevision)) {
    throw new Error("SYTUI_STALE_REVISION");
  }

  const surfaces = asArray(required(snapshot, "surfaces", "scene snapshot"), "scene surfaces");
  const roots = asArray(required(snapshot, "roots", "scene snapshot"), "scene roots");
  const nodes = asArray(required(snapshot, "nodes", "scene snapshot"), "scene nodes");
  if (surfaces.length === 0 || roots.length === 0 || nodes.length === 0) {
    throw new Error("SYTUI_EMPTY_SCENE");
  }
  const surfaceIds = uniqueIds(surfaces, "scene surface");
  const nodeIds = uniqueIds(nodes, "scene node");
  const rootPairs = roots.map((entry, index) => {
    const root = asObject(entry, `scene root ${index}`);
    const surfaceId = decimalId(required(root, "surfaceId", `scene root ${index}`), "root surface");
    const nodeId = decimalId(required(root, "nodeId", `scene root ${index}`), "root node");
    if (!surfaceIds.has(surfaceId)) throw new Error("SYTUI_ROOT_SURFACE_MISSING");
    if (!nodeIds.has(nodeId)) throw new Error("SYTUI_ROOT_NODE_MISSING");
    return `${surfaceId}:${nodeId}`;
  });
  if (new Set(rootPairs).size !== rootPairs.length) throw new Error("SYTUI_DUPLICATE_ROOT");

  let actionCount = 0;
  for (const [index, entry] of nodes.entries()) {
    const node = asObject(entry, `scene node ${index}`);
    const children = asArray(
      required(node, "children", `scene node ${index}`),
      `scene node ${index} children`,
    );
    for (const [childIndex, child] of children.entries()) {
      const childId = decimalId(child, `scene node ${index} child ${childIndex}`);
      if (!nodeIds.has(childId)) throw new Error("SYTUI_CHILD_NODE_MISSING");
    }
    const semantics = required(node, "semantics", `scene node ${index}`);
    if (semantics !== null) {
      const semantic = asObject(semantics, `scene node ${index} semantics`);
      const state = asObject(required(semantic, "state", "semantic state"), "semantic state");
      booleanValue(required(state, "disabled", "semantic state"), "semantic disabled");
    }
    const bindings = asArray(
      required(node, "bindings", `scene node ${index}`),
      `scene node ${index} bindings`,
    );
    actionCount += bindings.length;
    for (const [bindingIndex, bindingEntry] of bindings.entries()) {
      const binding = asObject(bindingEntry, `binding ${index}/${bindingIndex}`);
      const commandId = stringValue(required(binding, "commandId", "action binding"), "command ID");
      if (!IDENTIFIER.test(commandId)) throw new Error("SYTUI_ACTION_IDENTIFIER_INVALID");
      const keyboard = asArray(
        required(binding, "keyboardRoutes", "action binding"),
        "keyboard routes",
      );
      const pointer = asArray(
        required(binding, "pointerRoutes", "action binding"),
        "pointer routes",
      );
      if (keyboard.length === 0 || pointer.length === 0)
        throw new Error("SYTUI_INPUT_ROUTE_MISSING");
    }
  }
  return {
    status: "accepted",
    reason: null,
    revision: sceneRevision,
    nodeCount: nodes.length,
    surfaceCount: surfaces.length,
    actionCount,
  };
}
