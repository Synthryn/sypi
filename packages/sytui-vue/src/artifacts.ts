import { renderScene, type StyleTheme } from "@sytui/core";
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
}

export interface ArtifactOptions {
  readonly focusedNodeId: bigint | null;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  /** Optional theme forwarded to the canonical core renderer. */
  readonly theme?: StyleTheme;
}

/** Derive adapter artifacts through the canonical core render pipeline. */
export function deriveSceneArtifacts(
  scene: SceneSnapshot,
  options: ArtifactOptions,
): ContractResult<SceneArtifacts> {
  const rendered = renderScene(scene, {
    focusedNodeId: options.focusedNodeId,
    viewport: options.viewport,
    ...(options.theme === undefined ? {} : { theme: options.theme }),
  });
  if (!rendered.ok) return rendered;
  return contractSuccess(
    Object.freeze({
      accessibility: rendered.value.accessibility,
      cellFrame: rendered.value.frame,
    }),
  );
}
