import { describe, expect, it } from "vitest";

import { Dialog, Editor, Popover, Stack, Text } from "../src/index.ts";
import { projectElement, renderElement } from "@sytui/jsx";
import { TextInputController } from "@sytui/controllers";
import type { SceneNode, SceneSnapshot } from "@sytui/spec";
import { requireRender } from "./helpers.ts";

function requireProjectedScene(result: ReturnType<typeof projectElement>): SceneSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireInputNode(scene: SceneSnapshot): SceneNode {
  const input = scene.nodes.find((node) => node.props.kind === "input");
  if (input === undefined) throw new Error("editor input node missing");
  return input;
}

describe("@sytui/ui overlays and editing", () => {
  it("creates a modal dialog with opt-in dismissal and preserved semantics", () => {
    const dialog = Dialog({
      label: "Confirm delete",
      description: "Confirm the destructive operation",
      dismissible: true,
      children: Text({ text: "Delete this file?" }),
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        semantics: {
          role: "dialog",
          name: "Confirm delete",
          description: "Confirm the destructive operation",
        },
        style: { layout: { direction: "column" }, interaction: { focusable: true } },
        bindings: [
          {
            commandId: "dialog.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
  });

  it("lets an application own dialog bindings and layer", () => {
    const dialog = Dialog({
      layer: "popover",
      bindings: [],
      children: Text({ text: "Popover content" }),
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: { layer: "popover", bindings: [], semantics: { role: "dialog" } },
    });
  });

  it("gives popovers and editors explicit lifecycle and editing routes", () => {
    const popover = Popover({
      open: true,
      label: "commands",
      description: "available commands",
      anchorId: "command-button",
      dismissible: true,
      children: Text({ text: "Run" }),
    });
    const closed = Popover({ open: false, children: Text({ text: "hidden" }) });
    const editor = Editor({ label: "message", value: "draft", height: 4 });

    expect(popover).toMatchObject({
      kind: "overlay",
      props: {
        layer: "popover",
        semantics: {
          role: "dialog",
          description: "available commands",
          relationships: ["command-button"],
        },
        style: {
          layout: { direction: "column", overflow: "clip" },
          interaction: { focusable: true },
        },
        bindings: [
          {
            commandId: "popover.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
    expect(closed).toMatchObject({ kind: "view", children: [], props: {} });
    expect(editor).toMatchObject({
      kind: "input",
      props: {
        multiline: true,
        semantics: { role: "textbox", name: "message", value: "draft" },
        style: {
          layout: { direction: "column", height: { kind: "cells", value: 4 } },
          interaction: { focusable: true, disabled: false },
        },
        bindings: [
          {
            commandId: "editor.focus",
            keyboardRoutes: [{ keys: ["Control+Enter"] }],
          },
          { commandId: "editor.save", keyboardRoutes: [{ keys: ["Control+S"] }] },
          { commandId: "editor.cancel", keyboardRoutes: [{ keys: ["Escape"] }] },
        ],
      },
    });
  });

  it("makes closed overlays inert and zero-sized despite custom styles", () => {
    const style = {
      layout: { width: { kind: "cells" as const, value: 12 }, padding: 4, gap: 3 },
      interaction: { disabled: false, focusable: true, pointerEvents: "auto" as const },
      paint: { background: "red" },
    };
    const dialog = Dialog({
      id: "closed-dialog",
      open: false,
      style,
      semantics: { role: "dialog", name: "should be hidden" },
      bindings: [{ commandId: "dialog.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
      children: Text({ text: "hidden dialog" }),
    });
    const popover = Popover({
      id: "closed-popover",
      open: false,
      style,
      semantics: { role: "dialog", name: "should be hidden" },
      bindings: [{ commandId: "popover.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
      children: Text({ text: "hidden popover" }),
    });

    for (const closed of [dialog, popover]) {
      expect(closed).toMatchObject({
        kind: "view",
        children: [],
        props: {
          style: {
            layout: {
              width: { kind: "cells", value: 0 },
              height: { kind: "cells", value: 0 },
              gap: 0,
              padding: 0,
            },
            interaction: { disabled: true, focusable: false, pointerEvents: "none" },
          },
        },
      });
      expect(closed.props).not.toHaveProperty("semantics");
      expect(closed.props).not.toHaveProperty("bindings");
    }

    const rendered = requireRender(
      renderElement(
        Stack({ children: [Text({ text: "before" }), dialog, popover, Text({ text: "after" })] }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const hiddenNodes = rendered.scene.nodes.filter(
      (node) => node.style.interaction.pointerEvents === "none",
    );
    expect(hiddenNodes).toHaveLength(2);
    for (const node of hiddenNodes) {
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === node.id,
      );
      expect(placement).toMatchObject({
        rect: { width: 0, height: 0 },
        clippedRect: null,
        visible: false,
      });
    }
  });

  it("projects controller selection through the editor overlay", () => {
    const controller = new TextInputController({ value: "draft" });
    const result = controller.dispatch({ kind: "command", commandId: "input.select-all" });
    expect(result).toMatchObject({ ok: true });

    const editor = Editor({ controller, label: "message" });
    expect(editor).toMatchObject({
      kind: "input",
      props: {
        value: "draft",
        cursor: "draft".length,
        selectionStart: 0,
        selectionEnd: "draft".length,
        selection: { start: 0, end: "draft".length },
      },
    });
  });

  it("uses the controller viewport height when an editor height is omitted", () => {
    const controller = new TextInputController({
      value: "first\nsecond\nthird",
      viewport: { height: 2, width: 20 },
    });
    const editor = Editor({ controller, label: "message" });

    expect(editor.props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 2 } } },
    });
  });

  it("projects the controller viewport into the public editor render", () => {
    const controller = new TextInputController({
      value: "top\nmiddle\nbottom",
      viewport: { height: 2, width: 5 },
    });
    expect(controller.scrollViewport(1, 2)).toMatchObject({ ok: true });
    const editor = Editor({ controller, label: "message" });
    expect(editor.props).toMatchObject({
      viewport: { leftColumn: 2, topLine: 1 },
    });

    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 5, rows: 2 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );
    expect(
      rendered.result.frame.spans
        .filter((span) => span.sourceStart !== null)
        .map((span) => span.text)
        .join(""),
    ).toBe("ddlettom");

    expect(controller.scrollViewport(0, 0)).toMatchObject({ ok: true });
    const offscreenEditor = Editor({ controller, label: "message" });
    const offscreenInput = requireInputNode(
      requireProjectedScene(projectElement(offscreenEditor, renderOptions)),
    );
    const offscreen = requireRender(
      renderElement(offscreenEditor, {
        ...renderOptions,
        focusedNodeId: BigInt(offscreenInput.id),
      }),
    );
    expect(offscreen.result.frame.cursor).toBeNull();
  });

  it("uses the controller viewport width as the editor's logical render window", () => {
    const controller = new TextInputController({
      value: "first line\nsecond line",
      viewport: { height: 1, width: 5 },
    });
    const editor = Editor({ controller, label: "message" });
    expect(editor.props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 5 } } },
      viewport: { leftColumn: 7, topLine: 1 },
    });

    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 2 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === input.id),
    ).toMatchObject({
      rect: { width: 5, height: 1 },
    });
    expect(
      rendered.result.frame.spans
        .filter((span) => span.sourceStart !== null)
        .map((span) => span.text)
        .join(""),
    ).toBe("line");
  });

  it("projects a native final composition payload through the public editor", () => {
    const controller = new TextInputController({ value: "draft" });
    expect(controller.setSelection(0, 0)).toMatchObject({ ok: true });
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "再入力",
        compositionCursor: 3,
      }),
    ).toMatchObject({ ok: true, value: { changed: true } });

    expect(Editor({ controller, label: "message" }).props).toMatchObject({
      value: "再入力draft",
      cursor: 3,
      selectionStart: 3,
      selectionEnd: 3,
      semantics: { value: "再入力draft" },
    });
  });
});
