/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import { Editor, Input } from "@sytui/ui";

import {
  attachInput,
  createApp,
  createInputAttachment,
  createInputRef,
  type AppSource,
  type SytuiInputStream,
  type SytuiOutputStream,
} from "../src/index.ts";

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
});
