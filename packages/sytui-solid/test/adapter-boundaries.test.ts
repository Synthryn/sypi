import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { Input, jsx } from "@sytui/jsx";
import { deriveSceneArtifacts, projectElement, tryMountSolid } from "../src/index.ts";

describe("SyTUI Solid adapter boundaries", () => {
  it("keeps input, pointer, and keyboard semantics in the projected contract", () => {
    const projected = projectElement(
      jsx(Input, {
        id: 1n,
        value: "typed",
        semantics: {
          role: "textbox",
          name: "input",
          state: { disabled: false, selected: false },
        },
        bindings: [
          {
            commandId: "input.submit",
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 80, rows: 24 },
      },
    );
    expect(projected.ok).toBe(true);
    if (!projected.ok) return;
    const artifacts = deriveSceneArtifacts(projected.value, {
      focusedNodeId: 1n,
      viewport: { columns: 80, rows: 24 },
    });
    expect(artifacts).toMatchObject({ ok: true, value: { accessibility: { focusedNodeId: "1" } } });
  });

  it("bounds repeated updates to one complete transaction per flush", async () => {
    const [value, setValue] = createSignal("one");
    const mountedResult = tryMountSolid((_, context) => {
      const node = context.createElement("text");
      context.setProp(node, "id", 1n);
      context.effect(() => {
        context.setProp(node, "text", value());
        return value();
      });
      return node;
    });
    if (!mountedResult.ok) throw new Error("mount failed");
    for (const next of ["two", "three", "four", "five"]) setValue(next);
    const flushed = await mountedResult.value.flush();
    expect(flushed).toMatchObject({ ok: true, value: { scene: { revision: "2" } } });
    expect(
      mountedResult.value.transaction?.scene.nodes.find((node) => node.id === "1")?.props,
    ).toMatchObject({
      text: "five",
    });
    mountedResult.value.dispose();
  });
});
