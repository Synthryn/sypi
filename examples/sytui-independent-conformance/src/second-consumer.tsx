/** @jsxImportSource @sytui/jsx */

import type { AppSource, UIElement } from "sytui";
import { Button, createActionBinding, Stack, Text } from "@sytui/ui";

export interface CounterState {
  readonly count: number;
}

export interface CounterSource extends AppSource<CounterState> {
  increment(): void;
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
    dispose: () => undefined,
    increment: () => {
      state = Object.freeze({ count: state.count + 1 });
      for (const listener of listeners) listener();
    },
  };
}
