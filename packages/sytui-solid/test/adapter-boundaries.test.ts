import { createSignal, onCleanup } from "solid-js";
import { describe, expect, it } from "vitest";
import { Input, jsx } from "@sytui/jsx";
import {
  createSolidHostRenderer,
  deriveSceneArtifacts,
  projectElement,
  tryMountSolid,
  type SolidHostElement,
} from "../src/index.ts";

function requireProjectedValue(result: ReturnType<typeof projectElement>) {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function requireMountedValue(result: ReturnType<typeof tryMountSolid>) {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function throwIfInvalid(invalid: () => boolean): void {
  if (invalid()) throw new Error("sensitive-render-detail");
}

function invalidComponent(): never {
  throw new Error("component should not mount");
}

describe("SyTUI Solid adapter boundaries", () => {
  it("rejects a non-callable scene projector at the mount boundary", () => {
    const result: unknown = Reflect.apply(tryMountSolid, null, [
      invalidComponent,
      { projectScene: 1 },
    ]);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "solid-adapter-invalid-input",
        operation: "solid.mount.options",
        redacted: true,
      },
    });
  });

  it("rejects host tree cycles without detaching the existing tree", () => {
    const host = createSolidHostRenderer(() => undefined);
    const root = host.createRoot();
    const parent = host.createRoot();
    const child = host.createRoot();
    host.renderer.insertNode(root, parent);
    host.renderer.insertNode(parent, child);
    expect(() => host.renderer.insertNode(child, parent)).toThrow(
      "insert would create a host tree cycle",
    );
    expect(parent.parent).toBe(root);
    expect(child.parent).toBe(parent);
  });

  it("rejects over-depth subtree joins before mutating either tree", () => {
    const host = createSolidHostRenderer(() => undefined);
    const root = host.createRoot();
    const upper = host.createRoot();
    let upperLeaf = upper;
    host.renderer.insertNode(root, upper);
    for (let depth = 1; depth < 20; depth += 1) {
      const child = host.createRoot();
      host.renderer.insertNode(upperLeaf, child);
      upperLeaf = child;
    }
    const lower = host.createRoot();
    let lowerLeaf = lower;
    for (let depth = 1; depth < 20; depth += 1) {
      const child = host.createRoot();
      host.renderer.insertNode(lowerLeaf, child);
      lowerLeaf = child;
    }

    expect(() => host.renderer.insertNode(upperLeaf, lower)).toThrow(
      "host tree depth exceeds the adapter limit",
    );
    expect(upperLeaf.children).toEqual([]);
    expect(lower.parent).toBeNull();
    expect(lowerLeaf.parent).not.toBeNull();
  });

  it("rejects unbounded host element and property names", () => {
    const host = createSolidHostRenderer(() => undefined);
    expect(() => host.renderer.createElement("x".repeat(257))).toThrow(
      "element type is outside the supported length",
    );
    const node = host.renderer.createElement("text");
    expect(() => host.renderer.setProp(node, "x".repeat(257), "value")).toThrow(
      "property name is outside the supported length",
    );
  });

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
    const projectedValue = requireProjectedValue(projected);
    expect(projectedValue.nodes[0]?.bindings[0]).toMatchObject({
      commandId: "input.submit",
      disabled: false,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    });
    const artifacts = deriveSceneArtifacts(projectedValue, {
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
    const mounted = requireMountedValue(mountedResult);
    for (const next of ["two", "three", "four", "five"]) setValue(next);
    const flushed = await mounted.flush();
    expect(flushed).toMatchObject({ ok: true, value: { scene: { revision: "2" } } });
    expect(mounted.transaction?.scene.nodes.find((node) => node.id === "1")?.props).toMatchObject({
      text: "five",
    });
    mounted.dispose();
  });

  it("runs cleanup and clears retained host state when the initial projection fails", () => {
    let cleanupCount = 0;
    const retained: SolidHostElement[] = [];
    const mounted = tryMountSolid((_, context) => {
      const node = context.createElement("div");
      context.setProp(node, "onActivate", () => undefined);
      onCleanup(() => {
        cleanupCount += 1;
      });
      retained.push(node);
      return node;
    });
    expect(mounted).toMatchObject({
      ok: false,
      error: { code: "solid-adapter-project-failed", redacted: true },
    });
    expect(cleanupCount).toBe(1);
    expect(retained[0]?.callbacks.size).toBe(0);
  });

  it("cleans the reactive root when the initial projection fails", () => {
    let cleanupCount = 0;
    const result = tryMountSolid(
      (_, context) => {
        const node = context.createElement("text");
        context.setProp(node, "id", 1n);
        onCleanup(() => {
          cleanupCount += 1;
        });
        return node;
      },
      {
        projectScene: () => {
          throw new Error("projection failed");
        },
      },
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "solid-adapter-project-failed", redacted: true },
    });
    expect(cleanupCount).toBe(1);
  });

  it("captures reactive effect failures and preserves the last complete transaction", async () => {
    const [invalid, setInvalid] = createSignal(false);
    let cleanupCount = 0;
    const mountedResult = tryMountSolid((_, context) => {
      const node = context.createElement("text");
      context.setProp(node, "id", 1n);
      context.effect(() => {
        throwIfInvalid(invalid);
        context.setProp(node, "text", "stable");
      });
      onCleanup(() => {
        cleanupCount += 1;
      });
      return node;
    });
    const mounted = requireMountedValue(mountedResult);
    const committed = mounted.transaction;
    expect(() => setInvalid(true)).not.toThrow();
    const flushed = await mounted.flush();
    expect(flushed).toMatchObject({
      ok: false,
      error: {
        code: "solid-adapter-render-failed",
        received: ["<Error>"],
        redacted: true,
      },
    });
    expect(mounted.snapshot).toMatchObject({
      status: "failed",
      revision: 1n,
      transaction: committed,
    });
    expect(JSON.stringify(flushed)).not.toContain("sensitive-render-detail");
    mounted.dispose();
    expect(cleanupCount).toBe(1);
  });
});
