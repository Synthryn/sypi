/** @jsxImportSource @sytui/jsx */

import { renderElement, type UIElement } from "@sytui/jsx";
import { Button, createActionBinding, Stack, Text } from "@sytui/ui";
import type {
  InputInteractionArtifactSnapshot,
  TerminalAppRenderContext,
  TerminalAppRenderOutput,
  TerminalAppSource,
} from "@sytui/host-node";
import type { CommandDefinition, SceneRenderResult } from "@sytui/core";
import type { SceneSnapshot } from "@sytui/spec";

const VIEWPORT = Object.freeze({ columns: 24, rows: 8 });
const SESSION_GENERATION = 1n;

export interface CounterState {
  readonly count: number;
}

export interface CounterSource extends TerminalAppSource<CounterState, UIElement> {
  increment(): void;
}

export interface CounterRendererOptions {
  readonly columns?: number;
  readonly rows?: number;
}

/** A second-consumer component using only the public TSX and UI packages. */
export function CounterCard({ count }: CounterState): UIElement {
  return (
    <Stack
      id="counter-card"
      direction="column"
      style={{
        layout: {
          direction: "column",
          width: { kind: "fraction", weight: 1 },
          height: { kind: "fraction", weight: 1 },
          gap: 1,
          padding: 1,
        },
      }}
    >
      <Text text="second consumer" tone="accent" />
      <Text text={`count ${count}`} semantics={{ role: "status", value: String(count) }} />
      <Button
        id="increment"
        label="increment"
        commandId="counter.increment"
        bindings={[
          createActionBinding({
            commandId: "counter.increment",
            title: "increment counter",
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          }),
        ]}
      >
        <Text text="[ + ]" tone="success" />
      </Button>
    </Stack>
  );
}

export function createCounterSource(initialCount = 0): CounterSource {
  if (!Number.isSafeInteger(initialCount) || initialCount < 0) {
    throw new RangeError("counter initial count must be a non-negative safe integer");
  }
  let state: CounterState = Object.freeze({ count: initialCount });
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    render: (nextState) => <CounterCard count={nextState.count} />,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    increment: () => {
      state = Object.freeze({ count: state.count + 1 });
      for (const listener of listeners) listener();
    },
  };
}

/**
 * Adapt a projected TSX tree to the host's one-frame/one-artifact publication.
 * The helper intentionally has no terminal or SyPi dependencies.
 */
export function createCounterRenderer(
  options: CounterRendererOptions = {},
): (root: UIElement, context: TerminalAppRenderContext) => TerminalAppRenderOutput {
  const viewport = Object.freeze({
    columns: options.columns ?? VIEWPORT.columns,
    rows: options.rows ?? VIEWPORT.rows,
  });
  let revision = 0n;
  return (root, _context) => {
    revision += 1n;
    const rendered = renderElement(root, {
      baseRevision: null,
      revision,
      sessionGeneration: SESSION_GENERATION,
      viewport,
    });
    if (!rendered.ok) {
      throw new Error(`counter render failed: ${rendered.error.code}`);
    }
    return {
      frame: rendered.value.cellFrame,
      artifacts: interactionArtifacts(rendered.value.scene, rendered.value.result),
    };
  };
}

function interactionArtifacts(
  scene: SceneSnapshot,
  rendered: SceneRenderResult,
): InputInteractionArtifactSnapshot {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) parents.set(child, node.id);
  }
  const visibleRegions = rendered.hitRegions.filter(
    (region) => region.visible && region.rect.width > 0 && region.rect.height > 0,
  );
  const visibleIds = new Set(visibleRegions.map((region) => region.targetId.toString(10)));
  const focusableIds = new Set(rendered.focusOrder.map((nodeId) => nodeId.toString(10)));
  const bindings = scene.nodes.flatMap((node) =>
    node.bindings.map((binding) => commandDefinition(node.id, binding)),
  );
  return Object.freeze({
    accessibility: rendered.accessibility,
    bindings: Object.freeze(bindings),
    focusOrder: Object.freeze([...rendered.focusOrder]),
    focusScopes: Object.freeze([...rendered.focusScopes]),
    hitRegions: Object.freeze([...rendered.hitRegions]),
    parents: Object.freeze(
      scene.nodes.map((node) =>
        Object.freeze({
          childId: BigInt(node.id),
          parentId: parents.has(node.id) ? BigInt(parents.get(node.id) as string) : null,
        }),
      ),
    ),
    sceneRevision: scene.revision,
    sessionGeneration: scene.sessionGeneration,
    targets: Object.freeze(
      scene.nodes.map((node) => {
        const region = visibleRegions.find((candidate) => candidate.targetId === BigInt(node.id));
        return Object.freeze({
          nodeId: BigInt(node.id),
          parentId: parents.has(node.id) ? BigInt(parents.get(node.id) as string) : null,
          layer: region?.layer ?? "content",
          visible: visibleIds.has(node.id),
          pointerEvents: region?.pointerEvents ?? node.style.interaction.pointerEvents,
          focusable: focusableIds.has(node.id),
          disabled: node.style.interaction.disabled,
        });
      }),
    ),
  });
}

function commandDefinition(
  nodeId: string,
  binding: SceneSnapshot["nodes"][number]["bindings"][number],
): CommandDefinition {
  return Object.freeze({
    id: binding.commandId,
    actionId: BigInt(binding.actionId),
    title: binding.title,
    source: "focused-component",
    targetId: BigInt(nodeId),
    disabled: binding.disabled,
    keyboardRoutes: binding.keyboardRoutes.map((route) => ({
      keys: route.keys.map((key) => ({ key })),
    })),
    pointerRoutes: binding.pointerRoutes.map((route) => ({
      gesture: route.gesture,
      button: route.button,
    })),
  });
}
