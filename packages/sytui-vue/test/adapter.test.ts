import { describe, expect, it } from "vitest";
import {
  defineComponent,
  h,
  inject,
  onMounted,
  onUnmounted,
  provide,
  ref,
  watchEffect,
  type Component,
} from "vue";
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
  projectElement as projectCanonicalElement,
  type UIElement,
} from "@sytui/jsx";
import {
  deriveSceneArtifacts,
  normalizeProjectedScene,
  projectElement,
  tryMountVue,
  type SceneProjectionOptions,
  type VueAdapterResult,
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
    name: "ParityShell",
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

function requireProjected(element: UIElement, options: SceneProjectionOptions) {
  const result = projectElement(element, options);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function requireCanonicalProjection(element: UIElement, options: SceneProjectionOptions) {
  const result = projectCanonicalElement(element, options);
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

function requireResult<Value>(
  result: VueAdapterResult<Value> | { readonly ok: boolean; readonly value?: Value },
): Value {
  if (!result.ok || result.value === undefined) throw new Error(JSON.stringify(result));
  return result.value;
}

function requireValue<Value>(value: Value | null | undefined, label: string): Value {
  if (value === null || value === undefined) throw new Error(label);
  return value;
}

function refState(value: unknown): string {
  return value === null ? "no-ref" : "ref";
}

function commandContext(
  focusedNodeId: bigint | null,
  inputRoute: CommandContext["inputRoute"],
): CommandContext {
  return { focusedNodeId, modalScopeId: null, selectedNodeIds: [], inputRoute };
}

describe("SyTUI Vue adapter", () => {
  it("shares canonical projection and render artifacts with a Vue scene", () => {
    const viewport = { columns: 20, rows: 4 };
    const canonicalElement = jsx(View, {
      id: 31n,
      responsive: { wideLabel: "sidebar", narrowLabel: "drawer" },
      children: jsx(Text, {
        id: 32n,
        text: "wide",
        responsive: { wideText: "wide", narrowText: "compact" },
        glyph: "horizontal",
        semantics: {
          role: "status",
          name: "content",
          state: { disabled: false, selected: false },
        },
        bindings: [{ commandId: "content.activate", title: "activate content" }],
      }),
    });
    const canonicalScene = requireCanonicalProjection(canonicalElement, {
      ...sceneOptions,
      viewport,
    });
    const mounted = requireResult(
      tryMountVue(
        defineComponent(
          () => () =>
            h(
              "view",
              {
                id: 31n,
                responsive: { wideLabel: "sidebar", narrowLabel: "drawer" },
              },
              [
                h("text", {
                  id: 32n,
                  text: "wide",
                  responsive: { wideText: "wide", narrowText: "compact" },
                  glyph: "horizontal",
                  semantics: {
                    role: "status",
                    name: "content",
                    state: { disabled: false, selected: false },
                  },
                  bindings: [{ commandId: "content.activate", title: "activate content" }],
                }),
              ],
            ),
        ),
        {
          sessionGeneration: 7n,
          viewport,
          focusedNodeId: 32n,
        },
      ),
    );
    const transaction = requireValue(mounted.transaction, "Vue transaction missing");
    const canonical = requireCanonicalRender(
      renderScene(canonicalScene, { focusedNodeId: 32n, viewport }),
    );

    expect(transaction.scene).toEqual(canonicalScene);
    expect(transaction.accessibility).toEqual(canonical.accessibility);
    expect(transaction.cellFrame).toEqual(canonical.frame);
    expect(transaction.scene.nodes.find((node) => node.id === "31")?.props).toMatchObject({
      kind: "view",
      label: "drawer",
    });
    expect(transaction.scene.nodes.find((node) => node.id === "32")?.props).toMatchObject({
      kind: "text",
      text: "compact",
      glyph: "horizontal",
    });
    expect(transaction.scene.nodes.find((node) => node.id === "32")?.bindings).toHaveLength(1);
    mounted.dispose();
  });

  it("matches canonical renderScene artifacts, including a custom theme", () => {
    const viewport = { columns: 20, rows: 2 };
    const projected = requireProjected(jsx("text", { id: 11n, text: "────" }), {
      ...sceneOptions,
      viewport,
    });
    const scene = withHorizontalGlyph(projected);
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "vue-adapter-custom-theme",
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

  it("emits native-parity scenes, commands, focus, portals, accessibility, and CellFrames", () => {
    const nativeScene = requireProjected(nativeShell("wide", "sidebar"), sceneOptions);
    const value = ref("wide");
    const mountedResult = tryMountVue(vueShell(value, "sidebar"), {
      sessionGeneration: 7n,
      viewport: { columns: 80, rows: 24 },
      focusedNodeId: 2n,
    });
    const mounted = requireResult(mountedResult);
    const transaction = requireValue(mounted.transaction, "Vue transaction missing");
    const nativeArtifacts = deriveSceneArtifacts(nativeScene, {
      focusedNodeId: 2n,
      viewport: { columns: 80, rows: 24 },
    });
    const nativeArtifactValue = requireResult(nativeArtifacts);
    const nativeNormalized = requireResult(normalizeProjectedScene(nativeScene));

    expect(transaction.normalized.canonicalJson).toBe(nativeNormalized.canonicalJson);
    expect(transaction.scene).toEqual(nativeScene);
    expect(transaction.element.children.map((child) => child.key)).toEqual([
      "content",
      "input",
      "modal",
    ]);
    expect(transaction.accessibility).toEqual(nativeArtifactValue.accessibility);
    expect(transaction.cellFrame).toEqual(nativeArtifactValue.cellFrame);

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
    const keyboard = registry.dispatch(
      { kind: "keyboard", sequence: [{ key: "Enter" }], targetId: 2n },
      commandContext(2n, "keyboard"),
    );
    const pointer = registry.dispatch(
      { kind: "pointer", gesture: "activate", button: "primary", targetId: 2n },
      commandContext(2n, "pointer"),
    );
    expect(keyboard).toMatchObject({ ok: true, value: { commandId: binding.commandId } });
    expect(pointer).toMatchObject({ ok: true, value: { commandId: binding.commandId } });

    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [2n, 3n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(transaction.accessibility.focusedNodeId).toBe("2");
    expect(
      transaction.scene.nodes.find((node) => node.kind === "Portal")?.portalTarget,
    ).not.toBeNull();
    expect(transaction.cellFrame.cells).toHaveLength(80 * 24);

    mounted.dispose();
  });

  it("keeps Vue reactivity, context, refs, effects, and cleanup inside the adapter", async () => {
    const lifecycle: string[] = [];
    const value = ref("first");
    const Child = defineComponent({
      name: "ContextChild",
      setup() {
        const title = inject("title", "missing");
        const hostRef = ref<unknown>(null);
        watchEffect((onCleanup) => {
          const observed = value.value;
          lifecycle.push(`effect:${observed}`);
          onCleanup(() => lifecycle.push(`effect-cleanup:${observed}`));
        });
        onMounted(() => lifecycle.push(`${title}:${refState(hostRef.value)}`));
        onUnmounted(() => lifecycle.push("unmounted"));
        return () => h("text", { id: 20n, ref: hostRef, text: `${title}:${value.value}` });
      },
    });
    const Root = defineComponent({
      name: "LifecycleRoot",
      setup() {
        provide("title", "provided");
        return () => h("view", { id: 19n }, [h(Child)]);
      },
    });
    const mountedResult = tryMountVue(Root, {
      sessionGeneration: 2n,
      viewport: { columns: 80, rows: 24 },
    });
    const mounted = requireResult(mountedResult);
    expect(mounted.transaction?.scene.nodes.find((node) => node.id === "20")?.props).toMatchObject({
      kind: "text",
      text: "provided:first",
    });
    value.value = "second";
    const flushed = await mounted.flush();
    expect(flushed).toMatchObject({ ok: true, value: { scene: { revision: "2" } } });
    expect(mounted.transaction?.scene.nodes.find((node) => node.id === "20")?.props).toMatchObject({
      text: "provided:second",
    });
    expect(lifecycle).toEqual([
      "effect:first",
      "provided:ref",
      "effect-cleanup:first",
      "effect:second",
    ]);

    expect(mounted.dispose()).toEqual({ ok: true, value: null });
    expect(lifecycle).toEqual([
      "effect:first",
      "provided:ref",
      "effect-cleanup:first",
      "effect:second",
      "effect-cleanup:second",
      "unmounted",
    ]);
    expect(mounted.drainLifecycleTrace().map((entry) => entry.phase)).toEqual([
      "mount",
      "commit",
      "commit",
      "dispose",
    ]);
  });

  it("derives identical structural responsive modes at narrow and wide viewports", () => {
    const wide = requireProjected(nativeShell("wide", "sidebar"), sceneOptions);
    const narrow = requireProjected(nativeShell("narrow", "sidebar"), {
      ...sceneOptions,
      viewport: { columns: 20, rows: 10 },
    });
    const mounted = requireResult(
      tryMountVue(vueShell(ref("narrow"), "sidebar"), {
        sessionGeneration: 7n,
        viewport: { columns: 20, rows: 10 },
      }),
    );
    expect(wide.nodes.find((node) => node.id === "1")?.props).toMatchObject({ label: "sidebar" });
    expect(narrow.nodes.find((node) => node.id === "1")?.props).toMatchObject({ label: "drawer" });
    expect(wide.nodes.find((node) => node.id === "1")?.props).not.toEqual(
      narrow.nodes.find((node) => node.id === "1")?.props,
    );
    expect(requireValue(mounted.transaction, "responsive Vue transaction missing").scene).toEqual(
      narrow,
    );
    mounted.dispose();
  });

  it("rejects an unsupported physical renderer route without producing a partial transaction", () => {
    const unsupported = defineComponent({
      setup: () => () => h("div", "not a terminal primitive"),
    });
    const result = tryMountVue(unsupported, { sessionGeneration: 1n });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ ok: false, error: { redacted: true } });
  });
});
