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

describe("component test renderer", () => {
  it("publishes semantic and frame projections and routes user events", async () => {
    const commands: string[] = [];
    const keys: string[] = [];
    const pastes: string[] = [];
    const text: string[] = [];
    const resizes: number[] = [];
    const renderer = renderComponent(button, {
      onCommand: (command) => commands.push(command.commandId),
      onKey: (event) => {
        keys.push(event.key);
        return event.key === "ArrowLeft";
      },
      onPaste: (event) => {
        pastes.push(event.text);
        return true;
      },
      onResize: (event) => resizes.push(event.columns),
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
    expect(renderer.screen.getByRole("button", { name: "Activate" })).toMatchObject({
      nodeId: "1",
      role: "button",
    });
    expect(renderer.screen.queryByText("missing")).toBeNull();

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
});
