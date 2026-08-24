import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import { InputInteractionHost } from "@sytui/host-node";
import {
  createSytuiInteractionLifecycle,
  createSytuiInteractionSurface,
} from "../src/app-lifecycle.ts";

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return {
    promise,
    resolve: () => settle?.(),
  };
}

function textEvent(): {
  readonly type: "text";
  readonly text: string;
  readonly routeGeneration: string;
} {
  return { type: "text", text: "a", routeGeneration: "0" };
}

function controlEvent() {
  return {
    type: "control" as const,
    kind: "c0" as const,
    command: "route-replaced",
    recognized: false,
    routeGeneration: "0",
  };
}

describe("SyTUI interaction surface serialization", () => {
  it("rejects synchronous dispatch while a queued async dispatch owns the surface", async () => {
    const entered = deferred();
    const release = deferred();
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onTextAsync: async () => {
        entered.resolve();
        await release.promise;
        return true;
      },
    });
    const surface = createSytuiInteractionSurface(host);

    const pending = surface.dispatchAsync(textEvent());
    await entered.promise;

    expect(surface.dispatch(controlEvent())).toMatchObject({
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.dispatch",
        remedy:
          "await pending asynchronous interaction dispatches before dispatching synchronously",
      },
    });

    release.resolve();
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(surface.dispatch(controlEvent())).toMatchObject({ ok: true });
  });

  it("cancels active and queued dispatches while joining the active callback", async () => {
    const entered = deferred();
    const release = deferred();
    const lifecycle = createSytuiInteractionLifecycle(20);
    let callbackSignal: AbortSignal | undefined;
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      lifecycle,
      onTextAsync: async (_event, context) => {
        callbackSignal = context?.signal;
        entered.resolve();
        await release.promise;
        return true;
      },
    });
    const surface = createSytuiInteractionSurface(host, lifecycle);

    const active = surface.dispatchAsync(textEvent());
    await entered.promise;
    const queued = surface.dispatchAsync(textEvent());
    const closing = lifecycle.close();

    expect(callbackSignal).toBe(lifecycle.signal);
    expect(lifecycle.signal.aborted).toBe(true);
    await expect(active).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
    await expect(queued).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });

    release.resolve();
    await closing;
  });

  it("rejects dispatches submitted after the interaction lifecycle closes", async () => {
    const lifecycle = createSytuiInteractionLifecycle();
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      lifecycle,
    });
    const surface = createSytuiInteractionSurface(host, lifecycle);
    await lifecycle.close();

    expect(surface.dispatch(controlEvent())).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", operation: "interaction.dispatch" },
    });
    await expect(surface.dispatchAsync(controlEvent())).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
    });
  });
});
