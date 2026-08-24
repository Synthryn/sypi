/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import {
  InputParser,
  type InputModifier,
  type StdioInputStream,
  type StdioOutputStream,
} from "@sytui/host-node";
import { Input } from "@sytui/ui";

import { createApp, type SytuiTextInputController } from "../src/index.ts";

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

async function waitForInput(input: TestInput): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (input.listenerCount("data") === 1) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("stdio input listener did not attach");
}

function recordingController(
  controller: TextInputController,
  commandIds: string[],
): SytuiTextInputController {
  return {
    get snapshot(): TextInputController["snapshot"] {
      return controller.snapshot;
    },
    dispatch: (input) => {
      if (input.kind === "command") commandIds.push(input.commandId);
      else if (input.kind === "keyboard") commandIds.push(`keyboard:${input.key}`);
      return controller.dispatch(input);
    },
    copy: () => controller.copy(),
    cut: (writer) => controller.cut(writer),
  };
}

describe("public input facade editor routes", () => {
  it("routes a native IME commit through the live host facade without a pre-seeded composition", async () => {
    const controller = new TextInputController({ value: "base" });
    const input = new TestInput();
    const app = createApp({
      ...appOptions(input, new TestOutput()),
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
    const running = app.run();
    await waitForInput(input);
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
    await expect(running).resolves.toMatchObject({ outcome: "closed" });
  });

  it("routes native preedit phases through sync and async public interactions", async () => {
    const controller = new TextInputController({ value: "base" });
    const commandIds: string[] = [];
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 914n, controller: recordingController(controller, commandIds) },
      source: {
        getSnapshot: () => controller.snapshot,
        render: (state: TextInputController["snapshot"]) => (
          <Input id={914n} controller={controller} value={state.value} />
        ),
        subscribe: (listener: () => void) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    const parser = new InputParser({ routeGeneration: "1" });
    const started = required(
      parser.compositionStart("かな", { cursor: 2, selectionStart: 1, selectionEnd: 2 }, 1)[0],
    );
    expect(app.interaction.dispatch(started)).toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot.composition).toMatchObject({
      text: "かな",
      selectionStart: 1,
      selectionEnd: 2,
    });

    const updated = required(
      parser.compositionUpdate("漢字", { cursor: 2, selectionStart: 0, selectionEnd: 1 }, 2)[0],
    );
    await expect(app.interaction.dispatchAsync(updated)).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot.composition).toMatchObject({
      text: "漢字",
      selectionStart: 0,
      selectionEnd: 1,
    });

    const suspended = parser.signal("suspend", 3);
    await expect(app.interaction.dispatchBatchAsync(suspended)).resolves.toHaveLength(2);
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "base", composition: null });
    expect(commandIds).toContain("input.composition-start");
    expect(commandIds).toContain("input.composition-update");
    expect(commandIds).toContain("input.composition-cancel");
    await app.close();
  });

  it("replaces a host-routed selection, undoes it, and pastes through input.paste", async () => {
    const controller = new TextInputController({ value: "abcd" });
    const commandIds: string[] = [];
    const boundController = recordingController(controller, commandIds);
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 913n, controller: boundController },
      source: {
        getSnapshot: () => controller.snapshot,
        render: (state: TextInputController["snapshot"]) => (
          <Input id={913n} controller={controller} value={state.value} />
        ),
        subscribe: (listener: () => void) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    for (const event of [
      { key: "home", modifiers: [] },
      { key: "right", modifiers: [] },
      { key: "right", modifiers: ["shift"] },
      { key: "right", modifiers: ["shift"] },
    ] satisfies readonly { readonly key: string; readonly modifiers: readonly InputModifier[] }[]) {
      await expect(
        app.interaction.dispatchAsync({ ...event, routeGeneration: "1", type: "key" }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    }
    expect(controller.snapshot.selectedText).toBe("bc");

    const parser = new InputParser({ routeGeneration: "1" });
    const composition = required(parser.compositionEnd("日", 1, 2)[0]);
    await expect(app.interaction.dispatchAsync(composition)).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "a日d", composition: null });
    expect(commandIds).toContain("input.composition-end");

    await expect(
      app.interaction.dispatchAsync({
        key: "z",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "abcd", selectedText: "bc" });
    expect(commandIds.at(-1)).toBe("keyboard:z");

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "貼", type: "paste" }),
    ).resolves.toMatchObject({ ok: true, value: { route: "paste", handled: true } });
    await app.whenIdle();
    expect(controller.snapshot).toMatchObject({ value: "a貼d", selectedText: "" });
    expect(commandIds.at(-1)).toBe("input.paste");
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
