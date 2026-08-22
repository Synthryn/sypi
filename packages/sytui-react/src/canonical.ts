import { renderElement, type UIElement } from "@sytui/jsx";
import {
  contractSuccess,
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";
import type { SceneRenderInteraction } from "@sytui/core";
import type { ReactProjectionContext } from "./index.ts";

export interface ReactCanonicalProjection {
  readonly scene: SceneSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
}

export function canonicalProjector(
  element: UIElement,
  context: ReactProjectionContext,
): ContractResult<ReactCanonicalProjection> {
  const rendered = renderElement(element, {
    sessionGeneration: context.sessionGeneration,
    revision: context.revision,
    baseRevision: context.baseRevision,
    viewport: context.viewport,
    focusedNodeId: context.focusedNodeId,
    inputSelection: context.inputSelection,
    styleEnvironment: context.styleEnvironment,
    theme: context.theme,
    themeProfileHash: context.themeProfileHash,
    unicodeProfile: context.unicodeProfile,
  });
  if (!rendered.ok) return rendered;
  return contractSuccess(
    Object.freeze({
      accessibility: rendered.value.result.accessibility,
      cellFrame: rendered.value.cellFrame,
      interaction: rendered.value.interaction,
      scene: rendered.value.scene,
    }),
  );
}

export function projectionArtifacts(projected: unknown): {
  readonly scene?: SceneSnapshot;
  readonly accessibility?: AccessibilitySnapshot;
  readonly cellFrame?: CellFrame;
  readonly interaction?: SceneRenderInteraction;
} {
  if (!isRecord(projected)) return {};
  const scene = isSceneSnapshot(projected.scene) ? projected.scene : undefined;
  const accessibility = isAccessibilitySnapshot(projected.accessibility)
    ? projected.accessibility
    : undefined;
  const cellFrame = isCellFrame(projected.cellFrame) ? projected.cellFrame : undefined;
  const interaction = isSceneRenderInteraction(projected.interaction)
    ? projected.interaction
    : undefined;
  return { scene, accessibility, cellFrame, interaction };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSceneSnapshot(value: unknown): value is SceneSnapshot {
  return isRecord(value) && isRecord(value.spec) && Array.isArray(value.nodes);
}

function isAccessibilitySnapshot(value: unknown): value is AccessibilitySnapshot {
  return (
    isRecord(value) &&
    isRecord(value.spec) &&
    value.spec.contractId === "accessibility" &&
    typeof value.sessionGeneration === "string" &&
    typeof value.revision === "string" &&
    (value.focusedNodeId === null || typeof value.focusedNodeId === "string") &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.textualProjection) &&
    Array.isArray(value.liveUpdates) &&
    typeof value.fullResync === "boolean"
  );
}

function isCellFrame(value: unknown): value is CellFrame {
  return (
    isRecord(value) &&
    isRecord(value.spec) &&
    value.spec.contractId === "CellFrame" &&
    typeof value.frameId === "string" &&
    typeof value.sceneRevision === "string" &&
    typeof value.columns === "number" &&
    typeof value.rows === "number" &&
    typeof value.unicodeProfileHash === "string" &&
    typeof value.themeProfileHash === "string" &&
    Array.isArray(value.styles) &&
    Array.isArray(value.links) &&
    Array.isArray(value.spans) &&
    Array.isArray(value.cells) &&
    typeof value.frameHash === "string"
  );
}

function isSceneRenderInteraction(value: unknown): value is SceneRenderInteraction {
  return (
    isRecord(value) &&
    Array.isArray(value.bindings) &&
    Array.isArray(value.commandTargets) &&
    Array.isArray(value.focusOrder) &&
    Array.isArray(value.focusScopes) &&
    Array.isArray(value.hitRegions) &&
    Array.isArray(value.parents) &&
    Array.isArray(value.targets)
  );
}
