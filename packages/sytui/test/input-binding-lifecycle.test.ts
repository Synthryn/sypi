import { describe, expect, it } from "vitest";

import type {
  SytuiApp,
  SytuiAppSnapshot,
  SytuiCloseReport,
  SytuiInteraction,
  SytuiInteractionDispatchResult,
  SytuiInputBinding,
  SytuiRunReceipt,
  SytuiStepReceipt,
} from "../src/index.ts";
import { bindInputBindingLifecycle } from "../src/input-binding-lifecycle.ts";
import {
  createClipboardBindingLifecycle,
  registerClipboardBindingLifecycle,
} from "../src/input-clipboard.ts";
import type { SytuiInputEvent } from "../src/public-types.ts";

interface Harness {
  readonly app: SytuiApp<null>;
  readonly interactionOptions: object;
  readonly calls: { close: number; run: number; unsubscribe: number };
  readonly failCleanup: { value: boolean };
}

function dispatchEvent(event: SytuiInputEvent): SytuiInteractionDispatchResult {
  return {
    ok: true,
    value: {
      command: null,
      event,
      handled: false,
      keyboard: null,
      pointer: null,
      route: "ignored",
      targetId: null,
      terminalFocused: false,
      viewport: null,
    },
  };
}

function createHarness(): Harness {
  const calls = { close: 0, run: 0, unsubscribe: 0 };
  const failCleanup = { value: true };
  const controller = {
    snapshot: { focused: false },
    dispatch: () => ({ ok: true as const, value: undefined }),
    subscribe: () => () => {
      calls.unsubscribe += 1;
      if (failCleanup.value) throw new Error("controller unsubscribe failed");
    },
  };
  const binding: SytuiInputBinding = {
    nodeId: 1n,
    controller,
    clipboard: { capability: {} },
  };
  const lifecycle = createClipboardBindingLifecycle(() => [binding]);
  const interactionOptions = {};
  registerClipboardBindingLifecycle(interactionOptions, lifecycle);

  const snapshot: SytuiAppSnapshot = {
    frameId: null,
    framesWritten: 0,
    inputEvents: 0,
    state: "closed",
  };
  const interaction: SytuiInteraction = {
    artifacts: null,
    snapshot: { focusedNodeId: null, terminalFocused: false, viewport: null },
    dispatch: dispatchEvent,
    dispatchAsync: (event) => Promise.resolve(dispatchEvent(event)),
    dispatchBatchAsync: (events) => Promise.resolve(events.map(dispatchEvent)),
  };
  const closeReport: SytuiCloseReport = {
    finishedAtMs: null,
    issues: [],
    outcome: "closed",
    startedAtMs: null,
    steps: [],
  };
  const runReceipt: SytuiRunReceipt = {
    close: closeReport,
    error: null,
    framesWritten: 0,
    inputEvents: 0,
    outcome: "closed",
    signal: null,
    steps: 0,
  };
  const stepReceipt: SytuiStepReceipt = {
    events: [],
    input: { error: null, events: [], outcome: "eof" },
    output: null,
    outcome: "eof",
  };
  const close = (): Promise<SytuiCloseReport> => {
    calls.close += 1;
    return Promise.resolve(closeReport);
  };
  const app: SytuiApp<null> = {
    snapshot,
    interaction,
    keymap: null,
    styleEnvironment: {},
    lastError: null,
    start: () => Promise.resolve(snapshot),
    step: () => Promise.resolve(stepReceipt),
    run: () => {
      calls.run += 1;
      return Promise.resolve(runReceipt);
    },
    close,
    invalidate: () => Promise.resolve(null),
    whenIdle: () => Promise.resolve(),
    dispose: close,
  };
  return { app, calls, failCleanup, interactionOptions };
}

function requireAggregate(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected aggregate cleanup failure");
  return value;
}

describe("input binding lifecycle cleanup", () => {
  it("attempts app close when binding cleanup fails and retries the failed disposer", async () => {
    const harness = createHarness();
    const app = bindInputBindingLifecycle(harness.app, harness.interactionOptions);

    await expect(app.close()).rejects.toSatisfy((cause: unknown) => {
      requireAggregate(cause);
      return true;
    });
    expect(harness.calls).toEqual({ close: 1, run: 0, unsubscribe: 1 });

    harness.failCleanup.value = false;
    await expect(app.dispose()).resolves.toMatchObject({ outcome: "closed" });
    expect(harness.calls).toEqual({ close: 2, run: 0, unsubscribe: 2 });
    await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(harness.calls).toEqual({ close: 3, run: 0, unsubscribe: 2 });
  });

  it("attempts app close after a run even when binding cleanup fails", async () => {
    const harness = createHarness();
    const app = bindInputBindingLifecycle(harness.app, harness.interactionOptions);

    await expect(app.run()).rejects.toSatisfy((cause: unknown) => {
      requireAggregate(cause);
      return true;
    });
    expect(harness.calls).toEqual({ close: 1, run: 1, unsubscribe: 1 });

    harness.failCleanup.value = false;
    await expect(app.run()).resolves.toMatchObject({ outcome: "closed" });
    expect(harness.calls).toEqual({ close: 1, run: 2, unsubscribe: 2 });
  });
});
