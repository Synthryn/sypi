import { createSignal, onCleanup } from "solid-js";
import { describe, expect, it } from "vitest";
import { defineComponent, h, ref, type Component } from "vue";
import {
  CommandRegistry,
  DEFAULT_THEME,
  FocusManager,
  renderScene,
  type CommandContext,
  type StyleTheme,
} from "@sytui/core";
import {
  Input,
  Overlay,
  Portal,
  Text,
  View,
  jsx,
  jsxs,
  renderElement,
  type UIElement,
} from "@sytui/jsx";
import { tryMountVue } from "@sytui/vue";
import {
  deriveSceneArtifacts,
  normalizeProjectedScene,
  projectElement,
  tryMountSolid,
  type SceneProjectionOptions,
  type SolidRenderContext,
} from "../src/index.ts";

const sceneOptions: SceneProjectionOptions = {
  sessionGeneration: 7n,
  revision: 1n,
  baseRevision: null,
  viewport: { columns: 80, rows: 24 },
};

function nativeShell(text: string, responsiveLabel: string): UIElement {
  return jsxs(
    View,
    {
      id: 1n,
      label: "shell",
      responsive: { wideLabel: responsiveLabel, narrowLabel: "drawer" },
      style: { interaction: { focusable: true } },
      semantics: {
        role: "application",
        name: "shell",
        state: { disabled: false, selected: false },
      },
      children: [
        jsx(
          Text,
          {
            id: 2n,
            text,
            semantics: {
              role: "status",
              name: "content",
              value: text,
              state: { disabled: false, selected: false },
            },
            bindings: [{ commandId: "content.activate", title: "activate content" }],
          },
          "content",
        ),
        jsx(Input, { id: 3n, value: text, placeholder: "write", multiline: true }, "input"),
        jsx(
          Portal,
          {
            id: 4n,
            target: "modal-layer",
            children: jsx(Overlay, { id: 5n, layer: "modal" }),
          },
          "modal",
        ),
      ],
    },
    "shell",
  );
}

function vueShell(text: { readonly value: string }, responsiveLabel: string): Component {
  return defineComponent({
    name: "SolidConformanceVueShell",
    setup() {
      return () =>
        h(
          "view",
          {
            id: 1n,
            label: "shell",
            responsive: { wideLabel: responsiveLabel, narrowLabel: "drawer" },
            style: { interaction: { focusable: true } },
            semantics: {
              role: "application",
              name: "shell",
              state: { disabled: false, selected: false },
            },
          },
          [
            h("text", {
              id: 2n,
              key: "content",
              text: text.value,
              semantics: {
                role: "status",
                name: "content",
                value: text.value,
                state: { disabled: false, selected: false },
              },
              bindings: [{ commandId: "content.activate", title: "activate content" }],
            }),
            h("input", {
              id: 3n,
              key: "input",
              value: text.value,
              placeholder: "write",
              multiline: true,
            }),
            h("portal", { id: 4n, key: "modal", target: "modal-layer" }, [
              h("overlay", { id: 5n, key: "overlay", layer: "modal" }),
            ]),
          ],
        );
    },
  });
}

function solidShell(
  value: () => string,
  context: SolidRenderContext,
): ReturnType<SolidRenderContext["createElement"]> {
  const root = context.createElement("view");
  context.setProp(root, "id", 1n);
  context.setProp(root, "label", "shell");
  context.setProp(root, "responsive", { wideLabel: "sidebar", narrowLabel: "drawer" });
  context.setProp(root, "style", { interaction: { focusable: true } });
  context.setProp(root, "semantics", {
    role: "application",
    name: "shell",
    state: { disabled: false, selected: false },
  });

  const content = context.createElement("text");
  context.setProp(content, "id", 2n);
  context.setProp(content, "semantics", {
    role: "status",
    name: "content",
    value: value(),
    state: { disabled: false, selected: false },
  });
  context.setProp(content, "bindings", [
    { commandId: "content.activate", title: "activate content" },
  ]);
  context.effect(() => {
    const next = value();
    context.setProp(content, "text", next);
    context.setProp(content, "semantics", {
      role: "status",
      name: "content",
      value: next,
      state: { disabled: false, selected: false },
    });
    return next;
  });
  context.insertNode(root, content);

  const input = context.createElement("input");
  context.setProp(input, "id", 3n);
  context.setProp(input, "value", value());
  context.setProp(input, "placeholder", "write");
  context.setProp(input, "multiline", true);
  context.effect(() => {
    const next = value();
    context.setProp(input, "value", next);
    return next;
  });
  context.insertNode(root, input);

  const portal = context.createElement("portal");
  context.setProp(portal, "id", 4n);
  context.setProp(portal, "target", "modal-layer");
  const overlay = context.createElement("overlay");
  context.setProp(overlay, "id", 5n);
  context.setProp(overlay, "layer", "modal");
  context.insertNode(portal, overlay);
  context.insertNode(root, portal);
  return root;
}

function requireProjected(element: UIElement, options: SceneProjectionOptions) {
  const result = projectElement(element, options);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function withHorizontalGlyph(scene: ReturnType<typeof requireProjected>) {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.props.kind === "text"
        ? { ...node, props: { ...node.props, glyph: "horizontal" } }
        : node,
    ),
  };
}

function requireCanonicalRender(result: ReturnType<typeof renderScene>) {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

type Result<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: unknown }>;

function requireResult<Value>(result: Result<Value>): Value {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function requireValue<Value>(value: Value | null | undefined, label: string): Value {
  if (value === null || value === undefined) throw new Error(label);
  return value;
}

function accessibilityRole(invalid: boolean): "unsupported" | "status" {
  return invalid ? "unsupported" : "status";
}

function commandContext(
  focusedNodeId: bigint | null,
  inputRoute: CommandContext["inputRoute"],
): CommandContext {
  return { focusedNodeId, modalScopeId: null, selectedNodeIds: [], inputRoute };
}

describe("SyTUI Solid adapter", () => {
  it("matches canonical renderScene artifacts, including a custom theme", () => {
    const viewport = { columns: 20, rows: 2 };
    const projected = requireProjected(jsx("text", { id: 11n, text: "────" }), {
      ...sceneOptions,
      viewport,
    });
    const scene = withHorizontalGlyph(projected);
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "solid-adapter-custom-theme",
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        horizontal: { ascii: "=", unicode: "╸" },
      },
    };
    const options = { focusedNodeId: null, viewport, theme };
    const artifacts = requireResult(deriveSceneArtifacts(scene, options));
    const canonical = requireCanonicalRender(renderScene(scene, options));

    expect(artifacts.accessibility).toEqual(canonical.accessibility);
    expect(artifacts.cellFrame).toEqual(canonical.frame);
    expect(artifacts.interaction).toEqual({
      bindings: canonical.bindings,
      commandTargets: canonical.commandTargets,
      focusOrder: canonical.focusOrder,
      focusScopes: canonical.focusScopes,
      hitRegions: canonical.hitRegions,
      parents: canonical.parents,
      targets: canonical.targets,
    });
    expect(artifacts.cellFrame.spans.map((span) => span.text).join("")).toBe("╸╸╸╸");
  });

  it("emits native, Vue, and Solid parity across scenes and reactive updates", async () => {
    const nativeScene = requireProjected(nativeShell("wide", "sidebar"), sceneOptions);
    const [text, setText] = createSignal("wide");
    const vueText = ref("wide");
    const vueMounted = requireResult(
      tryMountVue(vueShell(vueText, "sidebar"), {
        sessionGeneration: 7n,
        viewport: { columns: 80, rows: 24 },
        focusedNodeId: 2n,
      }),
    );
    const mounted = requireResult(
      tryMountSolid((_, context) => solidShell(text, context), {
        sessionGeneration: 7n,
        viewport: { columns: 80, rows: 24 },
        focusedNodeId: 2n,
      }),
    );
    const transaction = requireValue(mounted.transaction, "Solid transaction missing");
    const vueTransaction = requireValue(vueMounted.transaction, "Vue transaction missing");
    const canonical = requireResult(
      renderElement(transaction.element, {
        sessionGeneration: 7n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 80, rows: 24 },
        focusedNodeId: 2n,
      }),
    );
    const nativeArtifacts = requireResult(
      deriveSceneArtifacts(nativeScene, {
        focusedNodeId: 2n,
        viewport: { columns: 80, rows: 24 },
      }),
    );
    const nativeNormalized = requireResult(normalizeProjectedScene(nativeScene));

    expect(transaction.normalized.canonicalJson).toBe(nativeNormalized.canonicalJson);
    expect(transaction.scene).toEqual(nativeScene);
    expect(vueTransaction.normalized.canonicalJson).toBe(nativeNormalized.canonicalJson);
    expect(vueTransaction.scene).toEqual(nativeScene);
    expect(transaction.element.children.map((child) => child.key)).toEqual([null, null, null]);
    expect(transaction.accessibility).toEqual(nativeArtifacts.accessibility);
    expect(transaction.cellFrame).toEqual(nativeArtifacts.cellFrame);
    expect(transaction.scene).toEqual(canonical.scene);
    expect(transaction.accessibility).toEqual(canonical.result.accessibility);
    expect(transaction.cellFrame).toEqual(canonical.cellFrame);
    expect(vueTransaction.accessibility).toEqual(nativeArtifacts.accessibility);
    expect(vueTransaction.cellFrame).toEqual(nativeArtifacts.cellFrame);

    const commandNode = requireValue(
      transaction.scene.nodes.find((node) => node.id === "2"),
      "command node missing",
    );
    const binding = requireValue(commandNode.bindings[0], "command binding missing");
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: binding.commandId,
        title: binding.title,
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [{ key: "Enter" }] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [{ key: "Enter" }], targetId: 2n },
        commandContext(2n, "keyboard"),
      ),
    ).toMatchObject({ ok: true, value: { commandId: binding.commandId } });
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: 2n },
        commandContext(2n, "pointer"),
      ),
    ).toMatchObject({ ok: true, value: { commandId: binding.commandId } });

    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [2n, 3n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(transaction.accessibility.focusedNodeId).toBe("2");
    expect(
      transaction.scene.nodes.find((node) => node.kind === "Portal")?.portalTarget,
    ).not.toBeNull();
    expect(transaction.cellFrame.cells).toHaveLength(80 * 24);

    setText("updated");
    vueText.value = "updated";
    const [solidUpdate, vueUpdate] = await Promise.all([mounted.flush(), vueMounted.flush()]);
    const updatedNative = requireProjected(nativeShell("updated", "sidebar"), {
      ...sceneOptions,
      revision: 2n,
      baseRevision: 1n,
    });
    expect(requireResult(solidUpdate).scene).toEqual(updatedNative);
    expect(requireResult(vueUpdate).scene).toEqual(updatedNative);

    mounted.dispose();
    vueMounted.dispose();
  });

  it("keeps Solid signals, effects, cleanup, and disposal inside the adapter", async () => {
    const [value, setValue] = createSignal("first");
    const lifecycle: string[] = [];
    const mounted = requireResult(
      tryMountSolid((_, context) => {
        const root = context.createElement("view");
        context.setProp(root, "id", 19n);
        const child = context.createElement("text");
        context.setProp(child, "id", 20n);
        context.effect(() => {
          const observed = value();
          lifecycle.push(`effect:${observed}`);
          context.setProp(child, "text", observed);
          return observed;
        });
        onCleanup(() => lifecycle.push("unmounted"));
        context.insertNode(root, child);
        return root;
      }),
    );
    expect(mounted.transaction?.scene.nodes.find((node) => node.id === "20")?.props).toMatchObject({
      kind: "text",
      text: "first",
    });
    setValue("second");
    const flushed = await mounted.flush();
    expect(flushed).toMatchObject({ ok: true, value: { scene: { revision: "2" } } });
    expect(mounted.transaction?.scene.nodes.find((node) => node.id === "20")?.props).toMatchObject({
      text: "second",
    });
    expect(lifecycle).toEqual(["effect:first", "effect:second"]);
    expect(mounted.dispose()).toEqual({ ok: true, value: null });
    expect(lifecycle).toEqual(["effect:first", "effect:second", "unmounted"]);
    expect(mounted.drainLifecycleTrace().map((entry) => entry.phase)).toEqual([
      "mount",
      "commit",
      "commit",
      "dispose",
    ]);
  });

  it("produces the same responsive scene at the narrow breakpoint", () => {
    const native = requireProjected(nativeShell("narrow", "sidebar"), {
      ...sceneOptions,
      viewport: { columns: 20, rows: 10 },
    });
    const [text] = createSignal("narrow");
    const mounted = requireResult(
      tryMountSolid((_, context) => solidShell(text, context), {
        sessionGeneration: 7n,
        viewport: { columns: 20, rows: 10 },
      }),
    );
    expect(mounted.transaction?.scene).toEqual(native);
    expect(mounted.dispose()).toEqual({ ok: true, value: null });
  });

  it("preserves the last transaction when a complete update fails projection", async () => {
    const [invalid, setInvalid] = createSignal(false);
    const mounted = requireResult(
      tryMountSolid((_, context) => {
        const root = context.createElement("text");
        context.setProp(root, "id", 1n);
        context.effect(() => {
          context.setProp(root, "text", "stable");
          context.setProp(root, "semantics", {
            role: accessibilityRole(invalid()),
            name: "status",
            state: { disabled: false, selected: false },
          });
          return invalid();
        });
        return root;
      }),
    );
    const committed = mounted.transaction;
    setInvalid(true);
    expect((await mounted.flush()).ok).toBe(false);
    expect(mounted.snapshot).toMatchObject({
      status: "failed",
      revision: 1n,
      transaction: committed,
      error: { redacted: true },
    });
    mounted.dispose();
  });

  it("redacts sensitive accessibility text and projects through wrappers", () => {
    const projected = requireProjected(
      jsx(
        View,
        {
          id: 1n,
          children: jsx(Input, {
            id: 2n,
            value: "secret-value",
            semantics: {
              role: "textbox",
              name: "secret input",
              sensitive: true,
              state: { disabled: false, selected: false },
            },
          }),
        },
        "wrapper",
      ),
      sceneOptions,
    );
    const artifacts = requireResult(
      deriveSceneArtifacts(projected, { focusedNodeId: null, viewport: { columns: 80, rows: 24 } }),
    );
    expect(JSON.stringify(artifacts.accessibility)).not.toContain("secret-value");
    expect(artifacts.accessibility.nodes[0]?.parentId).toBeNull();
  });

  it("rejects unsupported physical host elements without a partial transaction", () => {
    const result = tryMountSolid((_, context) => context.createElement("div"));
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ ok: false, error: { redacted: true } });
  });
});
