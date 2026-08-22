import { defineComponent, h } from "vue";
import { describe, expect, it } from "vitest";
import { tryMountVue } from "../src/index.ts";
import {
  canonicalFailure,
  canonicalInputSelection,
  canonicalLifecycle,
  canonicalSessionGeneration,
  canonicalTheme,
  canonicalVector,
  canonicalViewport,
} from "../../sytui-react/test/fixtures/canonical-adapter-vector.ts";

function requireMount(result: ReturnType<typeof tryMountVue>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireValue<Value>(value: Value | null, label: string): Value {
  if (value === null) throw new Error(label);
  return value;
}

function requireFailure(result: ReturnType<typeof tryMountVue>) {
  if (result.ok) throw new Error("expected an adapter failure");
  return result.error;
}

const ConformanceComponent = defineComponent({
  name: "ConformanceComponent",
  setup() {
    return () =>
      h("view", { id: 1n, label: "" }, [
        h("text", {
          id: 2n,
          text: "────",
          glyph: "horizontal",
          semantics: {
            role: "status",
            name: "divider",
            state: { disabled: false, selected: false },
          },
          bindings: [{ commandId: "conformance.activate", title: "activate" }],
        }),
        h("input", {
          id: 3n,
          value: "a界b",
          semantics: {
            role: "textbox",
            name: "editor",
            state: { disabled: false, selected: false },
          },
        }),
      ]);
  },
});

describe("SyTUI Vue adapter conformance vector", () => {
  it("forwards theme, input, semantic, frame, and interaction options to core", () => {
    const mounted = requireMount(
      tryMountVue(ConformanceComponent, {
        focusedNodeId: 3n,
        inputSelection: canonicalInputSelection,
        sessionGeneration: canonicalSessionGeneration,
        theme: canonicalTheme,
        viewport: canonicalViewport,
      }),
    );
    const transaction = requireValue(mounted.transaction, "Vue transaction missing");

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
    const UnsupportedComponent = defineComponent({
      setup: () => () => h("div", "unsupported"),
    });
    const result = tryMountVue(UnsupportedComponent, {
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
