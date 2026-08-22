import {
  canonicalizeContractValue,
  contractSuccess,
  validateContractValue,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";
import type { NormalizedScene, SceneIdScopes } from "@sytui/core";
import { projectElement, type SceneProjectionOptions } from "@sytui/jsx";

/** Use the framework-neutral JSX projector; Solid only owns host reconciliation. */
export { projectElement };
export type { SceneProjectionOptions };

/** Normalize a projected scene for the adapter transaction without re-projecting it. */
export function normalizeProjectedScene(scene: SceneSnapshot): ContractResult<NormalizedScene> {
  const validated = validateContractValue("SceneSnapshot", scene);
  if (!validated.ok) return validated;
  const canonical = canonicalizeContractValue("SceneSnapshot", validated.value);
  if (!canonical.ok) return canonical;
  const ids: SceneIdScopes = Object.freeze({
    surfaceIds: Object.freeze(scene.surfaces.map((surface) => surface.id)),
    nodeIds: Object.freeze(scene.nodes.map((node) => node.id)),
    actionIds: Object.freeze(
      scene.nodes.flatMap((node) => node.bindings.map((binding) => binding.actionId)),
    ),
  });
  return contractSuccess(
    Object.freeze({
      canonicalJson: canonical.value.canonicalJson,
      semanticHash: canonical.value.sha256,
      value: validated.value,
      ids,
    }),
  );
}
