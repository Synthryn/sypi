import { describe, expect, it } from "vitest";
import { createElement, Text, View, type AppSource, type UIElement } from "@sytui/jsx";

import { ComponentTestRendererException, renderComponent } from "../src/index.ts";
import { testRender } from "../src/component-renderer.ts";

function button(): UIElement {
  return View({
    bindings: [
      {
        actionId: 1n,
        commandId: "button.activate",
        keyboardRoutes: [{ keys: ["enter"] }],
        pointerRoutes: [{ button: "primary", gesture: "activate" }],
        title: "Activate",
      },
    ],
    id: 1n,
    semantics: { name: "Activate", role: "button" },
    style: { interaction: { focusable: true } },
  });
}

function focusableButton(): UIElement {
  return View({
    id: 7n,
    semantics: { name: "Focus me", role: "button" },
    style: {
      interaction: { focusable: true },
      layout: {
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 10 },
      },
    },
  });
}

function boundedButton(): UIElement {
  return View({
    bindings: [
      {
        actionId: 2n,
        commandId: "button.activate",
        pointerRoutes: [{ button: "primary", gesture: "activate" }],
        title: "Activate",
      },
    ],
    id: 2n,
    semantics: { name: "Activate", role: "button" },
    style: {
      interaction: { pointerEvents: "auto" },
      layout: {
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 10 },
      },
    },
  });
}

function sourceElement(renderIndex: number, renderFailure: Error): UIElement {
  switch (renderIndex) {
    case 0:
      return Text({ text: "ok" });
    case 1:
      throw renderFailure;
    default:
      throw new Error("render fixture is missing");
  }
}

describe("component test renderer", () => {
  it("publishes semantic and frame projections and routes user events", async () => {
    const commands: string[] = [];
    const keys: string[] = [];
    const pastes: string[] = [];
    const text: string[] = [];
    const resizes: number[] = [];
    const renderer = renderComponent(button, {
      onCommand: (command) => {
        commands.push(command.commandId);
      },
      onKey: (event) => {
        keys.push(event.key);
        return event.key === "ArrowLeft";
      },
      onPaste: (event) => {
        pastes.push(event.text);
        return true;
      },
      onResize: (event) => {
        resizes.push(event.columns);
      },
      onText: (event) => {
        text.push(event.text);
        return true;
      },
      viewport: { columns: 20, rows: 4 },
    });

    expect(renderer.semantic.nodes).toHaveLength(1);
    expect(renderer.semantic.nodes[0]?.semantics.name).toBe("Activate");
    expect(renderer.frame.columns).toBe(20);
    expect(renderer.frame.rows).toBe(4);

    expect((await renderer.user.keyboard("ArrowLeft")).ok).toBe(true);
    expect((await renderer.user.text("a")).ok).toBe(true);
    expect((await renderer.user.paste("clip")).ok).toBe(true);
    expect((await renderer.user.pointer({ action: "move", column: 0, row: 0 })).ok).toBe(true);
    expect((await renderer.user.click(0, 0)).ok).toBe(true);
    expect((await renderer.user.resize({ columns: 10, rows: 3 })).ok).toBe(true);
    expect(keys).toEqual(["ArrowLeft", "a"]);
    expect(text).toEqual(["a"]);
    expect(pastes).toEqual(["clip"]);
    expect(resizes).toEqual([20, 10]);
    expect(renderer.frame.columns).toBe(10);
    expect(renderer.frame.rows).toBe(3);

    expect((await renderer.user.flush()).ok).toBe(true);
    expect((await renderer.user.idle()).ok).toBe(true);
    expect(commands).toEqual([]);
  });

  it("applies an explicitly requested initial focus", () => {
    const renderer = renderComponent(focusableButton, { focusedNodeId: 7n });

    expect(renderer.semantic.focusedNodeId).toBe("7");
    expect(renderer.accessibility.focusedNodeId).toBe("7");
    expect(renderer.snapshot.status).toBe("active");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("awaits asynchronous resize callbacks before publishing the next frame", async () => {
    let calls = 0;
    let resolveResize: (() => void) | undefined;
    const resizeComplete = new Promise<void>((resolve) => {
      resolveResize = resolve;
    });
    const callbacks: readonly (void | Promise<void>)[] = [undefined, resizeComplete];
    const renderer = renderComponent(button, {
      onResize: () => callbacks[calls++],
    });

    let settled = false;
    const resize = renderer.user.resize({ columns: 30, rows: 5 }).then((result) => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    expect(calls).toBe(2);
    expect(settled).toBe(false);

    resolveResize?.();
    expect((await resize).ok).toBe(true);
    expect(renderer.frame.columns).toBe(30);
    expect(renderer.frame.rows).toBe(5);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rerenders an AppSource after notification and disposes idempotently", async () => {
    let value = "before";
    let notify: (() => void) | undefined;
    let disposed = 0;
    const source: AppSource<null> = {
      dispose: () => {
        disposed += 1;
      },
      getSnapshot: () => null,
      render: () => Text({ text: value }),
      subscribe: (listener) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const renderer = renderComponent(source);
    const initialRevision = renderer.snapshot.revision;
    value = "after";
    notify?.();
    expect((await renderer.user.idle()).ok).toBe(true);
    expect(renderer.snapshot.revision).toBeGreaterThan(initialRevision);
    expect(JSON.stringify(renderer.scene.nodes)).toContain('"text":"after"');
    expect(renderer.rerender(button())).toMatchObject({
      error: { code: "component-test-invalid-input" },
      ok: false,
    });

    expect(renderer.dispose()).toMatchObject({ ok: true });
    expect(renderer.dispose()).toMatchObject({ ok: true });
    expect(disposed).toBe(1);
    expect(await renderer.user.flush()).toMatchObject({
      error: { code: "component-test-disposed" },
      ok: false,
    });
  });

  it("accepts an already-created element and rejects invalid pointer input", async () => {
    const renderer = renderComponent(createElement("text", { text: "hello" }));
    const result = await renderer.user.pointer({ column: -1, row: 0 });
    expect(result).toMatchObject({
      error: { code: "component-test-invalid-input" },
      ok: false,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("cleans every subscription when construction fails", () => {
    let unsubscribed = 0;
    let disposed = 0;
    const source: AppSource<null> = {
      dispose: () => {
        disposed += 1;
      },
      getSnapshot: () => null,
      render: () => {
        throw new Error("render failed");
      },
      subscribe: () => {
        return () => {
          unsubscribed += 1;
          throw new Error("unsubscribe failed");
        };
      },
    };

    expect(() => renderComponent(source)).toThrowError(ComponentTestRendererException);
    expect(unsubscribed).toBe(1);
    expect(disposed).toBe(1);
  });

  it("attempts all disposal callbacks and stays disposed after a cleanup failure", async () => {
    let unsubscribed = 0;
    let disposed = 0;
    const source: AppSource<null> = {
      dispose: () => {
        disposed += 1;
        throw new Error("dispose failed");
      },
      getSnapshot: () => null,
      render: () => Text({ text: "ok" }),
      subscribe: () => {
        return () => {
          unsubscribed += 1;
          throw new Error("unsubscribe failed");
        };
      },
    };
    const renderer = renderComponent(source);

    const result = renderer.dispose();
    expect(result).toMatchObject({
      error: { code: "component-test-interaction-failed" },
      ok: false,
    });
    expect(renderer.snapshot.status).toBe("disposed");
    expect(unsubscribed).toBe(1);
    expect(disposed).toBe(1);
    await expect(renderer.user.flush()).resolves.toMatchObject({
      error: { code: "component-test-disposed" },
      ok: false,
    });
  });

  it("provides visible text and accessibility-backed screen queries", () => {
    const renderer = testRender(button);

    expect(renderer.screen.text).toBe("");
    expect(renderer.screen.captureText()).toBe("");
    expect(renderer.screen.queryByText("Activate")).toMatchObject({
      name: "Activate",
      nodeId: "1",
      role: "button",
      text: "Activate",
    });
    expect(renderer.screen.getByText("Activate")).toMatchObject({ nodeId: "1", role: "button" });
    expect(renderer.screen.getByRole("button", { name: "Activate" })).toMatchObject({
      nodeId: "1",
      role: "button",
    });
    expect(renderer.screen.queryByRole("button", { name: "Activate" })).toMatchObject({
      nodeId: "1",
      role: "button",
    });
    expect(renderer.screen.queryByRole("button", { name: "missing" })).toBeNull();
    expect(renderer.screen.queryByText("missing")).toBeNull();
    expect(() => renderer.screen.getByText("missing")).toThrow('screen: text "missing" not found');
    expect(() => renderer.screen.getByRole("button", { name: "missing" })).toThrow(
      'screen: no button named "missing" accessibility node found',
    );

    expect(renderer.dispose().ok).toBe(true);
  });

  it("clicks an accessibility match at its bounded center", async () => {
    const commands: string[] = [];
    const handled: string[] = [];
    const renderer = testRender(boundedButton(), {
      actions: {
        "button.activate": ({ commandId }) => {
          handled.push(commandId);
        },
      },
      onCommand: (command) => {
        commands.push(command.commandId);
      },
      viewport: { columns: 20, rows: 4 },
    });
    const target = renderer.screen.getByRole("button", { name: "Activate" });
    expect(target.node?.bounds).toMatchObject({ column: 0, row: 0, width: 10, height: 1 });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({ ok: true });
    expect(commands).toEqual(["button.activate"]);
    expect(handled).toEqual(["button.activate"]);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rejects semantic commands without a handler by default", async () => {
    const renderer = testRender(boundedButton(), { onCommand: () => undefined });
    const target = renderer.screen.getByRole("button", { name: "Activate" });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({
      error: {
        cause: { name: "ComponentTestActionHandlerMissing" },
        operation: "user.dispatch",
      },
      ok: false,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("allows unmanaged commands only in explicit render-only mode", async () => {
    const renderer = testRender(boundedButton(), { actionPolicy: "allow-unmanaged" });
    const target = renderer.screen.getByRole("button", { name: "Activate" });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({ ok: true });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rejects semantic clicks without bounded accessibility geometry", async () => {
    const renderer = testRender(button());
    const target = renderer.screen.getByRole("button", { name: "Activate" });

    await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({
      error: {
        operation: "user.clickTarget",
        remedy: "query a visible semantic node before clicking it",
        received: ["1"],
      },
      ok: false,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("captures unlabelled terminal text and waits with a bounded microtask budget", async () => {
    let value = "before";
    let notify: (() => void) | undefined;
    const source: AppSource<null> = {
      dispose: () => undefined,
      getSnapshot: () => null,
      render: () => Text({ text: value }),
      subscribe: (listener) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const renderer = testRender(source);

    expect(renderer.screen.text).toBe("before");
    expect(renderer.screen.queryByText("before")).toMatchObject({
      nodeId: null,
      text: "before",
    });

    const waited = renderer.screen.waitForText("after", { attempts: 4 });
    value = "after";
    notify?.();
    await expect(waited).resolves.toMatchObject({ nodeId: null, text: "after" });
    await expect(renderer.screen.waitForText("never", { attempts: 2 })).rejects.toThrow(
      'screen: text "never" not found',
    );
    expect(renderer.dispose().ok).toBe(true);
  });

  it("serializes concurrent async user events", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    const keyGates = new Map<string, Promise<void>>([["a", gate]]);
    const renderer = testRender(View({}), {
      onKey: async (event) => {
        order.push(`start:${event.key}`);
        await Promise.resolve(keyGates.get(event.key));
        order.push(`end:${event.key}`);
        return true;
      },
    });

    const first = renderer.user.keyboard("a");
    const second = renderer.user.keyboard("b");
    await Promise.resolve();
    expect(order).toEqual(["start:a"]);

    release?.();
    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(second).resolves.toMatchObject({ ok: true });
    expect(order).toEqual(["start:a", "end:a", "start:b", "end:b"]);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("does not publish a late resize failure after disposal", async () => {
    let calls = 0;
    let rejectResize: ((cause: unknown) => void) | undefined;
    const pending = new Promise<void>((_resolve, reject) => {
      rejectResize = reject;
    });
    const callbacks: readonly (void | Promise<void>)[] = [undefined, pending];
    const renderer = testRender(button, {
      onResize: () => callbacks[calls++],
    });

    const resizing = renderer.user.resize({ columns: 30, rows: 5 });
    await Promise.resolve();
    expect(renderer.dispose()).toMatchObject({ ok: true });
    rejectResize?.(new Error("late resize failure"));

    await expect(resizing).resolves.toMatchObject({
      error: { code: "component-test-interaction-failed" },
      ok: false,
    });
    expect(renderer.snapshot).toMatchObject({ error: null, status: "disposed" });
    expect(renderer.dispose()).toMatchObject({ ok: true });
  });

  it("surfaces an asynchronous source render failure without retrying a failed renderer", async () => {
    let renderIndex = 0;
    let renders = 0;
    let notify: (() => void) | undefined;
    const renderFailure = new Error("render failed");
    const source: AppSource<null> = {
      dispose: () => undefined,
      getSnapshot: () => null,
      render: () => {
        renders += 1;
        return sourceElement(renderIndex, renderFailure);
      },
      subscribe: (listener) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const renderer = testRender(source);

    renderIndex = 1;
    notify?.();
    await expect(renderer.user.idle()).resolves.toMatchObject({
      error: { code: "component-test-render-failed", operation: "render.scheduled" },
      ok: false,
    });
    expect(renders).toBe(2);
    await expect(renderer.user.flush()).resolves.toMatchObject({
      error: { code: "component-test-render-failed", operation: "render.scheduled" },
      ok: false,
    });
    expect(renders).toBe(2);
    expect(renderer.dispose().ok).toBe(true);
  });
});
