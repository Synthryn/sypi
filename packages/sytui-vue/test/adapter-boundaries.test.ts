import { defineComponent, h, onUnmounted, ref, type Ref } from "vue";
import { describe, expect, it } from "vitest";
import { Input, Text, View, jsx } from "@sytui/jsx";
import { deriveSceneArtifacts, projectElement, tryMountVue } from "../src/index.ts";

type TestResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false }>;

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

describe("SyTUI Vue adapter boundaries", () => {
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
