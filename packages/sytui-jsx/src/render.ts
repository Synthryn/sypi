import {
  renderScene as renderCoreScene,
  type InputCursorSelection,
  type SceneRenderInteraction,
  type SceneRenderResult,
  type StyleEnvironment,
  type StyleTheme,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  contractSuccess,
  type CellFrame,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";

import type { UIElement } from "./index.ts";
import { projectElementWithMetadata, type SceneProjectionOptions } from "./scene.ts";

export interface SceneRenderOptions extends SceneProjectionOptions {
  readonly unicodeProfile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  /** Theme registry used to resolve semantic glyph roles and style tokens. */
  readonly theme?: StyleTheme;
  readonly focusedNodeId?: bigint | null;
  /** Logical caret/selection offsets; the frame renders the active endpoint as a caret. */
  readonly inputSelection?: InputCursorSelection | null;
  readonly styleEnvironment?: StyleEnvironment;
}

export interface RenderedElement {
  readonly scene: SceneSnapshot;
  readonly result: SceneRenderResult;
  readonly cellFrame: CellFrame;
  /**
   * The complete interaction projection produced with the frame.  Keeping
   * this beside the frame makes the canonical topology available to hosts and
   * adapters without asking each consumer to rebuild focus or hit metadata.
   */
  readonly interaction: SceneRenderInteraction;
}

/** Projects JSX and delegates layout, Unicode, interaction, and framing to core. */
export function renderElement(
  element: UIElement,
  options: SceneRenderOptions,
): ContractResult<RenderedElement> {
  const projected = projectElementWithMetadata(element, options);
  if (!projected.ok) return projected;
  const inputSelection =
    options.inputSelection === undefined
      ? projected.value.inputSelections.get(String(options.focusedNodeId ?? ""))
      : options.inputSelection;
  const result = renderScene(projected.value.scene, { ...options, inputSelection });
  if (!result.ok) return result;
  return contractSuccess(
    Object.freeze({
      cellFrame: result.value.frame,
      interaction: interactionProjection(result.value),
      result: result.value,
      scene: projected.value.scene,
    }),
  );
}

/** Renders an already projected scene through the public core renderer. */
export function renderScene(
  scene: SceneSnapshot,
  options: Pick<
    SceneRenderOptions,
    | "viewport"
    | "unicodeProfile"
    | "themeProfileHash"
    | "focusedNodeId"
    | "inputSelection"
    | "styleEnvironment"
    | "theme"
  >,
): ContractResult<SceneRenderResult> {
  const coreOptions = {
    viewport: options.viewport,
    profile: options.unicodeProfile,
    themeProfileHash: options.themeProfileHash,
    focusedNodeId: options.focusedNodeId ?? null,
    inputSelection: options.inputSelection,
    styleEnvironment: options.styleEnvironment,
    ...(options.theme === undefined ? {} : { theme: options.theme }),
  };
  return renderCoreScene(scene, coreOptions);
}

function interactionProjection(result: SceneRenderResult): SceneRenderInteraction {
  return Object.freeze({
    bindings: result.bindings,
    commandTargets: result.commandTargets,
    focusOrder: result.focusOrder,
    focusScopes: result.focusScopes,
    hitRegions: result.hitRegions,
    parents: result.parents,
    targets: result.targets,
  });
}
