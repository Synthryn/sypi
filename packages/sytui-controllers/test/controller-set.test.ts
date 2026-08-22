import { describe, expect, it } from "vitest";

import { ControllerSet, TextInputController, TabsController } from "../src/index.ts";
import { MAX_CONTROLLER_LISTENERS } from "../src/shared.ts";

describe("ControllerSet", () => {
  it("fans out named snapshots and dispatches without manual subscriptions", () => {
    const input = new TextInputController({ value: "" });
    const tabs = new TabsController({
      items: [
        { id: "home", label: "Home" },
        { id: "jobs", label: "Jobs" },
      ],
    });
    const set = new ControllerSet({ input, tabs });
    const events: string[] = [];
    const unsubscribe = set.subscribe((name, snapshot) =>
      events.push(`${name}:${String(snapshot.revision)}`),
    );

    expect(
      set.dispatch("input", { kind: "command", commandId: "input.insert", text: "a" }),
    ).toMatchObject({ ok: true });
    expect(set.dispatch("tabs", { kind: "keyboard", key: "ArrowRight" })).toMatchObject({
      ok: true,
    });
    expect(events).toEqual(["input:1", "tabs:1"]);
    expect(set.snapshot("input").value).toBe("a");
    unsubscribe();
    expect(set.dispose()).toMatchObject({ ok: true });
    expect(set.dispose()).toMatchObject({ ok: true });
  });

  it("does not own controllers and rejects dispatch after disposal", () => {
    const input = new TextInputController({ value: "" });
    const set = new ControllerSet({ input });
    expect(set.dispatch("missing", { kind: "keyboard", key: "Enter" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", redacted: true },
    });
    expect(set.dispose()).toMatchObject({ ok: true });
    expect(
      set.dispatch("input", { kind: "command", commandId: "input.insert", text: "a" }),
    ).toMatchObject({
      ok: false,
      error: { code: "controller-disposed", redacted: true },
    });
    expect(input.snapshot.value).toBe("");
    expect(input.dispatch({ kind: "command", commandId: "input.insert", text: "a" })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(input.snapshot.value).toBe("a");
    expect(set.dispose()).toMatchObject({ ok: true });
  });

  it("removes throwing listeners and keeps healthy listeners on current and future updates", () => {
    const input = new TextInputController({ value: "" });
    const set = new ControllerSet({ input });
    let failedNotifications = 0;
    const healthyEvents: string[] = [];
    set.subscribe(() => {
      failedNotifications += 1;
      throw new Error("broken set listener");
    });
    set.subscribe((name, snapshot) => {
      healthyEvents.push(`${name}:${String(snapshot.revision)}`);
    });

    expect(input.dispatch({ kind: "command", commandId: "input.insert", text: "a" })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(set.listenerFailure).toMatchObject({
      code: "controller-listener-failed",
      operation: "controller-set.notify",
    });
    expect(failedNotifications).toBe(1);
    expect(healthyEvents).toEqual(["input:1"]);

    expect(input.dispatch({ kind: "command", commandId: "input.insert", text: "b" })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(failedNotifications).toBe(1);
    expect(healthyEvents).toEqual(["input:1", "input:2"]);
    expect(set.listenerFailure).toMatchObject({
      code: "controller-listener-failed",
      operation: "controller-set.notify",
    });
  });

  it("defers reentrant subscriptions and bounds subscriber count", () => {
    const input = new TextInputController({ value: "" });
    const set = new ControllerSet({ input });
    const events: string[] = [];
    let subscribeLate: (() => void) | undefined;
    set.subscribe(() => {
      events.push("first");
      subscribeLate ??= set.subscribe(() => events.push("late"));
    });

    expect(input.dispatch({ kind: "command", commandId: "input.insert", text: "a" })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(events).toEqual(["first"]);
    expect(input.dispatch({ kind: "command", commandId: "input.insert", text: "b" })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(events).toEqual(["first", "first", "late"]);

    const unsubscribers = Array.from({ length: MAX_CONTROLLER_LISTENERS - 2 }, () =>
      set.subscribe(() => undefined),
    );
    expect(() => set.subscribe(() => undefined)).toThrowError(
      `at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`,
    );
    for (const unsubscribe of unsubscribers) unsubscribe();
    subscribeLate?.();
    set.dispose();
  });
});
