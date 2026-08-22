import {
  renderScene,
  type InputCursorSelection,
  type SceneRenderInteraction,
  type StyleEnvironment,
  type StyleTheme,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  contractSuccess,
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";

export interface SceneArtifacts {
  readonly accessibility: AccessibilitySnapshot;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
}

export interface ArtifactOptions {
  readonly focusedNodeId: bigint | null;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly inputSelection?: InputCursorSelection | null;
  readonly styleEnvironment?: StyleEnvironment;
  readonly themeProfileHash?: string;
  /** Optional theme forwarded to the canonical core renderer. */
  readonly theme?: StyleTheme;
  readonly unicodeProfile?: UnicodeProfileId;
}

/** Derive adapter artifacts through the canonical core render pipeline. */
export function deriveSceneArtifacts(
  scene: SceneSnapshot,
  options: ArtifactOptions,
): ContractResult<SceneArtifacts> {
  const rendered = renderScene(scene, {
    focusedNodeId: options.focusedNodeId,
    viewport: options.viewport,
    inputSelection: options.inputSelection,
    styleEnvironment: options.styleEnvironment,
    themeProfileHash: options.themeProfileHash,
    profile: options.unicodeProfile,
    ...(options.theme === undefined ? {} : { theme: options.theme }),
  });
  if (!rendered.ok) return rendered;
  return contractSuccess(
    Object.freeze({
      accessibility: rendered.value.accessibility,
      cellFrame: rendered.value.frame,
      interaction: interactionFrom(rendered.value),
    }),
  );
}

function interactionFrom(result: SceneRenderInteraction): SceneRenderInteraction {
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
