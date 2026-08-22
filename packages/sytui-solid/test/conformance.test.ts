import { describe, expect, it } from "vitest";
import { tryMountSolid, type SolidRenderContext } from "../src/index.ts";
import {
  canonicalFailure,
  canonicalInputSelection,
  canonicalLifecycle,
  canonicalSessionGeneration,
  canonicalTheme,
  canonicalVector,
  canonicalViewport,
} from "../../sytui-react/test/fixtures/canonical-adapter-vector.ts";

function requireMount(result: ReturnType<typeof tryMountSolid>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireValue<Value>(value: Value | null, label: string): Value {
  if (value === null) throw new Error(label);
  return value;
}

function requireFailure(result: ReturnType<typeof tryMountSolid>) {
  if (result.ok) throw new Error("expected an adapter failure");
  return result.error;
}

function conformanceComponent(_: unknown, context: SolidRenderContext) {
  const root = context.createElement("view");
  context.setProp(root, "id", 1n);
  context.setProp(root, "label", "");

  const divider = context.createElement("text");
  context.setProp(divider, "id", 2n);
  context.setProp(divider, "text", "────");
  context.setProp(divider, "glyph", "horizontal");
  context.setProp(divider, "semantics", {
    role: "status",
    name: "divider",
    state: { disabled: false, selected: false },
  });
  context.setProp(divider, "bindings", [{ commandId: "conformance.activate", title: "activate" }]);
  context.insertNode(root, divider);

  const input = context.createElement("input");
  context.setProp(input, "id", 3n);
  context.setProp(input, "value", "a界b");
  context.setProp(input, "semantics", {
    role: "textbox",
    name: "editor",
    state: { disabled: false, selected: false },
  });
  context.insertNode(root, input);
  return root;
}

describe("SyTUI Solid adapter conformance vector", () => {
  it("forwards theme, input, semantic, frame, and interaction options to core", () => {
    const mounted = requireMount(
      tryMountSolid(conformanceComponent, {
        focusedNodeId: 3n,
        inputSelection: canonicalInputSelection,
        sessionGeneration: canonicalSessionGeneration,
        theme: canonicalTheme,
        viewport: canonicalViewport,
      }),
    );
    const transaction = requireValue(mounted.transaction, "Solid transaction missing");

    expect(transaction.scene).toEqual(canonicalVector.scene);
    expect(transaction.accessibility).toEqual(canonicalVector.accessibility);
    expect(transaction.cellFrame).toEqual(canonicalVector.cellFrame);
    expect(transaction.interaction).toEqual(canonicalVector.interaction);
    expect(mounted.snapshot).toMatchObject(canonicalLifecycle.active);

    expect(mounted.dispose()).toEqual({ ok: true, value: null });
    expect(mounted.snapshot).toMatchObject(canonicalLifecycle.disposed);
    expect(mounted.snapshot.status).toBe(canonicalLifecycle.disposed.status);
    expect(mounted.snapshot.transaction).toBe(canonicalLifecycle.disposed.transaction);
    expect(mounted.snapshot.error).toBe(canonicalLifecycle.disposed.error);
    expect(mounted.drainLifecycleTrace().at(-1)?.phase).toBe("dispose");
  });

  it("publishes complete redacted failure fields for unsupported host input", () => {
    const result = tryMountSolid((_, context) => context.createElement("div"), {
      sessionGeneration: canonicalSessionGeneration,
      viewport: canonicalViewport,
    });
    const error = requireFailure(result);
    expect(error.redacted).toBe(canonicalFailure.redacted);
    expect(error.operation.length).toBeGreaterThan(0);
    expect(error.expected.length).toBeGreaterThan(0);
    expect(error.received.length).toBeGreaterThan(0);
    expect(error.remedy.length).toBeGreaterThan(0);
    expect(error.cause).toMatchObject({ redacted: canonicalFailure.causeRedacted });
  });
});
