/** @jsxImportSource @sytui/jsx */

import { renderElement, type UIElement } from "@sytui/jsx";
import { Button, createActionBinding, Stack, Text } from "@sytui/ui";
import {
  createInputInteractionArtifactSnapshot,
  type TerminalAppRenderContext,
  type TerminalAppRenderOutput,
  type TerminalAppSource,
} from "@sytui/host-node";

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
      artifacts: createInputInteractionArtifactSnapshot(rendered.value.result),
    };
  };
}
