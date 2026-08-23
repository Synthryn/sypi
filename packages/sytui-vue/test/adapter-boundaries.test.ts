import { defineComponent, h, onMounted, onUnmounted, ref, type Ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import { Input, Text, View, jsx } from "@sytui/jsx";
import { deriveSceneArtifacts, projectElement, tryMountVue } from "../src/index.ts";

type TestResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false }>;

interface RetainedHostState {
  readonly callbacks: ReadonlyMap<string, unknown>;
  readonly children: readonly unknown[];
}

function requireResult<Value>(result: TestResult<Value>): Value {
  if (!result.ok) throw new Error("expected a successful result");
  return result.value;
}

function projectionFailureComponent(invalid: Ref<boolean>, cleanup: () => void) {
  return defineComponent(() => {
    onUnmounted(cleanup);
    return () =>
      h("text", {
        id: 1n,
        text: "stable",
        semantics: {
          role: invalid.value ? "unsupported" : "status",
          name: "status",
          state: { disabled: false, selected: false },
        },
      });
  });
}

function renderFailureComponent(invalid: Ref<boolean>) {
  return defineComponent(() => () => {
    if (invalid.value) throw new Error("render failed");
    return h("text", { id: 1n, text: "stable" });
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRetainedHostState(value: unknown): value is RetainedHostState {
  return isRecord(value) && value.callbacks instanceof Map && Array.isArray(value.children);
}

function requireRetainedHostState(value: unknown): RetainedHostState {
  if (!isRetainedHostState(value)) throw new Error("retained host state missing");
  return value;
}

describe("SyTUI Vue adapter boundaries", () => {
  it("rejects a non-callable scene projector at the mount boundary", () => {
    const component = defineComponent(() => () => h("text", { id: 1n, text: "stable" }));
    const result: unknown = Reflect.apply(tryMountVue, null, [component, { projectScene: 1 }]);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "vue-adapter-invalid-input",
        operation: "vue.mount.options",
        redacted: true,
      },
    });
  });

  it("redacts sensitive text from accessibility output", () => {
    const projected = requireResult(
      projectElement(
        jsx(Input, {
          id: 1n,
          value: "secret-value",
          semantics: {
            role: "textbox",
            name: "secret input",
            sensitive: true,
            state: { disabled: false, selected: false },
          },
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 80, rows: 24 },
        },
      ),
    );
    const artifacts = requireResult(
      deriveSceneArtifacts(projected, {
        focusedNodeId: null,
        viewport: { columns: 80, rows: 24 },
      }),
    );
    expect(JSON.stringify(artifacts.accessibility)).not.toContain("secret-value");
  });

  it("projects a semantic child through a non-semantic wrapper", () => {
    const projected = requireResult(
      projectElement(
        jsx(View, {
          id: 1n,
          children: jsx(Text, {
            id: 2n,
            text: "status",
            semantics: {
              role: "status",
              name: "status",
              state: { disabled: false, selected: false },
            },
          }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 80, rows: 24 },
        },
      ),
    );
    const artifacts = requireResult(
      deriveSceneArtifacts(projected, {
        focusedNodeId: null,
        viewport: { columns: 80, rows: 24 },
      }),
    );
    expect(artifacts.accessibility.nodes[0]?.parentId).toBeNull();
  });

  it("retains the last transaction when an update cannot project", async () => {
    const invalid = ref(false);
    let cleaned = false;
    const component = projectionFailureComponent(invalid, () => {
      cleaned = true;
    });
    const mounted = requireResult(tryMountVue(component));
    const committed = mounted.transaction;
    invalid.value = true;
    expect((await mounted.flush()).ok).toBe(false);
    expect(mounted.snapshot).toMatchObject({
      status: "failed",
      revision: 1n,
      transaction: committed,
    });
    mounted.dispose();
    expect(cleaned).toBe(true);
  });

  it("cleans the Vue app when the initial projection fails", () => {
    let cleanupCount = 0;
    const component = defineComponent(() => {
      onUnmounted(() => {
        cleanupCount += 1;
      });
      return () => h("text", { id: 1n, text: "stable" });
    });
    const result = tryMountVue(component, {
      projectScene: () => {
        throw new Error("projection failed");
      },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "vue-adapter-project-failed", redacted: true },
    });
    expect(cleanupCount).toBe(1);
  });

  it("clears retained host state when the initial projection fails", () => {
    let retained: RetainedHostState | null = null;
    const component = defineComponent(() => {
      const hostRef = ref<unknown>(null);
      onMounted(() => {
        retained = requireRetainedHostState(hostRef.value);
      });
      return () =>
        h("text", {
          id: 1n,
          ref: hostRef,
          text: "stable",
          onActivate: () => undefined,
        });
    });
    const result = tryMountVue(component, {
      projectScene: () => {
        throw new Error("projection failed");
      },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "vue-adapter-project-failed", redacted: true },
    });
    const state = requireRetainedHostState(retained);
    expect(state.callbacks).toEqual(new Map());
    expect(state.children).toEqual([]);
  });

  it("cleans an initial mount that fails in a lifecycle hook", () => {
    vi.useFakeTimers();
    let cleanupCount = 0;
    let timerFired = false;
    const component = defineComponent(() => {
      const timer = setTimeout(() => {
        timerFired = true;
      }, 1);
      onUnmounted(() => {
        cleanupCount += 1;
        clearTimeout(timer);
      });
      onMounted(() => {
        throw new Error("mounted hook failed");
      });
      return () => h("text", { id: 1n, text: "stable" });
    });

    try {
      const result = tryMountVue(component);

      expect(result).toMatchObject({
        ok: false,
        error: { code: "vue-adapter-render-failed", operation: "vue.error", redacted: true },
      });
      vi.runAllTimers();
      expect(cleanupCount).toBe(1);
      expect(timerFired).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes Vue render errors without discarding the last transaction", async () => {
    const invalid = ref(false);
    const component = renderFailureComponent(invalid);
    const mounted = requireResult(tryMountVue(component));
    const committed = mounted.transaction;
    invalid.value = true;
    expect((await mounted.flush()).ok).toBe(false);
    expect(mounted.snapshot).toMatchObject({
      status: "failed",
      revision: 1n,
      transaction: committed,
    });
    mounted.dispose();
  });
});
