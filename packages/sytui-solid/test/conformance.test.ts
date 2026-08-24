import { describe, expect, it } from "vitest";
import { tryMountSolid, type SolidRenderContext } from "../src/index.ts";
import {
  canonicalFailure,
  canonicalInputSelection,
  canonicalLifecycle,
  canonicalSessionGeneration,
  canonicalStatefulTheme,
  canonicalTheme,
  canonicalVector,
  canonicalViewport,
} from "../../sytui-react/test/fixtures/canonical-adapter-vector.ts";

function requireMount(result: ReturnType<typeof tryMountSolid>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireValue<Value>(value: Value | null | undefined, label: string): Value {
  if (value === null || value === undefined) throw new Error(label);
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
    live: "off",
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

function statefulComponent(_: unknown, context: SolidRenderContext) {
  const root = context.createElement("view");
  context.setProp(root, "id", 10n);

  const selected = context.createElement("text");
  context.setProp(selected, "id", 11n);
  context.setProp(selected, "text", "selected");
  context.setProp(selected, "style", { recipe: "stateful" });
  context.setProp(selected, "semantics", {
    role: "combobox",
    name: "mode",
    description: "active mode",
    value: "selected",
    state: { checked: null, disabled: false, expanded: true, selected: true },
    live: "polite",
  });
  context.insertNode(root, selected);

  const focused = context.createElement("text");
  context.setProp(focused, "id", 12n);
  context.setProp(focused, "text", "focused");
  context.setProp(focused, "style", { interaction: { focusable: true } });
  context.setProp(focused, "semantics", {
    role: "button",
    name: "apply",
    state: { disabled: false, selected: false },
  });
  context.insertNode(root, focused);
  return root;
}

function multilineInputComponent(_: unknown, context: SolidRenderContext) {
  const input = context.createElement("input");
  context.setProp(input, "id", 14n);
  context.setProp(input, "value", "top\nmiddle\nbottom");
  context.setProp(input, "multiline", true);
  return input;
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
    expect(transaction.cellFrame?.styles).toContainEqual(
      expect.objectContaining({ background: "blue", attributes: ["inverse"] }),
    );
    expect(transaction.interaction).toEqual(canonicalVector.interaction);
    expect(mounted.snapshot).toMatchObject(canonicalLifecycle.active);

    expect(mounted.dispose()).toEqual({ ok: true, value: null });
    expect(mounted.snapshot).toMatchObject(canonicalLifecycle.disposed);
    expect(mounted.snapshot.status).toBe(canonicalLifecycle.disposed.status);
    expect(mounted.snapshot.transaction).toBe(canonicalLifecycle.disposed.transaction);
    expect(mounted.snapshot.error).toBe(canonicalLifecycle.disposed.error);
    expect(mounted.drainLifecycleTrace().at(-1)?.phase).toBe("dispose");
  });

  it("preserves expanded semantics and committed style state across the adapter boundary", () => {
    const mounted = requireMount(
      tryMountSolid(statefulComponent, {
        focusedNodeId: 12n,
        sessionGeneration: canonicalSessionGeneration,
        theme: canonicalStatefulTheme,
        viewport: { columns: 24, rows: 2 },
      }),
    );
    const transaction = requireValue(mounted.transaction, "Solid transaction missing");
    const selected = requireValue(
      transaction.scene.nodes.find((node) => node.id === "11"),
      "selected semantic node missing",
    );
    const focused = requireValue(
      transaction.scene.nodes.find((node) => node.id === "12"),
      "focused style node missing",
    );

    expect(selected.semantics).toMatchObject({
      role: "combobox",
      description: "active mode",
      value: "selected",
      live: "polite",
      state: { checked: null, disabled: false, expanded: true, selected: true },
    });
    expect(selected.style.paint.background).toBe("selection");
    expect(focused.style.interaction.focusable).toBe(true);
    expect(transaction.accessibility.nodes).toContainEqual(
      expect.objectContaining({ role: "combobox", name: "mode", value: "selected" }),
    );
    expect(transaction.cellFrame.styles).toEqual(
      expect.arrayContaining([expect.objectContaining({ background: "blue" })]),
    );
    expect(mounted.dispose()).toEqual({ ok: true, value: null });
  });

  it("forwards multiline input selection and viewport state to the canonical frame", () => {
    const selection = {
      cursor: "top\nmidd".length,
      selectionStart: "top\nmi".length,
      selectionEnd: "top\nmidd".length,
      viewport: { leftColumn: 2, topLine: 1 },
    } as const;
    const mounted = requireMount(
      tryMountSolid(multilineInputComponent, {
        focusedNodeId: 14n,
        inputSelection: selection,
        viewport: { columns: 5, rows: 2 },
      }),
    );
    const transaction = requireValue(mounted.transaction, "Solid transaction missing");
    expect(transaction.scene.nodes.find((node) => node.id === "14")?.props).toMatchObject({
      kind: "input",
      value: "top\nmiddle\nbottom",
      multiline: true,
    });
    expect(transaction.cellFrame.cursor).toMatchObject({
      column: 2,
      row: 0,
      shape: "bar",
      visible: true,
    });
    expect(transaction.cellFrame.spans.map((span) => span.text).join("")).toBe("ddlettom");
    expect(mounted.dispose()).toEqual({ ok: true, value: null });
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
