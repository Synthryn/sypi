import { describe, expect, it } from "vitest";

import { MAX_CONTROLLER_LISTENERS } from "../src/shared.ts";

import {
  ControllerSet,
  TextInputController,
  TabsController,
  type Controller,
  type ControllerListener,
  type ControllerSnapshot,
} from "../src/index.ts";

interface TestController extends Controller<ControllerSnapshot> {
  readonly subscribeCalls: number;
  readonly unsubscribeCalls: number;
  emit(): void;
}

function createTestController(
  options: {
    readonly throwOnSubscribe?: boolean;
    readonly throwOnUnsubscribe?: boolean;
  } = {},
): TestController {
  let snapshot: ControllerSnapshot = Object.freeze({ revision: 0n, status: "active" });
  const listeners = new Set<ControllerListener<ControllerSnapshot>>();
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;
  return {
    get snapshot() {
      return snapshot;
    },
    listenerFailure: null,
    get subscribeCalls() {
      return subscribeCalls;
    },
    get unsubscribeCalls() {
      return unsubscribeCalls;
    },
    subscribe(listener) {
      subscribeCalls += 1;
      if (options.throwOnSubscribe === true) throw new Error("subscribe failed");
      listeners.add(listener);
      let subscribed = true;
      return () => {
        if (!subscribed) return;
        subscribed = false;
        unsubscribeCalls += 1;
        if (options.throwOnUnsubscribe === true) throw new Error("unsubscribe failed");
        listeners.delete(listener);
      };
    },
    dispatch(input) {
      void input;
      return {
        ok: true,
        value: {
          commandId: "test.dispatch",
          changed: false,
          activated: false,
          snapshot,
        },
      };
    },
    dispose() {
      return { ok: true, value: null };
    },
    emit() {
      snapshot = Object.freeze({ revision: snapshot.revision + 1n, status: "active" });
      for (const listener of listeners) listener(snapshot);
    },
  };
}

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

  it.each(["__proto__", "constructor", "toString"])(
    "does not resolve the reserved controller name %s",
    (name) => {
      const input = new TextInputController({ value: "" });
      const controllers = { input };
      const set = new ControllerSet(controllers);

      expect(set.controller(name)).toBeUndefined();
      expect(set.snapshot(name)).toBeUndefined();
      expect(set.dispatch(name, { kind: "keyboard", key: "Enter" })).toMatchObject({
        ok: false,
        error: {
          code: "controller-invalid-input",
          operation: "controller-set.dispatch",
          received: [name],
          redacted: true,
        },
      });
      expect(set.dispose()).toMatchObject({ ok: true });
    },
  );

  it("rolls back acquired subscriptions when setup fails", () => {
    const first = createTestController();
    const failing = createTestController({ throwOnSubscribe: true });

    expect(() => new ControllerSet({ first, failing })).toThrow("subscribe failed");
    expect(first.subscribeCalls).toBe(1);
    expect(first.unsubscribeCalls).toBe(1);
    expect(failing.subscribeCalls).toBe(1);
  });

  it("attempts every cleanup and clears listeners when an unsubscriber throws", () => {
    const throwing = createTestController({ throwOnUnsubscribe: true });
    const healthy = createTestController();
    const set = new ControllerSet({ throwing, healthy });
    const events: string[] = [];
    set.subscribe((name) => events.push(name));

    expect(set.dispose()).toMatchObject({
      ok: false,
      error: { code: "controller-listener-failed", operation: "controller-set.dispose" },
    });
    expect(throwing.unsubscribeCalls).toBe(1);
    expect(healthy.unsubscribeCalls).toBe(1);
    expect(set.listenerFailure).toMatchObject({ operation: "controller-set.dispose" });

    throwing.emit();
    healthy.emit();
    expect(events).toEqual([]);
    expect(set.dispose()).toMatchObject({
      ok: false,
      error: { code: "controller-listener-failed", operation: "controller-set.dispose" },
    });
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
