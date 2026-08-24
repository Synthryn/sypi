import { describe, expect, it } from "vitest";

import {
  Button,
  createActionRegistry,
  Dialog,
  Editor,
  Popover,
  Stack,
  Text,
} from "../src/index.ts";
import { Overlay, projectElement, renderElement } from "@sytui/jsx";
import { TextInputController } from "@sytui/controllers";
import type { SceneNode, SceneSnapshot } from "@sytui/spec";
import { nodeForCommand, projectUi, requireRender } from "./helpers.ts";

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
    const popoverSurface = popover.children[0];
    expect(popoverSurface?.props.anchorId).toBe("command-button");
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
            pointerRoutes: [
              { gesture: "activate", button: "primary" },
              { gesture: "drag", button: "primary" },
            ],
          },
          { commandId: "editor.save", keyboardRoutes: [{ keys: ["Control+S"] }] },
          { commandId: "editor.cancel", keyboardRoutes: [{ keys: ["Escape"] }] },
        ],
      },
    });
  });

  it("advertises editor pointer editing without replacing a custom description", () => {
    const editor = Editor({ label: "message", value: "draft" });
    const custom = Editor({
      label: "message",
      value: "draft",
      semantics: { role: "textbox", description: "compose release notes" },
    });

    expect(editor).toMatchObject({
      props: {
        semantics: {
          description:
            "click to position caret; drag to select text; shift-click extends selection; double-click selects a word",
        },
      },
    });
    expect(custom.props.semantics).toMatchObject({ description: "compose release notes" });
  });

  it("dispatches the editor focus route from both keyboard and mouse drag input", async () => {
    const scene = projectUi(Editor({ id: "message", label: "message", value: "draft" }));
    const registry = createActionRegistry();
    expect(registry.register("editor.focus", () => undefined)).toMatchObject({ ok: true });
    const node = nodeForCommand(scene, "editor.focus");

    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Control+Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "editor.focus" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "drag",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "editor.focus" } });
  });

  it("uses Popover.anchorId for placement without overwriting generic relationships", () => {
    const root = Stack({
      children: [
        Button({
          id: "anchor",
          label: "anchor",
          style: {
            layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 4 } },
          },
        }),
        Button({ id: "description", label: "description", disabled: true }),
        Popover({
          id: "commands",
          anchorId: "anchor",
          label: "commands",
          open: true,
          semantics: { role: "region", relationships: ["description"] },
          children: Text({ text: "MENU" }),
        }),
      ],
    });
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 8 },
    } as const;
    const scene = requireProjectedScene(projectElement(root, options));
    const anchor = scene.nodes.find((node) => node.semantics?.name === "anchor");
    const descriptionNode = scene.nodes.find((node) => node.semantics?.name === "description");
    const popover = scene.nodes.find((node) => node.semantics?.name === "commands");
    const panel = scene.nodes.find((node) => node.semantics?.name === "commands surface");
    expect(anchor).toBeDefined();
    expect(popover?.semantics?.relationships).toEqual([descriptionNode?.id]);
    expect(panel?.semantics?.relationships).toEqual([]);
    expect(panel?.anchorId).toBe(anchor?.id);

    const rendered = requireRender(renderElement(root, options));
    const panelPlacement = rendered.result.layout.placements.find(
      (entry) => entry.id === panel?.id,
    );
    expect(panelPlacement?.rect.y).toBe(2);
    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toContain("MENU");
  });

  it("keeps a nested surface's explicit anchor when the popover supplies a default", () => {
    const nested = Overlay({
      anchorId: "nested-anchor",
      children: Text({ text: "MENU" }),
      layer: "popover",
    });
    const popover = Popover({
      anchorId: "outer-anchor",
      children: nested,
      open: true,
    });

    const surface = popover.children[0];
    expect(surface?.props.anchorId).toBe("nested-anchor");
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

  it("paints controller selection through the rendered editor path", () => {
    const controller = new TextInputController({ value: "draft" });
    expect(controller.dispatch({ kind: "command", commandId: "input.select-all" })).toMatchObject({
      ok: true,
    });
    const editor = Editor({ controller, label: "message" });
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 3 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, options)));
    const rendered = requireRender(
      renderElement(editor, { ...options, focusedNodeId: BigInt(input.id) }),
    );
    const source = rendered.result.frame.spans.filter((span) => span.sourceStart !== null);
    expect(source.map((span) => span.text).join("")).toBe("draft");
    expect(new Set(source.map((span) => span.styleId))).toHaveLength(1);
    expect(
      rendered.result.frame.styles.find((style) => style.id === source[0]?.styleId),
    ).toMatchObject({ background: "blue" });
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

  it("re-reveals the controller caret when an editor height override narrows the viewport", () => {
    const controller = new TextInputController({
      value: Array.from({ length: 10 }, (_, index) => `line${index}`).join("\n"),
      viewport: { height: 4, width: 20 },
    });
    const editor = Editor({ controller, height: 2, label: "message" });

    expect(editor.props).toMatchObject({ viewport: { height: 2, topLine: 8, leftColumn: 0 } });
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
      rendered.result.frame.spans
        .filter((span) => span.sourceStart !== null)
        .map((span) => span.text)
        .join(""),
    ).toBe("line8line9");
    expect(rendered.result.frame.cursor).toMatchObject({ column: 5, row: 1, visible: true });
  });

  it("keeps a wide controller-backed caret inside the editor cell viewport", () => {
    const controller = new TextInputController({
      value: "界界界界",
      viewport: { height: 1, width: 4 },
    });
    const editor = Editor({ controller, label: "message" });
    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 4, rows: 1 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );

    expect(controller.snapshot.viewport.leftColumn).toBe(3);
    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toBe("界");
    expect(rendered.result.frame.cursor).toMatchObject({ column: 2, row: 0, visible: true });
  });

  it("reprojects a controller viewport when a fixed editor width changes", () => {
    const controller = new TextInputController({
      value: "abcdef",
      viewport: { height: 1, width: 20 },
    });
    const editor = Editor({
      controller,
      label: "message",
      style: { layout: { width: { kind: "cells", value: 4 } } },
    });

    expect(editor.props).toMatchObject({ viewport: { leftColumn: 3, width: 4 } });
    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 4, rows: 1 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );

    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toBe("def");
    expect(rendered.result.frame.cursor).toMatchObject({ column: 3, row: 0, visible: true });
  });

  it("reprojects a fixed editor width using terminal cells for wide graphemes", () => {
    const controller = new TextInputController({
      value: "界界界界",
      viewport: { height: 1, width: 20 },
    });
    const editor = Editor({
      controller,
      label: "message",
      style: { layout: { width: { kind: "cells", value: 4 } } },
    });

    expect(editor.props).toMatchObject({ viewport: { leftColumn: 3, width: 4 } });
    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 4, rows: 1 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );

    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toBe("界");
    expect(rendered.result.frame.cursor).toMatchObject({ column: 2, row: 0, visible: true });
  });

  it("clamps a controller viewport when a height override grows past the document", () => {
    const controller = new TextInputController({
      value: "first\nsecond\nthird",
      viewport: { height: 1, width: 20 },
    });
    const editor = Editor({ controller, height: 8, label: "message" });

    expect(editor.props).toMatchObject({ viewport: { height: 8, topLine: 0 } });
  });

  it("preserves an explicit editor width while applying editor defaults", () => {
    const editor = Editor({
      label: "message",
      value: "draft",
      columns: 20,
      style: { layout: { width: { kind: "cells", value: 32 } } },
    });

    expect(editor.props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 32 } } },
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

  it("renders an IME preview through the public editor viewport", () => {
    const controller = new TextInputController({
      value: "top\n",
      viewport: { height: 1, width: 4 },
    });
    expect(controller.startComposition()).toMatchObject({ ok: true });
    expect(controller.updateComposition("界")).toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({
      value: "top\n界",
      composition: { text: "界" },
      viewport: { leftColumn: 0, topLine: 1 },
    });

    const editor = Editor({ controller, label: "message" });
    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 4, rows: 1 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );
    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toBe("界");
    expect(rendered.result.frame.cursor).toMatchObject({ column: 2, row: 0, visible: true });
  });

  it("renders a standalone IME commit through the public editor without preconditioning", () => {
    const controller = new TextInputController({
      value: "draft",
      viewport: { height: 1, width: 12 },
    });
    expect(
      controller.dispatch({ kind: "command", commandId: "input.document-home" }),
    ).toMatchObject({ ok: true });
    expect(controller.endComposition("日本", 2)).toMatchObject({
      ok: true,
      value: { value: "日本draft", composition: null, cursor: 2 },
    });

    const editor = Editor({ controller, label: "message" });
    expect(editor.props).toMatchObject({
      value: "日本draft",
      cursor: 2,
      selectionStart: 2,
      selectionEnd: 2,
    });
    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 12, rows: 1 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );

    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toBe("日本draft");
    expect(rendered.result.frame.cursor).toMatchObject({ column: 4, row: 0, visible: true });
  });

  it("renders a reverse controller selection through the public editor", () => {
    const value = "one\nsecond\nthird";
    const selectionStart = "one\nsecond".length;
    const selectionEnd = "one\n".length;
    const controller = new TextInputController({
      value,
      viewport: { height: 3, width: 8 },
    });
    expect(controller.setSelection(selectionStart, selectionEnd)).toMatchObject({ ok: true });
    const editor = Editor({ controller, label: "message" });
    expect(editor.props).toMatchObject({
      cursor: selectionEnd,
      selectionStart: selectionEnd,
      selectionEnd: selectionStart,
      viewport: { leftColumn: 0, topLine: 0 },
    });

    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 8, rows: 3 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, { ...renderOptions, focusedNodeId: BigInt(input.id) }),
    );
    const source = rendered.result.frame.spans;
    const selected = source.slice(3, 9);
    expect(source.map((span) => span.text).join("")).toBe("onesecondthird");
    expect(selected.map((span) => span.text).join("")).toBe("second");
    expect(new Set(selected.map((span) => span.styleId))).toHaveLength(1);
    expect(
      rendered.result.frame.styles.find((style) => style.id === selected[0]?.styleId),
    ).toMatchObject({ background: "blue" });
    expect(rendered.result.frame.cursor).toMatchObject({ column: 0, row: 1, visible: true });
  });

  it.each([
    ["\r\n", 2],
    ["\r", 1],
    ["\u0085", 1],
    ["\u2028", 1],
    ["\u2029", 1],
    ["\u000b", 1],
    ["\u000c", 1],
  ] as const)("keeps controller editor viewport aligned after %j", (lineBreak, length) => {
    const value = `top${lineBreak}middle${lineBreak}bottom`;
    const cursor = "top".length + length;
    const controller = new TextInputController({
      value,
      viewport: { height: 1, width: 6 },
    });
    expect(controller.setSelection(cursor, cursor)).toMatchObject({ ok: true });
    expect(controller.scrollViewport(1, 0)).toMatchObject({ ok: true });
    const editor = Editor({ controller, label: "message" });
    const renderOptions = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 6, rows: 1 },
    } as const;
    const input = requireInputNode(requireProjectedScene(projectElement(editor, renderOptions)));
    const rendered = requireRender(
      renderElement(editor, {
        ...renderOptions,
        focusedNodeId: BigInt(input.id),
      }),
    );
    expect(
      rendered.result.frame.spans
        .filter((span) => span.sourceStart !== null)
        .map((span) => span.text)
        .join(""),
    ).toBe("middle");
    expect(rendered.result.frame.cursor).toMatchObject({ column: 0, row: 0, visible: true });
  });
});
