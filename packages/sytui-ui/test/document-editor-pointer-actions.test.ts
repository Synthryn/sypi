import { describe, expect, it } from "vitest";

import { DocumentEditorController, DocumentEditorInputController } from "@sytui/controllers";
import { createActionRegistry, projectElement } from "@sytui/jsx";
import type { ContractResult, SceneSnapshot } from "@sytui/spec";
import { DocumentEditor } from "../src/index.ts";

function requireScene(result: ContractResult<SceneSnapshot>): SceneSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireInputNode(scene: SceneSnapshot): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.props.kind === "input");
  if (node === undefined) throw new Error("document editor input node is missing");
  return node;
}

function requireScrollBinding(
  node: SceneSnapshot["nodes"][number],
): SceneSnapshot["nodes"][number]["bindings"][number] {
  const binding = node.bindings.find(
    (candidate) => candidate.commandId === "document-editor.scroll",
  );
  if (binding === undefined) throw new Error("document editor scroll binding is missing");
  return binding;
}

describe("@sytui/ui document editor pointer actions", () => {
  it("keeps attached-editor scrolling pointer-only after scene projection", async () => {
    const controller = new DocumentEditorInputController(
      new DocumentEditorController("alpha\nbeta\ngamma"),
    );
    const scene = requireScene(
      projectElement(DocumentEditor({ controller }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 80, rows: 24 },
      }),
    );
    const node = requireInputNode(scene);
    const scroll = requireScrollBinding(node);

    expect(scroll.keyboardRoutes).toEqual([]);
    expect(scroll.pointerRoutes).toEqual([{ gesture: "scroll", button: null }]);

    const calls: string[] = [];
    const registry = createActionRegistry();
    registry.register("document-editor.scroll", () => {
      calls.push("scroll");
    });
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "ArrowDown" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "scroll",
        button: null,
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(calls).toEqual(["scroll"]);
  });
});
