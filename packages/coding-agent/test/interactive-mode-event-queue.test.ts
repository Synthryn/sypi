import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type EventQueueContext = {
  agentEventQueue: Promise<void>;
  handleEvent(event: unknown): Promise<void>;
  uncaughtCrash(error: Error): void;
};

const enqueueAgentEvent = Reflect.get(InteractiveMode.prototype, "enqueueAgentEvent") as (
  this: EventQueueContext,
  event: unknown,
) => void;

describe("InteractiveMode agent event queue", () => {
  it("serializes event handling", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const handled: string[] = [];
    const context: EventQueueContext = {
      agentEventQueue: Promise.resolve(),
      async handleEvent(event) {
        if (typeof event !== "string") throw new Error("expected a string event");
        const name = event;
        handled.push(`start:${name}`);
        if (name === "first") await firstGate;
        handled.push(`end:${name}`);
      },
      uncaughtCrash: vi.fn<(error: Error) => void>(),
    };

    enqueueAgentEvent.call(context, "first");
    enqueueAgentEvent.call(context, "second");
    await vi.waitFor(() => expect(handled).toEqual(["start:first"]));
    releaseFirst?.();
    await context.agentEventQueue;

    expect(handled).toEqual(["start:first", "end:first", "start:second", "end:second"]);
  });

  it("catches a rejected handler and reports the original Error", async () => {
    const failure = new Error("event failed");
    const uncaughtCrash = vi.fn<(error: Error) => void>();
    const context: EventQueueContext = {
      agentEventQueue: Promise.resolve(),
      handleEvent: vi.fn<() => Promise<void>>(async () => {
        throw failure;
      }),
      uncaughtCrash,
    };

    enqueueAgentEvent.call(context, "event");
    await context.agentEventQueue;

    expect(uncaughtCrash).toHaveBeenCalledWith(failure);
  });
});
