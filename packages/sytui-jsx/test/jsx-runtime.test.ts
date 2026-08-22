import { describe, expect, it } from "vitest";
import { SYTUI_CORE_CONTRACT_ID, SYTUI_CORE_REVISION } from "@sytui/spec";

import {
  CustomSurface,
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

describe("SyTUI native JSX runtime", () => {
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
    let listener: (() => void) | null = null;
    const source: AppSource<string> = {
      getSnapshot: () => state,
      subscribe: (next) => {
        listener = next;
        return () => {
          listener = null;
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
    listener?.();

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
      background: "surface",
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
