import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  InputInteractionHost,
  type InputInteractionAsyncTextHandler,
  type InputInteractionLifecycle,
  type InputMouseEvent,
  type InputParserEvent,
  type InputTextEvent,
} from "../src/index.ts";

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
}

function deferred<Value>(): Deferred<Value> {
  let settle: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve) => {
    settle = resolve;
  });
  return {
    promise,
    resolve: (value) => settle?.(value),
  };
}

function text(
  composition: NonNullable<InputTextEvent["composition"]>,
  routeGeneration = "0",
): InputTextEvent {
  return {
    type: "text",
    text: composition === "start" ? "かな" : "完了",
    composition,
    routeGeneration,
  };
}

function pointerPress(routeGeneration = "0"): InputMouseEvent {
  return {
    type: "mouse",
    action: "press",
    button: "primary",
    column: 3,
    row: 1,
    delta: 0,
    modifiers: [],
    routeGeneration,
  };
}

function control(routeGeneration: string): InputParserEvent {
  return {
    type: "control",
    kind: "c0",
    command: "route-replaced",
    recognized: false,
    routeGeneration,
  };
}

function fixture(onTextAsync: InputInteractionAsyncTextHandler) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const nodeId of [1n, 2n]) {
    expect(
      dispatcher.registerTarget({
        nodeId,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      }),
    ).toMatchObject({ ok: true });
  }
  expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n] })).toMatchObject({ ok: true });
  expect(focus.focus(1n)).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 0, width: 4, height: 3 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  return {
    focus,
    host: new InputInteractionHost({ commands, dispatcher, focus, hitTester, onTextAsync }),
  };
}

function compositionHandler(
  started: Deferred<void>,
  release: Deferred<void>,
  phases: string[],
): InputInteractionAsyncTextHandler {
  return async (event) => {
    phases.push(event.composition ?? "text");
    if (event.composition === "start") {
      started.resolve(undefined);
      await release.promise;
    }
    return true;
  };
}

interface SerializedHandlerState {
  active: number;
  maximumActive: number;
}

function serializedHandler(
  started: Deferred<void>,
  release: Deferred<void>,
  phases: string[],
  state: SerializedHandlerState,
): InputInteractionAsyncTextHandler {
  return async (event) => {
    state.active += 1;
    state.maximumActive = Math.max(state.maximumActive, state.active);
    phases.push(event.composition ?? event.text);
    if (event.composition === "start") {
      started.resolve(undefined);
      await release.promise;
    }
    state.active -= 1;
    return true;
  };
}

function closePointerHandler(
  compositionStarted: Deferred<void>,
  compositionRelease: Deferred<void>,
  phases: string[],
): InputInteractionAsyncTextHandler {
  return async (event) => {
    phases.push(event.composition ?? event.text);
    if (event.composition === "start") return true;
    if (event.composition === "cancel") {
      compositionStarted.resolve(undefined);
      await compositionRelease.promise;
    }
    return true;
  };
}

describe("SyTUI async interaction serialization", () => {
  it("rejects synchronous input while an async dispatch owns host state", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;

    expect(host.dispatch({ type: "focus", focused: false, routeGeneration: "0" })).toMatchObject({
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.dispatch",
        received: ["an asynchronous interaction dispatch is in progress"],
      },
    });
    expect(host.dispatchBatch([pointerPress(), control("next")])).toMatchObject([
      { ok: false, error: { code: "interaction-event-failed" } },
      { ok: false, error: { code: "interaction-event-failed" } },
    ]);
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    expect(host.dispatch(control("0"))).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(1n);
  });

  it("holds the async lock across every event in a batch", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(compositionHandler(started, release, phases));

    const batch = host.dispatchBatchAsync([text("start"), text("end")]);
    await started.promise;
    const pointer = host.dispatchAsync(pointerPress());
    let pointerSettled = false;
    void pointer.then(() => (pointerSettled = true));
    await Promise.resolve();
    expect(pointerSettled).toBe(false);
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(batch).resolves.toHaveLength(2);
    expect(phases).toEqual(["start", "end"]);
    await expect(pointer).resolves.toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("cancels queued dispatch admission when the interaction host closes", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const phases: string[] = [];
    const { host } = fixture(compositionHandler(started, release, phases));

    const first = host.dispatchAsync(text("start"));
    await started.promise;
    const second = host.dispatchAsync(text("update"));
    const close = host.close();
    expect(host.close()).toBe(close);

    await expect(close).resolves.toBeUndefined();
    await expect(second).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(first).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    expect(phases).toEqual(["start"]);
    expect(
      host.dispatch({
        type: "control",
        kind: "c0",
        command: "late",
        recognized: false,
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
  });

  it("keeps a dispatch submitted after cancellation behind the active callback", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const phases: string[] = [];
    const state: SerializedHandlerState = { active: 0, maximumActive: 0 };
    const { host } = fixture(serializedHandler(started, release, phases, state));

    const first = host.dispatchAsync(text("start"));
    await started.promise;
    const cancelled = host.dispatchAsync(text("update"));
    await host.cancelPendingDispatches();
    const followup = host.dispatchAsync({
      type: "text",
      text: "followup",
      routeGeneration: "0",
    });
    let followupSettled = false;
    void followup.then(() => (followupSettled = true));
    await Promise.resolve();
    expect(followupSettled).toBe(false);

    release.resolve(undefined);
    await expect(first).resolves.toMatchObject({ ok: true, value: { route: "text" } });
    await expect(cancelled).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    await expect(followup).resolves.toMatchObject({ ok: true, value: { route: "text" } });
    expect(phases).toEqual(["start", "followup"]);
    expect(state.maximumActive).toBe(1);
  });

  it("does not focus a pointer target after an awaited cancellation observes close", async () => {
    const compositionStarted = deferred<void>();
    const compositionRelease = deferred<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(
      closePointerHandler(compositionStarted, compositionRelease, phases),
    );

    await expect(host.dispatchAsync(text("start"))).resolves.toMatchObject({ ok: true });
    const pointer = host.dispatchAsync(pointerPress());
    await compositionStarted.promise;
    expect(focus.state.focusedNodeId).toBe(1n);

    const beforeClose = host.snapshot;
    const closing = host.close();
    await expect(closing).resolves.toBeUndefined();
    compositionRelease.resolve(undefined);
    await expect(pointer).resolves.toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false },
    });

    expect(host.snapshot).toEqual(beforeClose);
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(phases).toEqual(["start", "cancel"]);
  });

  it("passes the inherited lifecycle signal identity to async callbacks", async () => {
    const controller = new AbortController();
    const lifecycle: InputInteractionLifecycle = {
      signal: controller.signal,
      beginCallback: () => () => undefined,
    };
    let callbackSignal: AbortSignal | undefined;
    const inheritedHost = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      lifecycle,
      onTextAsync: (_event, context) => {
        callbackSignal = context?.signal;
        return true;
      },
    });

    await expect(inheritedHost.dispatchAsync(text("update"))).resolves.toMatchObject({ ok: true });
    expect(callbackSignal).toBe(lifecycle.signal);
  });

  it("serializes composition and pointer focus across an awaited handler", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const phases: string[] = [];
    const { focus, host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;
    const pointer = host.dispatchAsync(pointerPress());

    let pointerSettled = false;
    void pointer.then(() => (pointerSettled = true));
    await Promise.resolve();
    expect(pointerSettled).toBe(false);
    expect(focus.state.focusedNodeId).toBe(1n);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    await expect(pointer).resolves.toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(phases).toEqual(["start", "cancel"]);
  });

  it("commits a route replacement only after an in-flight composition settles", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const phases: string[] = [];
    const { host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;
    const replacement = host.dispatchAsync(control("next"));
    await Promise.resolve();
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    await expect(replacement).resolves.toMatchObject({ ok: true });
    expect(phases).toEqual(["start", "cancel"]);

    await expect(host.dispatchAsync(text("update", "next"))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(phases).toEqual(["start", "cancel"]);
  });

  it("cancels composition before a concurrently queued suspend", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const phases: string[] = [];
    const { host } = fixture(compositionHandler(started, release, phases));

    const composition = host.dispatchAsync(text("start"));
    await started.promise;
    const suspend = host.dispatchAsync({
      type: "signal",
      signal: "suspend",
      routeGeneration: "0",
    });
    await Promise.resolve();
    expect(phases).toEqual(["start"]);

    release.resolve(undefined);
    await expect(composition).resolves.toMatchObject({ ok: true });
    await expect(suspend).resolves.toMatchObject({ ok: true });
    expect(phases).toEqual(["start", "cancel"]);
    await expect(host.dispatchAsync(text("update"))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(phases).toEqual(["start", "cancel"]);
  });
});
