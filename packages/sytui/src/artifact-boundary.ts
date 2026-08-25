import type {
  SytuiAccessibilityNode,
  SytuiAccessibilitySnapshot,
  SytuiCommandDefinition,
  SytuiFocusScopeDefinition,
  SytuiHitRegion,
  SytuiInteractionRect,
  SytuiKeyStroke,
  SytuiSceneRenderCommandTarget,
} from "./public-types.ts";
import type { SytuiInteractionArtifacts } from "./facade-types.ts";

/**
 * Detach host-owned interaction data before exposing it through the facade.
 *
 * The renderer already publishes immutable records, but those records are
 * assembled by implementation packages. A structural copy keeps the public
 * graph independent of host-owned arrays and nested records.
 */
export function adaptInteractionArtifacts(
  value: SytuiInteractionArtifacts,
): SytuiInteractionArtifacts {
  return Object.freeze({
    accessibility: copyAccessibility(value.accessibility),
    bindings: Object.freeze(value.bindings.map(copyCommandDefinition)),
    ...(value.commandTargets === undefined
      ? {}
      : { commandTargets: Object.freeze(value.commandTargets.map(copyCommandTarget)) }),
    focusOrder: Object.freeze([...value.focusOrder]),
    focusScopes: Object.freeze(value.focusScopes.map(copyFocusScope)),
    hitRegions: Object.freeze(value.hitRegions.map(copyHitRegion)),
    parents: Object.freeze(value.parents.map((parent) => Object.freeze({ ...parent }))),
    sceneRevision: value.sceneRevision,
    sessionGeneration: value.sessionGeneration,
    targets: Object.freeze(value.targets.map((target) => Object.freeze({ ...target }))),
  });
}

function copyAccessibility(value: SytuiAccessibilitySnapshot): SytuiAccessibilitySnapshot {
  return Object.freeze({
    ...value,
    spec: Object.freeze({ ...value.spec }),
    nodes: Object.freeze(value.nodes.map(copyAccessibilityNode)),
    textualProjection: Object.freeze(
      value.textualProjection.map((projection) => Object.freeze({ ...projection })),
    ),
    liveUpdates: Object.freeze(value.liveUpdates.map((update) => Object.freeze({ ...update }))),
  });
}

function copyAccessibilityNode(value: SytuiAccessibilityNode): SytuiAccessibilityNode {
  return Object.freeze({
    ...value,
    state: Object.freeze({ ...value.state }),
    relationships: Object.freeze([...value.relationships]),
    actions: Object.freeze([...value.actions]),
    textRange: value.textRange === null ? null : Object.freeze({ ...value.textRange }),
    bounds: value.bounds === null ? null : Object.freeze({ ...value.bounds }),
  });
}

function copyCommandDefinition(value: SytuiCommandDefinition): SytuiCommandDefinition {
  return Object.freeze({
    ...value,
    ...(value.argumentSchema === undefined
      ? {}
      : {
          argumentSchema: Object.freeze({
            ...value.argumentSchema,
            fields: Object.freeze(
              value.argumentSchema.fields.map((field) =>
                Object.freeze({
                  ...field,
                  ...(field.enumValues === undefined
                    ? {}
                    : { enumValues: Object.freeze([...field.enumValues]) }),
                }),
              ),
            ),
          }),
        }),
    ...(value.keyboardRoutes === undefined
      ? {}
      : { keyboardRoutes: Object.freeze(value.keyboardRoutes.map(copyKeyboardRoute)) }),
    ...(value.pointerRoutes === undefined
      ? {}
      : {
          pointerRoutes: Object.freeze(
            value.pointerRoutes.map((route) => Object.freeze({ ...route })),
          ),
        }),
  });
}

function copyKeyboardRoute(value: NonNullable<SytuiCommandDefinition["keyboardRoutes"]>[number]) {
  return Object.freeze({
    ...value,
    ...(value.keys === undefined ? {} : { keys: Object.freeze(value.keys.map(copyKeyStroke)) }),
    ...(value.sequence === undefined
      ? {}
      : { sequence: Object.freeze(value.sequence.map(copyKeyStroke)) }),
  });
}

function copyKeyStroke(value: SytuiKeyStroke): SytuiKeyStroke {
  return Object.freeze({
    ...value,
    ...(value.modifiers === undefined ? {} : { modifiers: Object.freeze([...value.modifiers]) }),
  });
}

function copyCommandTarget(value: SytuiSceneRenderCommandTarget): SytuiSceneRenderCommandTarget {
  return Object.freeze({ ...value });
}

function copyFocusScope(value: SytuiFocusScopeDefinition): SytuiFocusScopeDefinition {
  return Object.freeze({
    ...value,
    nodeIds: Object.freeze([...value.nodeIds]),
    ...(value.directional === undefined
      ? {}
      : { directional: Object.freeze({ ...value.directional }) }),
  });
}

function copyHitRegion(value: SytuiHitRegion): SytuiHitRegion {
  return Object.freeze({
    ...value,
    rect: copyRect(value.rect),
    clipRect: copyNullableRect(value.clipRect),
    ownerSpan: copyNullableRect(value.ownerSpan),
    ...(value.scrollOffset === undefined
      ? {}
      : { scrollOffset: Object.freeze({ ...value.scrollOffset }) }),
  });
}

function copyRect(value: SytuiInteractionRect): SytuiInteractionRect {
  return Object.freeze({ ...value });
}

function copyNullableRect(
  value: SytuiInteractionRect | null | undefined,
): SytuiInteractionRect | null | undefined {
  return value === null || value === undefined ? value : copyRect(value);
}
