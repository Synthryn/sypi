import {
  renderScene as renderCoreScene,
  type SceneRenderResult,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  contractSuccess,
  type CellFrame,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";

import type { UIElement } from "./index.ts";
import { projectElement, type SceneProjectionOptions } from "./scene.ts";

export interface SceneRenderOptions extends SceneProjectionOptions {
  readonly unicodeProfile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly focusedNodeId?: bigint | null;
}

export interface RenderedElement {
  readonly scene: SceneSnapshot;
  readonly result: SceneRenderResult;
  readonly cellFrame: CellFrame;
}

/** Projects JSX and delegates layout, Unicode, interaction, and framing to core. */
export function renderElement(
  element: UIElement,
  options: SceneRenderOptions,
): ContractResult<RenderedElement> {
  const projected = projectElement(element, options);
  if (!projected.ok) return projected;
  const result = renderScene(projected.value, options);
  if (!result.ok) return result;
  return contractSuccess(
    Object.freeze({ scene: projected.value, result: result.value, cellFrame: result.value.frame }),
  );
}

/** Renders an already projected scene through the public core renderer. */
export function renderScene(
  scene: SceneSnapshot,
  options: Pick<
    SceneRenderOptions,
    "viewport" | "unicodeProfile" | "themeProfileHash" | "focusedNodeId"
  >,
): ContractResult<SceneRenderResult> {
  return renderCoreScene(scene, {
    viewport: options.viewport,
    profile: options.unicodeProfile,
    themeProfileHash: options.themeProfileHash,
    focusedNodeId: options.focusedNodeId ?? null,
  });
}
