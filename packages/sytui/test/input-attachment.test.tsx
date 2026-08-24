/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import { Editor, Input, SecretInput } from "@sytui/ui";

import {
  attachInput,
  createApp,
  createAppSource,
  createInputAttachment,
  createInputRef,
  type AppSource,
  type SytuiInputStream,
  type SytuiOutputStream,
} from "../src/index.ts";
import {
  createInputAttachmentManager,
  createInputAwareSource,
  type SytuiInputAttachmentController,
} from "../src/input-attachment.ts";
import type { UIElement } from "../src/public-types.ts";

class TestInput extends EventEmitter implements SytuiInputStream {
  readonly isTTY = true;
  readonly columns = 20;
  readonly rows = 4;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly isTTY = true;
  readonly columns = 20;
  readonly rows = 4;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

function inputElement(): UIElement {
  return Object.freeze({
    kind: "input" as const,
    key: null,
    props: Object.freeze({}),
    children: Object.freeze([]),
  });
}

function inputTree(children: readonly UIElement[]): UIElement {
  return Object.freeze({
    kind: "view" as const,
    key: null,
    props: Object.freeze({}),
    children: Object.freeze(children),
  });
}

function hostileAttachmentController(unsubscribe: () => void): SytuiInputAttachmentController {
  return {
    snapshot: Object.freeze({ focused: false, value: "", cursor: 0 }),
    dispatch: () => ({ ok: true, value: null }),
    subscribe: () => unsubscribe,
  };
}

describe("facade input attachments", () => {
  it("owns IDs, focus, controller invalidation, and cleanup for two inputs", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const firstRef = createInputAttachment(first);
    const secondRef = createInputRef(second);
    let renders = 0;
    const source: AppSource<null> = {
      getSnapshot: (): null => null,
      render: (): ReturnType<typeof Input> => {
        renders += 1;
        return (
          <view>
            {firstRef.attach(
              <Input
                controller={first}
                style={{ layout: { height: { kind: "cells", value: 1 } } }}
              />,
            )}
            {attachInput(
              secondRef,
              <Input
                controller={second}
                style={{ layout: { height: { kind: "cells", value: 1 } } }}
              />,
            )}
          </view>
        );
      },
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    expect(first.snapshot.focused).toBe(true);
    expect(second.snapshot.focused).toBe(false);
    expect(
      app.interaction.artifacts?.accessibility.nodes.filter((node) => node.role === "textbox"),
    ).toHaveLength(2);
    const rendersAfterStart = renders;

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "a", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(first.snapshot.value).toBe("a");
    expect(renders).toBeGreaterThan(rendersAfterStart);

    await expect(
      app.interaction.dispatchAsync({
        key: "tab",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.invalidate();
    expect(first.snapshot.focused).toBe(false);
    expect(second.snapshot.focused).toBe(true);

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "b", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(second.snapshot.value).toBe("b");

    const rendersBeforeClose = renders;
    await app.close();
    expect(first.dispatch({ kind: "command", commandId: "input.insert", text: "z" }).ok).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(renders).toBe(rendersBeforeClose);
  });

  it("infers multiline input handling from an attached Editor", async () => {
    const controller = new TextInputController();
    const ref = createInputAttachment(controller);
    const source: AppSource<null> = {
      getSnapshot: (): null => null,
      render: (): ReturnType<typeof Editor> => ref.attach(<Editor controller={controller} />),
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    await expect(
      app.interaction.dispatchAsync({
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.value).toBe("\n");
    await app.close();
  });

  it("attaches a SecretInput composite to its one native input", async () => {
    const secret = "controller-secret";
    const controller = new TextInputController({ value: secret });
    const ref = createInputRef(controller);
    const source: AppSource<null> = {
      getSnapshot: (): null => null,
      render: (): ReturnType<typeof SecretInput> =>
        ref.attach(<SecretInput controller={controller} label="token" />),
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(true);
    expect(app.interaction.artifacts?.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "input.focus" })]),
    );
    expect(JSON.stringify(app.interaction.artifacts?.accessibility)).not.toContain(secret);

    await expect(
      app.interaction.dispatchAsync({
        key: "Enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.close();
  });

  it("runs every attachment unsubscribe and clears the manager after cleanup failures", () => {
    const cleanupCalls: string[] = [];
    const first = createInputAttachment(
      hostileAttachmentController(() => {
        cleanupCalls.push("first");
        throw new Error("first unsubscribe failed");
      }),
    );
    const second = createInputAttachment(
      hostileAttachmentController(() => {
        cleanupCalls.push("second");
        throw new Error("second unsubscribe failed");
      }),
    );
    const manager = createInputAttachmentManager([]);
    manager.discover(inputTree([first.attach(inputElement()), second.attach(inputElement())]));

    expect(() => manager.dispose()).toThrow(AggregateError);
    expect(cleanupCalls).toEqual(["first", "second"]);
    expect(manager.bindings()).toEqual([]);
    expect(() => manager.dispose()).not.toThrow();
  });

  it("cancels active compositions before attachment disposal", () => {
    const controller = new TextInputController();
    const attachment = createInputAttachment(controller);
    const manager = createInputAttachmentManager([]);
    manager.discover(attachment.attach(inputElement()));

    expect(controller.dispatch({ kind: "command", commandId: "input.focus" }).ok).toBe(true);
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "input.composition-start",
        text: "候補",
        compositionCursor: 2,
      }).ok,
    ).toBe(true);
    expect(controller.snapshot.composition).not.toBeNull();

    manager.dispose();

    expect(controller.snapshot).toMatchObject({ focused: false, composition: null, value: "" });
  });

  it("runs source subscriptions, manager disposal, and source disposal independently", () => {
    const cleanupCalls: string[] = [];
    const manager = createInputAttachmentManager([]);
    const source: AppSource<null> = {
      getSnapshot: (): null => null,
      render: (): UIElement => inputElement(),
      subscribe: (): (() => void) => {
        return () => {
          cleanupCalls.push("source unsubscribe");
          throw new Error("source unsubscribe failed");
        };
      },
      dispose: (): void => {
        cleanupCalls.push("source dispose");
        throw new Error("source dispose failed");
      },
    };
    const aware = createInputAwareSource(source, manager);
    aware.subscribe(() => undefined);

    expect(() => aware.dispose()).toThrow(AggregateError);
    expect(cleanupCalls).toEqual(["source unsubscribe", "source dispose"]);
    expect(() => aware.dispose()).not.toThrow();
  });

  it("commits app source state before notifying every isolated listener", () => {
    const source = createAppSource({
      initialState: 0,
      render: (state): UIElement => ({
        kind: "text",
        key: null,
        props: Object.freeze({ text: String(state) }),
        children: Object.freeze([]),
      }),
    });
    const notifications: string[] = [];
    source.subscribe(() => {
      notifications.push("throwing");
      throw new Error("listener failed");
    });
    source.subscribe(() => {
      notifications.push(`observed:${source.getSnapshot()}`);
    });

    expect(() => source.setState(1)).toThrow(AggregateError);
    expect(source.getSnapshot()).toBe(1);
    expect(notifications).toEqual(["throwing", "observed:1"]);
  });
});
