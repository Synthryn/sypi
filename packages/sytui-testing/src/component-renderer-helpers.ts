import type { SceneRenderResult } from "@sytui/core";
import {
  EVENTS_REVISION,
  type CellFrame,
  type SemanticEvent,
  type SemanticNodeProjection,
  type SemanticSnapshot,
  type SceneSnapshot,
} from "@sytui/spec";
import type { AppSource, UIElement } from "@sytui/jsx";

import type { ComponentTestInput, ComponentTestOutput } from "./component-renderer-types.ts";

export function outputFor(
  rendered: Readonly<{
    readonly scene: SceneSnapshot;
    readonly result: SceneRenderResult;
    readonly cellFrame: CellFrame;
    readonly interaction: ComponentTestOutput["interaction"];
  }>,
  trace: readonly SemanticEvent[],
  focusedNodeId: bigint | null,
): ComponentTestOutput {
  const semantic = semanticFor(rendered.scene, trace, focusedNodeId);
  return Object.freeze({
    accessibility: rendered.result.accessibility,
    cellFrame: rendered.cellFrame,
    frame: rendered.cellFrame,
    interaction: rendered.interaction,
    rendered: rendered.result,
    scene: rendered.scene,
    semantic,
    semanticSnapshot: semantic,
  });
}

export function semanticFor(
  scene: SceneSnapshot,
  trace: readonly SemanticEvent[],
  focusedNodeId: bigint | null,
): SemanticSnapshot {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) for (const child of node.children) parents.set(child, node.id);
  const nodes: SemanticNodeProjection[] = [];
  for (const node of scene.nodes) {
    if (node.semantics === null) continue;
    nodes.push(
      Object.freeze({
        actionIds: Object.freeze(node.bindings.map((binding) => binding.actionId)),
        id: node.id,
        parentId: semanticParent(node.id, parents, scene),
        semantics: node.semantics,
      }),
    );
  }
  return Object.freeze({
    focusedNodeId: focusedNodeId === null ? null : focusedNodeId.toString(10),
    nodes: Object.freeze(nodes),
    revision: scene.revision,
    selectedNodeIds: Object.freeze([]),
    sessionGeneration: scene.sessionGeneration,
    spec: Object.freeze({ contractId: "events" as const, revision: EVENTS_REVISION }),
    trace: Object.freeze([...trace]),
  });
}

function semanticParent(
  nodeId: string,
  parents: ReadonlyMap<string, string>,
  scene: SceneSnapshot,
): string | null {
  const semanticIds = new Set<string>(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => node.id),
  );
  let parent = parents.get(nodeId);
  while (parent !== undefined) {
    if (semanticIds.has(parent)) return parent;
    parent = parents.get(parent);
  }
  return null;
}

export function elementFromInput<State>(
  input: ComponentTestInput<State>,
  props: Readonly<Record<string, unknown>> | undefined,
): UIElement {
  if (typeof input === "function") return input(props ?? {});
  if (isAppSource(input)) throw new Error("a component root or AppSource is required");
  return input;
}

export function isAppSource<State>(input: ComponentTestInput<State>): input is AppSource<State> {
  return typeof input === "object" && input !== null && "getSnapshot" in input && "render" in input;
}
