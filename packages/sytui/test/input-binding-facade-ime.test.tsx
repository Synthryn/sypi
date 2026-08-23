/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import { InputParser, type StdioInputStream, type StdioOutputStream } from "@sytui/host-node";
import { Input } from "@sytui/ui";

import { createApp } from "../src/index.ts";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
  columns = 70;
  isRaw = false;
  rows = 20;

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

class TestOutput extends EventEmitter implements StdioOutputStream {
  readonly isTTY = true;
  columns = 20;
  rows = 4;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

function appOptions(input: TestInput, output: TestOutput) {
  return {
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux" as const,
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      output,
    },
  };
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("parser did not emit an IME commit");
  return value;
}

describe("public input facade editor routes", () => {
  it("routes a native IME commit from the host without a pre-seeded composition", async () => {
    const controller = new TextInputController({ value: "base" });
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 911n, controller },
      source: {
        getSnapshot: () => controller.snapshot,
        render: (state: TextInputController["snapshot"]) => (
          <Input id={911n} controller={controller} value={state.value} />
        ),
        subscribe: (listener: () => void) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(true);
    const parser = new InputParser({ routeGeneration: "1" });
    const event = required(parser.compositionEnd("日本", 2, 1)[0]);
    expect(event).toMatchObject({
      type: "text",
      composition: "end",
      compositionCursor: 2,
      text: "日本",
    });
    await expect(app.interaction.dispatchAsync(event)).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "base日本", composition: null });
    await app.close();
  });

  it("preserves a host-routed selection through copy, rejected cut, and accepted cut", async () => {
    const controller = new TextInputController({ value: "A😀B" });
    const clipboard: string[] = [];
    let acceptCut = false;
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: {
        nodeId: 912n,
        controller,
        clipboard: {
          copy: (text) => {
            clipboard.push(`copy:${text}`);
            return true;
          },
          cut: (text) => {
            clipboard.push(`cut:${text}`);
            return acceptCut;
          },
        },
      },
      source: {
        getSnapshot: () => controller.snapshot,
        render: (state: TextInputController["snapshot"]) => (
          <Input id={912n} controller={controller} value={state.value} />
        ),
        subscribe: (listener: () => void) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    await expect(
      app.interaction.dispatchAsync({
        key: "home",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(
      app.interaction.dispatchAsync({
        key: "right",
        modifiers: ["shift"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.selectedText).toBe("A");

    await expect(
      app.interaction.dispatchAsync({
        key: "c",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(
      app.interaction.dispatchAsync({
        key: "x",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: false } });
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "A" });

    acceptCut = true;
    await expect(
      app.interaction.dispatchAsync({
        key: "x",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(clipboard).toEqual(["copy:A", "cut:A", "cut:A"]);
    expect(controller.snapshot).toMatchObject({ value: "😀B", selectedText: "" });
    await app.close();
  });
});
