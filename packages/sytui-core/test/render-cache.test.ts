import { describe, expect, it } from "vitest";

import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

import {
  createSceneRenderCache,
  renderScene,
  type SceneRenderResult,
} from "../src/render-pipeline.ts";

const layout = {
  direction: "column" as const,
  gap: 0,
  height: { kind: "fraction" as const, weight: 1 },
  overflow: "clip" as const,
  padding: 0,
  width: { kind: "fraction" as const, weight: 1 },
};

const paint = {
  background: "default",
  emphasis: [] as const,
  foreground: "default",
};

const interaction = {
  disabled: false,
  focusable: false,
  pointerEvents: "auto" as const,
};

function textScene(text: string): SceneSnapshot {
  return {
    baseRevision: null,
    nodes: [
      {
        bindings: [],
        children: ["2"],
        id: "1",
        kind: "View",
        portalTarget: null,
        props: { kind: "view", label: null },
        semantics: null,
        style: { interaction, layout, paint },
      },
      {
        bindings: [],
        children: [],
        id: "2",
        kind: "Text",
        portalTarget: null,
        props: { kind: "text", selectable: true, text },
        semantics: null,
        style: {
          interaction,
          layout: { ...layout, height: { kind: "auto" } },
          paint,
        },
      },
    ],
    revision: "1",
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      { columns: 80, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 128 },
    ],
  };
}

function requireRender(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function replaceText(scene: SceneSnapshot, text: string): void {
  const node = scene.nodes[1];
  if (node === undefined || node.props.kind !== "text")
    throw new Error("text scene node is missing");
  if (!Reflect.set(node.props, "text", text)) throw new Error("text scene node is immutable");
}

const fixedClock = (): number => 1;

describe("scene render cache", () => {
  it("reuses a complete immutable result for an unchanged render key", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("stable");
    const options = { viewport: { columns: 20, rows: 4 } };

    const direct = requireRender(renderScene(scene, options));
    const first = cache.render(scene, options);
    const second = cache.render(scene, options);

    const firstValue = requireRender(first);
    const secondValue = requireRender(second);
    expect(firstValue).toEqual(direct);
    expect(secondValue).toEqual(firstValue);
    expect(secondValue).toBe(firstValue);
    expect(cache.size).toBe(1);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 1, misses: 1 });
  });

  it("re-admits caller mutations instead of returning a stale frame", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("before");
    const options = { viewport: { columns: 20, rows: 4 } };

    const before = requireRender(cache.render(scene, options));
    replaceText(scene, "after");
    const after = requireRender(cache.render(scene, options));

    expect(before).not.toBe(after);
    expect(after.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(after.frame.spans.map((span) => span.text).join("")).not.toContain("before");
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 0, misses: 2 });
  });

  it("keys viewport, focus, selection, style environment, theme, and frame identity", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("stable");

    const baseline = requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    const focused = requireRender(
      cache.render(scene, {
        focusedNodeId: "1",
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const selected = requireRender(
      cache.render(scene, {
        inputSelection: { cursor: 1 },
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const resized = requireRender(cache.render(scene, { viewport: { columns: 21, rows: 4 } }));
    const noColor = requireRender(
      cache.render(scene, {
        styleEnvironment: { noColor: true },
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const explicitFrame = requireRender(
      cache.render(scene, { frameId: "99", viewport: { columns: 20, rows: 4 } }),
    );

    expect(focused).not.toBe(baseline);
    expect(selected).not.toBe(baseline);
    expect(resized).not.toBe(baseline);
    expect(noColor).not.toBe(baseline);
    expect(explicitFrame).not.toBe(baseline);
    expect(cache.stats.hits).toBe(0);
    expect(cache.stats.misses).toBe(6);
  });

  it("bypasses reuse for diagnostics and custom-surface registrations", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("stable");
    const measured = requireRender(
      cache.render(scene, { metrics: { now: fixedClock }, viewport: { columns: 20, rows: 4 } }),
    );
    expect(measured.metrics).toBeDefined();
    const normal = requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    expect(normal).not.toBe(measured);
    expect(cache.stats).toEqual({ bypasses: 1, evictions: 0, hits: 0, misses: 1 });
  });

  it("clears retained frames while keeping cumulative lifecycle statistics", () => {
    const cache = createSceneRenderCache({ maxEntries: 1 });
    const scene = textScene("clear me");
    const options = { viewport: { columns: 20, rows: 4 } };

    const first = requireRender(cache.render(scene, options));
    const reused = requireRender(cache.render(scene, options));
    expect(reused).toBe(first);
    expect(cache.size).toBe(1);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 1, misses: 1 });

    const afterClear = requireRender(cache.render(scene, options));
    expect(afterClear).not.toBe(first);
    expect(cache.size).toBe(1);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 1, misses: 2 });
  });

  it("keeps repeated renders bounded and reuses one immutable result", () => {
    const cache = createSceneRenderCache({ maxEntries: 2 });
    const scene = textScene("steady state");
    const options = { viewport: { columns: 80, rows: 24 } };
    const results: SceneRenderResult[] = [];

    for (let attempt = 0; attempt < 512; attempt += 1) {
      const rendered = requireRender(cache.render(scene, options));
      results.push(rendered);
      expect(cache.size).toBeLessThanOrEqual(cache.maxEntries);
    }

    expect(new Set(results).size).toBe(1);
    expect(cache.size).toBe(1);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 511, misses: 1 });
  });

  it("evicts least-recently-used entries at the configured bound", () => {
    const cache = createSceneRenderCache({ maxEntries: 2 });
    const scene = textScene("stable");

    requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 21, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 22, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 21, rows: 4 } }));

    expect(cache.size).toBe(2);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 2, hits: 1, misses: 4 });
  });

  it("rejects unbounded cache configuration", () => {
    expect(() => createSceneRenderCache({ maxEntries: 0 })).toThrow(RangeError);
    expect(() => createSceneRenderCache({ maxEntries: MAX_SAFE_ENTRIES + 1 })).toThrow(RangeError);
  });
});

const MAX_SAFE_ENTRIES = 1_024;
