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
});
