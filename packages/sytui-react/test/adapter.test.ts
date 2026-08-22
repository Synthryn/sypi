import {
  createElement,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { describe, expect, it } from "vitest";
import { CommandRegistry, FocusManager, renderScene, type CommandContext } from "@sytui/core";
import { createActionRegistry } from "@sytui/jsx";
import { tryMountVue } from "@sytui/vue";
import {
  reactPrimitive,
  tryMountReact,
  type ReactAdapterResult,
  type ReactPrimitiveHandle,
  type ReactProjectionContext,
} from "../src/index.ts";
import {
  equalityProjector,
  nativeShell,
  projectNative,
  reactShell,
  type EqualityProjection,
  vueShell,
} from "./fixtures/equality-corpus.ts";

const wideContext = {
  sessionGeneration: 7n,
  revision: 1n,
  baseRevision: null,
  viewport: { columns: 80, rows: 24 },
  styleEnvironment: {},
  focusedNodeId: 2n,
} as const;

function requireResult<Value>(result: ReactAdapterResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireValue<Value>(value: Value | null | undefined, label: string): Value {
  if (value === null || value === undefined) throw new Error(label);
  return value;
}

function requireStructuralResult<Value>(
  result: Readonly<{ readonly ok: boolean; readonly value?: Value }>,
): Value {
  if (!result.ok || result.value === undefined) throw new Error("expected a successful result");
  return result.value;
}

function requireRenderResult(result: ReturnType<typeof renderScene>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function commandContext(
  focusedNodeId: bigint | null,
  inputRoute: CommandContext["inputRoute"],
): CommandContext {
  return { focusedNodeId, modalScopeId: null, selectedNodeIds: [], inputRoute };
}

describe("SyTUI React experiment", () => {
  it("matches native scenes, commands, focus, portals, accessibility, and CellFrames", () => {
    const native = projectNative(nativeShell("wide", "sidebar"), wideContext);
    const mounted = requireResult(
      tryMountReact(reactShell("wide", "sidebar"), {
        project: equalityProjector,
        sessionGeneration: 7n,
        viewport: wideContext.viewport,
        focusedNodeId: 2n,
      }),
    );
    const transaction = requireValue(mounted.transaction, "React transaction missing");
    const vue = requireStructuralResult(
      tryMountVue(vueShell("wide", "sidebar"), {
        sessionGeneration: 7n,
        viewport: wideContext.viewport,
        focusedNodeId: 2n,
      }),
    );
    const vueTransaction = requireValue(vue.transaction, "Vue transaction missing");

    expect(transaction.projected.normalized.canonicalJson).toBe(native.normalized.canonicalJson);
    expect(transaction.projected.scene).toEqual(native.scene);
    expect(transaction.projected.accessibility).toEqual(native.accessibility);
    expect(transaction.projected.cellFrame).toEqual(native.cellFrame);
    expect(transaction.projected.scene).toEqual(vueTransaction.scene);
    expect(transaction.projected.accessibility).toEqual(vueTransaction.accessibility);
    expect(transaction.projected.cellFrame).toEqual(vueTransaction.cellFrame);

    const commandNode = requireValue(
      transaction.projected.scene.nodes.find((node) => node.id === "2"),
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
    expect(transaction.projected.accessibility.focusedNodeId).toBe("2");
    expect(
      transaction.projected.scene.nodes.find((node) => node.kind === "Portal")?.portalTarget,
    ).not.toBeNull();
    expect(transaction.projected.cellFrame.cells).toHaveLength(80 * 24);

    expect(mounted.dispose()).toEqual({ ok: true, value: null });
    vue.dispose();
  });

  it("uses the canonical renderer when no custom projector is supplied", () => {
    const mounted = requireResult(
      tryMountReact(reactShell("canonical", "sidebar"), {
        sessionGeneration: 3n,
        viewport: { columns: 80, rows: 24 },
        focusedNodeId: 2n,
      }),
    );
    const transaction = requireValue(mounted.transaction, "React transaction missing");
    const scene = requireValue(transaction.scene, "React canonical scene missing");
    const canonical = renderScene(scene, {
      viewport: { columns: 80, rows: 24 },
      focusedNodeId: 2n,
    });
    const canonicalValue = requireRenderResult(canonical);
    expect(transaction.accessibility).toEqual(canonicalValue.accessibility);
    expect(transaction.cellFrame).toEqual(canonicalValue.frame);
    expect(transaction.interaction).toEqual({
      bindings: canonicalValue.bindings,
      commandTargets: canonicalValue.commandTargets,
      focusOrder: canonicalValue.focusOrder,
      focusScopes: canonicalValue.focusScopes,
      hitRegions: canonicalValue.hitRegions,
      parents: canonicalValue.parents,
      targets: canonicalValue.targets,
    });
    mounted.dispose();
  });

  it("routes React bindings through the canonical keyboard and pointer actions", async () => {
    const mounted = requireResult(
      tryMountReact(reactShell("actions", "sidebar"), { project: equalityProjector }),
    );
    const transaction = requireValue(mounted.transaction, "React transaction missing");
    const node = requireValue(
      transaction.projected.scene.nodes.find((candidate) => candidate.id === "2"),
      "action node missing",
    );
    const binding = requireValue(node.bindings[0], "action binding missing");
    const routes: string[] = [];
    const registry = createActionRegistry();
    expect(
      registry.register(binding.commandId, ({ inputRoute }) => {
        routes.push(inputRoute);
      }),
    ).toMatchObject({ ok: true });

    await expect(
      registry.dispatch(transaction.projected.scene, node.id, {
        kind: "keyboard",
        key: "Enter",
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { nodeId: "2", commandId: binding.commandId, inputRoute: "keyboard" },
    });
    await expect(
      registry.dispatch(transaction.projected.scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { nodeId: "2", commandId: binding.commandId, inputRoute: "pointer" },
    });
    expect(routes).toEqual(["keyboard", "pointer"]);
    mounted.dispose();
  });

  it("keeps hooks, context, refs, updates, and cleanup inside the adapter", () => {
    const lifecycle: string[] = [];
    const LabelContext = createContext("missing");
    let updateValue: Dispatch<SetStateAction<string>> | null = null;
    let publicHandle: ReactPrimitiveHandle | null = null;

    function Child() {
      const label = useContext(LabelContext);
      const [value, setValue] = useState("first");
      updateValue = setValue;
      useLayoutEffect(() => {
        lifecycle.push(`layout:${value}`);
        return () => {
          lifecycle.push(`layout-cleanup:${value}`);
        };
      }, [value]);
      useEffect(() => {
        lifecycle.push(`effect:${value}`);
        return () => {
          lifecycle.push(`effect-cleanup:${value}`);
        };
      }, [value]);
      return reactPrimitive("text", {
        id: 20n,
        text: `${label}:${value}`,
        ref: (handle: ReactPrimitiveHandle | null) => {
          publicHandle = handle;
        },
      });
    }

    function Root() {
      return reactPrimitive(
        "view",
        { id: 19n },
        createElement(LabelContext.Provider, { value: "provided" }, createElement(Child)),
      );
    }

    const mounted = requireResult(
      tryMountReact<EqualityProjection>(createElement(Root), {
        project: equalityProjector,
        sessionGeneration: 2n,
        viewport: { columns: 80, rows: 24 },
      }),
    );
    expect(
      mounted.transaction?.projected.scene.nodes.find((node) => node.id === "20")?.props,
    ).toMatchObject({
      kind: "text",
      text: "provided:first",
    });
    expect(publicHandle).toEqual({ kind: "text", id: "20" });

    const update = requireValue<Dispatch<SetStateAction<string>>>(
      updateValue,
      "React state setter missing",
    );
    const flushed = mounted.flushSync(() => update("second"));
    expect(flushed).toMatchObject({ ok: true, value: { revision: 2n } });
    expect(
      mounted.transaction?.projected.scene.nodes.find((node) => node.id === "20")?.props,
    ).toMatchObject({
      text: "provided:second",
    });
    expect(lifecycle).toEqual([
      "layout:first",
      "effect:first",
      "layout-cleanup:first",
      "layout:second",
      "effect-cleanup:first",
      "effect:second",
    ]);

    expect(mounted.dispose()).toEqual({ ok: true, value: null });
    expect(lifecycle).toEqual([
      "layout:first",
      "effect:first",
      "layout-cleanup:first",
      "layout:second",
      "effect-cleanup:first",
      "effect:second",
      "layout-cleanup:second",
      "effect-cleanup:second",
    ]);
    expect(mounted.drainLifecycleTrace().map((entry) => entry.phase)).toEqual([
      "commit",
      "mount",
      "commit",
      "dispose",
    ]);
  });

  it("matches native responsive alternatives at narrow and wide viewports", () => {
    const wide = projectNative(nativeShell("wide", "sidebar"), wideContext);
    const narrowContext = {
      ...wideContext,
      viewport: { columns: 20, rows: 10 },
    };
    const narrow = projectNative(nativeShell("narrow", "sidebar"), narrowContext);
    const mounted = requireResult(
      tryMountReact(reactShell("narrow", "sidebar"), {
        project: equalityProjector,
        sessionGeneration: 7n,
        viewport: narrowContext.viewport,
      }),
    );

    expect(wide.scene.nodes.find((node) => node.id === "1")?.props).toMatchObject({
      label: "sidebar",
    });
    expect(narrow.scene.nodes.find((node) => node.id === "1")?.props).toMatchObject({
      label: "drawer",
    });
    expect(mounted.transaction?.projected.scene).toEqual(narrow.scene);
    mounted.dispose();
  });

  it("reprojects the mounted tree when viewport and focus change", () => {
    const mounted = requireResult(
      tryMountReact(reactShell("stable", "sidebar"), {
        project: equalityProjector,
        sessionGeneration: 7n,
        viewport: { columns: 80, rows: 24 },
        focusedNodeId: 2n,
      }),
    );
    const initialRevision = mounted.snapshot.revision;
    const updated = mounted.updateContext({
      viewport: { columns: 20, rows: 10 },
      focusedNodeId: 2n,
    });

    expect(updated).toMatchObject({ ok: true, value: { revision: initialRevision + 1n } });
    expect(
      mounted.snapshot.transaction?.projected.scene.nodes.find((node) => node.id === "1")?.props,
    ).toMatchObject({ label: "drawer" });
    expect(mounted.snapshot.transaction?.projected.accessibility.focusedNodeId).toBe("2");
    expect(mounted.updateContext({ focusedNodeId: null })).toMatchObject({
      ok: true,
      value: { revision: initialRevision + 2n },
    });
    expect(mounted.snapshot.transaction?.projected.accessibility.focusedNodeId).toBeNull();
    mounted.dispose();
  });

  it("carries the typed style environment through mount and context updates", () => {
    const contexts: ReactProjectionContext[] = [];
    const mounted = requireResult(
      tryMountReact(reactShell("styled", "sidebar"), {
        project: (element, context) => {
          contexts.push(context);
          return equalityProjector(element, context);
        },
        styleEnvironment: {
          colorScheme: "light",
          colorDepth: "ansi256",
          mouse: true,
          reducedMotion: true,
          ascii: true,
        },
      }),
    );

    expect(contexts[0]?.styleEnvironment).toEqual({
      colorScheme: "light",
      colorDepth: "ansi256",
      mouse: true,
      reducedMotion: true,
      ascii: true,
    });
    expect(
      mounted.updateContext({ styleEnvironment: { colorScheme: "dark", noColor: true } }),
    ).toMatchObject({ ok: true, value: { revision: 2n } });
    expect(contexts.at(-1)?.styleEnvironment).toEqual({
      colorScheme: "dark",
      noColor: true,
    });
    mounted.dispose();
  });

  it("returns a typed error for invalid live context updates", () => {
    const mounted = requireResult(
      tryMountReact(reactShell("stable", "sidebar"), { project: equalityProjector }),
    );

    expect(mounted.updateContext({ viewport: { columns: -1, rows: 24 } })).toMatchObject({
      ok: false,
      error: { code: "react-adapter-invalid-input" },
    });
    expect(mounted.snapshot.status).toBe("active");
    mounted.dispose();
  });
});
