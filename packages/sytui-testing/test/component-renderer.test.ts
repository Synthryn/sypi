import { describe, expect, it } from "vitest";
import { createElement, Text, View, type AppSource, type UIElement } from "@sytui/jsx";

import { renderComponent } from "../src/index.ts";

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
});
