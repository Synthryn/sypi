import { describe, expect, it } from "vitest";
import { SYTUI_CORE_CONTRACT_ID, SYTUI_CORE_REVISION, type SceneNode } from "@sytui/spec";
import { createSceneRenderCache } from "@sytui/core";

import {
  CustomSurface,
  createViewportElement,
  Input,
  Overlay,
  Portal,
  ScrollArea,
  Text,
  View,
  jsx,
  jsxDEV,
  jsxs,
  mount,
  projectElement,
  renderElement,
  type UIThemeGlyphName,
  type AppSource,
  type RenderContext,
  type UIElement,
} from "../src/index.ts";

type TestResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: Readonly<{ readonly code: string }> }>;

function requireResult<Value>(result: TestResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function sourceWithState(initial: Readonly<{ readonly value: string }>): {
  readonly source: AppSource<Readonly<{ readonly value: string }>>;
  readonly update: (value: Readonly<{ readonly value: string }>) => void;
} {
  let state = initial;
  let listener: (() => void) | null = null;
  const source: AppSource<Readonly<{ readonly value: string }>> = {
    getSnapshot: () => state,
    subscribe: (next) => {
      listener = next;
      return () => {
        if (listener === next) listener = null;
      };
    },
    render: (next) =>
      jsxs(View, {
        label: "shell",
        children: [
          jsx(Text, { text: next.value }, "value"),
          jsx(Input, { value: next.value }, "input"),
        ],
      }),
    dispose: () => undefined,
  };
  return {
    source,
    update: (next) => {
      state = next;
      listener?.();
    },
  };
}

function unsafeElement(): UIElement {
  return jsx("text", { value: () => "not serializable" });
}

function requireRenderContext(context: RenderContext | undefined): RenderContext {
  if (context === undefined) throw new Error("source render context missing");
  return context;
}

function requireInputNode(nodes: readonly SceneNode[]): SceneNode {
  const input = nodes.find((node) => node.props.kind === "input");
  if (input === undefined) throw new Error("input node missing");
  return input;
}

function isTextNode(node: SceneNode): node is SceneNode & {
  readonly props: Extract<SceneNode["props"], { readonly kind: "text" }>;
} {
  return node.props.kind === "text";
}

function keyedView(label: string): UIElement {
  return jsx(View, { children: jsx(View, { children: Text({ text: label }) }, "repeated") }, label);
}

function keyedText(key: string, label: string): UIElement {
  return jsx(Text, { text: label }, key);
}

function requireChild(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error("stable tail is missing");
  return child;
}

function firstSceneNodeId(scene: { readonly nodes: readonly SceneNode[] }): bigint {
  const node = scene.nodes[0];
  if (node === undefined) throw new Error("rendered scene root is missing");
  return BigInt(node.id);
}

describe("SyTUI native JSX runtime", () => {
  it("reuses projection identity and invalidates auto-parent layout on content changes", () => {
    const cache = createSceneRenderCache();
    const fixedStyle = {
      layout: {
        height: { kind: "cells" as const, value: 1 },
        width: { kind: "cells" as const, value: 20 },
      },
    };
    const stable = View({
      children: [
        Text({ style: fixedStyle, text: "stable" }),
        Text({ style: fixedStyle, text: "tail" }),
      ],
    });
    const first = requireResult(
      renderElement(stable, {
        baseRevision: null,
        renderCache: cache,
        revision: 1n,
        sessionGeneration: 4n,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const rebased = requireResult(
      renderElement(stable, {
        baseRevision: 1n,
        renderCache: cache,
        revision: 2n,
        sessionGeneration: 4n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rebased.scene.nodes).toBe(first.scene.nodes);
    expect(rebased.scene.revision).toBe("2");
    expect(rebased.result.layout).toBe(first.result.layout);
    expect(cache.reuseStats).toEqual({ layoutHits: 1, layoutMisses: 1 });

    const tail = requireChild(stable, 1);
    const changed = View({
      children: [Text({ style: fixedStyle, text: "changed" }), tail],
    });
    const updated = requireResult(
      renderElement(changed, {
        baseRevision: 2n,
        renderCache: cache,
        revision: 3n,
        sessionGeneration: 4n,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    // The children have fixed frames, but their auto-sized parent still derives
    // its width from the first child's intrinsic content. Reusing the old
    // layout would leave hit regions clipped to the stale six-cell width.
    expect(updated.result.layout).not.toBe(first.result.layout);
    expect(updated.result.layout.placements[1]?.rect.width).toBe(7);
    const rootId = firstSceneNodeId(first.scene);
    const firstRootRegion = first.result.hitRegions.find((region) => region.targetId === rootId);
    const updatedRootRegion = updated.result.hitRegions.find(
      (region) => region.targetId === rootId,
    );
    expect(firstRootRegion?.rect.width).toBe(6);
    expect(updatedRootRegion?.rect.width).toBe(7);
    expect(updated.cellFrame.spans.map((span) => span.text).join("")).toContain("changed");
    expect(cache.reuseStats).toEqual({ layoutHits: 1, layoutMisses: 2 });
  });

  it("invalidates the projection cache when stateful style inputs change", () => {
    const element = View({ children: Text({ text: "focus me" }) });
    const first = requireResult(
      renderElement(element, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 9n,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const focused = requireResult(
      renderElement(element, {
        baseRevision: 1n,
        focusedNodeId: firstSceneNodeId(first.scene),
        revision: 2n,
        sessionGeneration: 9n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(focused.scene.nodes).not.toBe(first.scene.nodes);
    expect(focused.scene.revision).toBe("2");
  });

  it("resolves viewport elements from the renderer-owned dimensions", () => {
    const element = createViewportElement(({ viewport }) =>
      Text({ text: `${String(viewport.columns)}x${String(viewport.rows)}` }),
    );
    const rendered = requireResult(
      renderElement(element, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rendered.scene.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ props: { kind: "text", text: "20x4", selectable: false } }),
      ]),
    );
  });

  it("scopes repeated keyed descendants by their parent path", () => {
    const element = View({ children: [keyedView("one"), keyedView("two")] });
    const result = renderElement(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 40, rows: 8 },
    });
    expect(result.ok).toBe(true);
  });

  it("retains keyed node identity when siblings reorder", () => {
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 40, rows: 8 },
    } as const;
    const first = requireResult(
      renderElement(View({ children: [keyedText("a", "A"), keyedText("b", "B")] }), options),
    );
    const second = requireResult(
      renderElement(View({ children: [keyedText("b", "B"), keyedText("a", "A")] }), options),
    );
    const firstIds = new Map(
      first.scene.nodes.filter(isTextNode).map((node) => [node.props.text, node.id]),
    );
    const secondIds = new Map(
      second.scene.nodes.filter(isTextNode).map((node) => [node.props.text, node.id]),
    );
    expect(secondIds.get("A")).toBe(firstIds.get("A"));
    expect(secondIds.get("B")).toBe(firstIds.get("B"));
  });

  it("creates immutable keyed semantic elements for the reference shell", () => {
    const shell = jsxs(
      View,
      {
        label: "app shell",
        children: [
          jsx(Text, { text: "navbar" }, "navbar"),
          jsx(
            ScrollArea,
            { offsetRow: 2, children: jsx(Text, { text: "list" }, "list") },
            "list-area",
          ),
          jsx(
            Portal,
            { target: "modal-layer", children: jsx(Overlay, { layer: "modal" }) },
            "modal",
          ),
        ],
      },
      "shell",
    );
    const chart = jsx(CustomSurface, { protocol: "chart/0.1", alt: "chart summary" }, "chart");

    expect(shell).toMatchObject({ kind: "view", key: "shell", props: { label: "app shell" } });
    expect(shell.children.map((child) => child.key)).toEqual(["navbar", "list-area", "modal"]);
    expect(chart).toMatchObject({ kind: "custom-surface", props: { protocol: "chart/0.1" } });
    expect(Object.isFrozen(shell)).toBe(true);
    expect(Object.isFrozen(shell.children)).toBe(true);
    expect(jsxDEV(Text, { text: "dev" }, "dev", true).key).toBe("dev");
  });

  it("mounts complete revisions and keeps handles semantic and backend-free", () => {
    const state = sourceWithState({ value: "first" });
    const app = mount(state.source, { sessionGeneration: 7n });
    const handle = app.handle("input");

    expect(app.snapshot).toMatchObject({ sessionGeneration: 7n, revision: 1n, status: "active" });
    expect(handle.focus()).toEqual({ ok: true, value: null });
    expect(handle.scrollTo(2, 1)).toEqual({ ok: true, value: null });
    expect(handle.command("input.focus")).toEqual({ ok: true, value: null });
    expect(state.source.render(state.source.getSnapshot())).toMatchObject({ kind: "view" });
    state.update({ value: "second" });
    expect(app.snapshot).toMatchObject({ revision: 2n, state: { value: "second" } });
    const rendered = requireResult(app.render({ viewport: { columns: 20, rows: 4 } }));
    expect(rendered.scene).toMatchObject({ baseRevision: "1", revision: "2" });
    expect(rendered.interaction.targets).toHaveLength(3);
    expect(rendered.cellFrame.spans.map((span) => span.text).join("")).toContain("second");
    expect(app.drainRequests().map((request) => request.kind)).toEqual([
      "focus",
      "scroll",
      "command",
    ]);
    expect(app.dispose()).toEqual({ ok: true, value: null });
    expect(handle.focus()).toMatchObject({ ok: false, error: { code: "mount-disposed" } });
  });

  it("supplies the configured viewport to initial and refreshed source renders", () => {
    const viewports: Array<Readonly<{ readonly columns: number; readonly rows: number }>> = [];
    let state = "first";
    const subscription: { listener: (() => void) | null } = { listener: null };
    const source: AppSource<string> = {
      getSnapshot: () => state,
      subscribe: (next) => {
        subscription.listener = next;
        return () => {
          subscription.listener = null;
        };
      },
      render: (value, context) => {
        viewports.push(requireRenderContext(context).viewport);
        return jsx(Text, { text: value });
      },
      dispose: () => undefined,
    };
    const app = mount(source, { viewport: { columns: 20, rows: 4 } });

    state = "second";
    subscription.listener?.();

    expect(viewports).toEqual([
      { columns: 20, rows: 4 },
      { columns: 20, rows: 4 },
    ]);
    expect(app.snapshot.state).toBe("second");
    app.dispose();
  });

  it("rejects unsafe semantic props and supports keyed editor input", () => {
    expect(unsafeElement).toThrowError("props must contain bounded terminal-safe values");
    const editor = jsx(Input, { value: "draft", placeholder: "write", multiline: true }, "editor");
    expect(editor).toMatchObject({
      kind: "input",
      key: "editor",
      props: { value: "draft", placeholder: "write", multiline: true },
    });
  });

  it("admits checkbox, radio, and switch semantic roles with state", () => {
    const checkbox = jsx(Text, {
      text: "[x] Use cache",
      semantics: { role: "checkbox", state: { checked: true, disabled: true } },
    });
    const radio = jsx(Text, {
      text: "(*) Fast",
      semantics: { role: "radio", state: { checked: true, selected: true } },
    });
    const switchControl = jsx(Text, {
      text: "[on] Notifications",
      semantics: { role: "switch", state: { checked: true } },
    });

    expect(checkbox.props).toMatchObject({
      semantics: { role: "checkbox", state: { checked: true, disabled: true } },
    });
    const scene = requireResult(
      projectElement(jsxs(View, { children: [checkbox, radio, switchControl] }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 40, rows: 4 },
      }),
    );
    expect(scene.spec.revision).toBe(SYTUI_CORE_REVISION);
    expect(scene.nodes.slice(1).map((node) => node.semantics)).toMatchObject([
      { role: "checkbox", state: { checked: true, disabled: true } },
      { role: "radio", state: { checked: true, selected: true } },
      { role: "switch", state: { checked: true } },
    ]);
  });

  it("projects named semantic props into a validated SceneSnapshot", () => {
    const result = projectElement(
      jsxs(View, {
        id: "shell",
        children: [
          jsx(Text, {
            id: "heading",
            text: "SyTUI",
            semantics: { role: "heading", name: "SyTUI" },
          }),
          jsx(Text, { id: "rule", text: "────", glyph: "horizontal" }),
          jsx(Input, {
            id: "editor",
            value: "draft",
            style: { interaction: { focusable: true } },
            semantics: { role: "textbox", name: "editor" },
            bindings: [
              {
                commandId: "editor.focus",
                keyboardRoutes: [{ keys: ["Tab"] }],
                pointerRoutes: [{ gesture: "activate", button: "primary" }],
              },
            ],
          }),
        ],
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 40, rows: 8 },
      },
    );

    const scene = requireResult(result);
    expect(scene.spec).toEqual({
      contractId: SYTUI_CORE_CONTRACT_ID,
      revision: SYTUI_CORE_REVISION,
    });
    expect(scene.nodes.map((node) => node.kind)).toEqual(["View", "Text", "Text", "Input"]);
    expect(scene.nodes[2]?.props).toMatchObject({ kind: "text", glyph: "horizontal" });
    expect(scene.nodes[1]?.semantics).toMatchObject({ role: "heading", name: "SyTUI" });
    expect(scene.nodes[3]?.bindings).toMatchObject([
      {
        commandId: "editor.focus",
        keyboardRoutes: [{ keys: ["Tab"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ]);
  });

  it("renders JSX through the public Unicode and CellFrame APIs", () => {
    const result = renderElement(
      jsxs(View, {
        children: [jsx(Text, { text: "hello" }), jsx(Input, { placeholder: "name" })],
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 4 },
      },
    );

    const rendered = requireResult(result);
    expect(rendered.scene.nodes).toHaveLength(3);
    expect(rendered.cellFrame.columns).toBe(20);
    expect(rendered.cellFrame.rows).toBe(4);
    const frameText = rendered.cellFrame.spans.map((span) => span.text).join("");
    expect(frameText).toContain("hello");
    expect(frameText).toContain("name");
    expect(rendered.cellFrame.cells.some((cell) => cell.kind === "head")).toBe(true);
    expect(rendered.result.frame).toBe(rendered.cellFrame);
    expect(rendered.result.layout.placements.length).toBeGreaterThan(0);
  });

  it("projects input value and selection offsets into the public CellFrame cursor", () => {
    const element = jsx(Input, {
      id: "editor",
      selectionStart: 1,
      selectionEnd: 2,
      value: "a界b",
    });
    const projected = requireResult(
      projectElement(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const input = requireInputNode(projected.nodes);
    const rendered = requireResult(
      renderElement(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        focusedNodeId: BigInt(input.id),
        viewport: { columns: 20, rows: 3 },
      }),
    );

    expect(rendered.cellFrame.cursor).toEqual({
      column: 3,
      row: 0,
      shape: "bar",
      visible: true,
    });
  });

  it("reserves a caret cell for empty and wide inputs before adjacent content", () => {
    const empty = jsx(Input, { id: "empty", value: "" });
    const emptyScene = requireResult(
      projectElement(empty, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const emptyNode = requireInputNode(emptyScene.nodes);
    const emptyRendered = requireResult(
      renderElement(empty, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        focusedNodeId: BigInt(emptyNode.id),
        viewport: { columns: 20, rows: 3 },
      }),
    );
    expect(emptyRendered.cellFrame.cursor).toMatchObject({ column: 0, row: 0, visible: true });

    const adjacent = jsxs(View, {
      style: { layout: { direction: "row" } },
      children: [jsx(Input, { id: "wide", value: "界" }), jsx(Text, { text: "next" })],
    });
    const adjacentScene = requireResult(
      projectElement(adjacent, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const wideNode = requireInputNode(adjacentScene.nodes);
    const adjacentRendered = requireResult(
      renderElement(adjacent, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        focusedNodeId: BigInt(wideNode.id),
        viewport: { columns: 20, rows: 3 },
      }),
    );
    expect(adjacentRendered.cellFrame.cursor).toMatchObject({ column: 2, row: 0 });
    expect(adjacentRendered.cellFrame.spans.some((span) => span.startColumn > 2)).toBe(true);

    const fixed = jsx(Input, {
      id: "fixed",
      value: "abcdef",
      cursor: 6,
      style: { layout: { width: { kind: "cells", value: 4 } } },
    });
    const fixedScene = requireResult(
      projectElement(fixed, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const fixedNode = requireInputNode(fixedScene.nodes);
    const fixedRendered = requireResult(
      renderElement(fixed, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        focusedNodeId: BigInt(fixedNode.id),
        viewport: { columns: 20, rows: 3 },
      }),
    );
    expect(fixedRendered.cellFrame.cursor).toMatchObject({ column: 3, row: 0 });
    expect(fixedRendered.cellFrame.spans.map((span) => span.text).join("")).toBe("def");

    const pasted = jsx(Input, { id: "pasted", value: "a\nb", cursor: 3 });
    const pastedScene = requireResult(
      projectElement(pasted, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const pastedNode = requireInputNode(pastedScene.nodes);
    const pastedRendered = requireResult(
      renderElement(pasted, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        focusedNodeId: BigInt(pastedNode.id),
        viewport: { columns: 20, rows: 3 },
      }),
    );
    expect(pastedRendered.cellFrame.cursor).toMatchObject({ column: 3, row: 0 });
    expect(pastedRendered.cellFrame.spans.map((span) => span.text).join("")).toBe("a b");
  });

  it("rejects malformed input selection metadata at the JSX boundary", () => {
    const result = projectElement(
      jsx(Input, { selectionStart: 3, selectionEnd: 1, value: "abc" }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      },
    );
    expect(result.ok).toBe(false);
  });

  it("keeps a fixed-width wide-input caret inside the field without overlaying a sibling", () => {
    const element = jsxs(View, {
      style: { layout: { direction: "row" } },
      children: [
        jsx(Input, {
          id: "wide-fixed",
          value: "界",
          cursor: 1,
          style: { layout: { width: { kind: "cells", value: 2 } } },
        }),
        jsx(Text, { text: "next" }),
      ],
    });
    const scene = requireResult(
      projectElement(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const input = requireInputNode(scene.nodes);
    const rendered = requireResult(
      renderElement(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        focusedNodeId: BigInt(input.id),
        viewport: { columns: 20, rows: 3 },
      }),
    );

    expect(rendered.cellFrame.cursor).toMatchObject({ column: 0, row: 0 });
    expect(rendered.cellFrame.spans.map((span) => span.text).join("")).toBe("next");
    expect(rendered.cellFrame.spans.every((span) => span.startColumn >= 2)).toBe(true);
  });

  it("carries a typed style environment into the core frame", () => {
    const element = jsx(Text, {
      text: "styled",
      style: {
        paint: { background: "surface", emphasis: ["bold"], foreground: "cyan" },
      },
    });
    const options = {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 20, rows: 4 },
    } as const;
    const normal = requireResult(renderElement(element, options));
    const plain = requireResult(
      renderElement(element, {
        ...options,
        styleEnvironment: { ascii: true, noColor: true },
      }),
    );

    expect(normal.cellFrame.styles).toContainEqual({
      attributes: ["bold"],
      background: "black",
      foreground: "cyan",
      id: "1",
    });
    expect(normal.result.styleEnvironment).toMatchObject({
      ascii: false,
      noColor: false,
    });
    expect(plain.cellFrame.styles).toContainEqual({
      attributes: ["bold"],
      background: "default",
      foreground: "default",
      id: "1",
    });
    expect(plain.result.styleEnvironment).toMatchObject({
      ascii: true,
      colorDepth: "monochrome",
      noColor: true,
    });
  });

  it("keeps named glyph roles separate from authored Unicode text", () => {
    const authored = jsx(Text, { text: "────" });
    const semantic = jsx(Text, { text: "────", glyph: "horizontal" });
    const customName: UIThemeGlyphName = "brand-divider";
    const custom = jsx(Text, { text: "╞", glyph: customName });

    const authoredScene = requireResult(
      projectElement(authored, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );
    const semanticScene = requireResult(
      projectElement(semantic, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );
    const customScene = requireResult(
      projectElement(custom, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );

    expect(authoredScene.nodes[0]?.props).toEqual({
      kind: "text",
      selectable: false,
      text: "────",
    });
    expect(semanticScene.nodes[0]?.props).toMatchObject({
      glyph: "horizontal",
      text: "────",
    });
    expect(customScene.nodes[0]?.props).toMatchObject({ glyph: "brand-divider", text: "╞" });
  });

  it("accepts an immutable custom theme registry in render options", () => {
    const theme = {
      id: "test-theme",
      mode: "dark",
      colorDepth: "truecolor",
      tokens: { default: "default" },
      glyphs: {
        horizontal: { unicode: "╴", ascii: "-" },
        brandDivider: { unicode: "╞", ascii: "=" },
      },
    } as const;
    const rendered = requireResult(
      renderElement(jsx(Text, { text: "╞", glyph: "brandDivider" }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
        theme,
      }),
    );
    const ascii = requireResult(
      renderElement(jsx(Text, { text: "╞", glyph: "brandDivider" }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
        styleEnvironment: { ascii: true },
        theme,
      }),
    );
    const authoredAscii = requireResult(
      renderElement(jsx(Text, { text: "╞" }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
        styleEnvironment: { ascii: true },
        theme,
      }),
    );

    expect(rendered.scene.nodes[0]?.props).toMatchObject({ glyph: "brandDivider", text: "╞" });
    expect(rendered.result.styleEnvironment.colorDepth).toBe("truecolor");
    expect(rendered.result.theme.glyphs.brandDivider).toEqual({ unicode: "╞", ascii: "=" });
    expect(rendered.cellFrame.spans.map((span) => span.text).join("")).toContain("╞");
    expect(ascii.cellFrame.spans.map((span) => span.text).join("")).toContain("=");
    expect(ascii.cellFrame.spans.map((span) => span.text).join("")).not.toContain("╞");
    expect(authoredAscii.cellFrame.spans.map((span) => span.text).join("")).toContain("╞");
  });
});
