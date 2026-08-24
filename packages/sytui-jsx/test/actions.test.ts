import { describe, expect, it } from "vitest";
import type { ContractResult, SceneSnapshot } from "@sytui/spec";

import {
  View,
  createActionRegistry,
  jsx,
  projectElement,
  type UIActionContext,
} from "../src/index.ts";

function requireScene(result: ContractResult<SceneSnapshot>): SceneSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireButton(scene: SceneSnapshot): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.props.kind === "view");
  if (node === undefined) throw new Error("projected button node is missing");
  return node;
}

function actionScene(
  bindings: readonly {
    readonly commandId: string;
    readonly keyboardRoutes?: readonly { readonly keys: readonly string[] }[];
    readonly pointerRoutes?: readonly {
      readonly gesture: "activate" | "context" | "drag" | "scroll";
      readonly button?: "auxiliary" | "primary" | "secondary" | null;
    }[];
  }[],
): SceneSnapshot {
  return requireScene(
    projectElement(jsx(View, { id: "action", bindings }), {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 20, rows: 4 },
    }),
  );
}

describe("SyTUI action registry", () => {
  it("resolves keyboard and pointer routes to one registered handler", async () => {
    const scene = requireScene(
      projectElement(
        jsx(View, {
          id: "save",
          semantics: { role: "button", name: "Save" },
          bindings: [
            {
              commandId: "document.save",
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ gesture: "activate", button: "primary" }],
            },
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    expect(
      registry.register("document.save", (context) => {
        calls.push(context);
      }),
    ).toMatchObject({ ok: true });

    await registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" });
    await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "activate",
      button: "primary",
    });

    expect(calls.map((call) => call.inputRoute)).toEqual(["keyboard", "pointer"]);
    expect(calls.map((call) => call.commandId)).toEqual(["document.save", "document.save"]);
  });

  it("fails closed when a binding has no registered handler", async () => {
    const scene = requireScene(
      projectElement(
        jsx(View, {
          id: "save",
          bindings: [{ commandId: "document.save" }],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const node = requireButton(scene);
    const result = await createActionRegistry().dispatch(scene, node.id, {
      kind: "programmatic",
      commandId: "document.save",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "action-handler-missing" } });
  });

  it("matches core key aliases for Enter and arrows", async () => {
    const scene = actionScene([
      {
        commandId: "navigation.next",
        keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["Enter"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("navigation.next", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, { kind: "keyboard", key: "down" });
    await registry.dispatch(scene, node.id, { kind: "keyboard", key: "enter" });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.sequence).toEqual([{ key: "down", modifiers: [] }]);
    expect(calls[1]?.sequence).toEqual([{ key: "enter", modifiers: [] }]);
  });

  it("normalizes control and shift modifiers before matching", async () => {
    const scene = actionScene([
      {
        commandId: "navigation.jump",
        keyboardRoutes: [{ keys: ["Ctrl+Shift+ArrowDown"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("navigation.jump", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      key: "down",
      modifiers: ["shift", "control"],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.sequence).toEqual([{ key: "down", modifiers: ["control", "shift"] }]);
  });

  it("matches bounded composite key sequences", async () => {
    const scene = actionScene([
      {
        commandId: "palette.open",
        keyboardRoutes: [{ keys: ["Control+K", "P"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("palette.open", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      sequence: [{ key: "k", modifiers: ["control"] }, { key: "p" }],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.sequence).toEqual([
      { key: "k", modifiers: ["control"] },
      { key: "p", modifiers: [] },
    ]);
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "keyboard",
        sequence: [{ key: "k", modifiers: ["control"] }],
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
  });

  it("keeps direct and terminal-shaped key dispatch equivalent", async () => {
    const scene = actionScene([
      {
        commandId: "document.save",
        keyboardRoutes: [{ keys: ["Ctrl+S"] }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("document.save", (context) => {
      calls.push(context);
    });

    const direct = await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      key: "Ctrl+S",
    });
    const terminal = await registry.dispatch(scene, node.id, {
      kind: "keyboard",
      key: "s",
      modifiers: ["control"],
    });

    expect(direct).toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    expect(terminal).toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    expect(calls).toHaveLength(2);
  });

  it("matches pointer routes by gesture and button", async () => {
    const scene = actionScene([
      {
        commandId: "menu.open",
        pointerRoutes: [
          { gesture: "context", button: "secondary" },
          { gesture: "activate", button: null },
        ],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("menu.open", (context) => {
      calls.push(context);
    });

    await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "context",
      button: "secondary",
    });
    await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "activate",
      button: "auxiliary",
    });

    expect(calls.map((call) => [call.gesture, call.button])).toEqual([
      ["context", "secondary"],
      ["activate", "auxiliary"],
    ]);
  });

  it("preserves bounded pointer metadata for controller adapters", async () => {
    const scene = actionScene([
      {
        commandId: "list.scroll",
        pointerRoutes: [{ gesture: "scroll", button: null }],
      },
    ]);
    const node = requireButton(scene);
    let received: UIActionContext | undefined;
    const registry = createActionRegistry();
    registry.register("list.scroll", (context) => {
      received = context;
    });

    const result = await registry.dispatch(scene, node.id, {
      kind: "pointer",
      gesture: "scroll",
      button: null,
      pointer: {
        phase: "wheel",
        x: 4,
        y: 2,
        dx: 0,
        dy: -3,
        deltaColumn: 0,
        deltaRow: -3,
        axis: "vertical",
        modifiers: [],
        wheel: {
          axis: "vertical",
          direction: "up",
          delta: -3,
          deltaColumn: 0,
          deltaRow: -3,
        },
      },
    });

    expect(result).toMatchObject({ ok: true });
    expect(received?.pointer?.wheel).toEqual({
      axis: "vertical",
      direction: "up",
      delta: -3,
      deltaColumn: 0,
      deltaRow: -3,
    });
    expect(received?.pointer?.dy).toBe(-3);
  });

  it("keeps explicit empty keyboard routes pointer-only", async () => {
    const scene = actionScene([
      {
        commandId: "document.scroll",
        keyboardRoutes: [],
        pointerRoutes: [{ gesture: "scroll", button: null }],
      },
    ]);
    const node = requireButton(scene);
    const calls: UIActionContext[] = [];
    const registry = createActionRegistry();
    registry.register("document.scroll", (context) => {
      calls.push(context);
    });

    expect(node.bindings).toEqual([
      expect.objectContaining({
        commandId: "document.scroll",
        keyboardRoutes: [],
        pointerRoutes: [{ gesture: "scroll", button: null }],
      }),
    ]);
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "scroll",
        button: null,
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(calls).toHaveLength(1);
  });

  it("keeps Enter as the default only when keyboard routes are omitted", () => {
    const scene = actionScene([{ commandId: "document.focus" }]);
    const node = requireButton(scene);
    expect(node.bindings).toEqual([
      expect.objectContaining({
        commandId: "document.focus",
        keyboardRoutes: [{ keys: ["Enter"] }],
      }),
    ]);
  });
});
