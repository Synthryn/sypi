import { describe, expect, it } from "vitest";

import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

import { createSceneRenderCache } from "../src/render-pipeline.ts";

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

function textScene(
  text: string,
  revision = "1",
  baseRevision: string | null = null,
): SceneSnapshot {
  return {
    baseRevision,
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
    revision,
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      { columns: 80, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 128 },
    ],
  };
}

function freezeScene<T>(value: T, active = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || active.has(value)) return value;
  active.add(value);
  for (const child of Object.values(value)) freezeScene(child, active);
  return Object.freeze(value);
}

describe("scene render cache retention", () => {
  it("does not retain an oversized normalized scene behind a small frame", () => {
    const cache = createSceneRenderCache({ maxEntries: 4, maxWeight: 16_384 });
    const scene = freezeScene(textScene("x".repeat(16_384)));
    const options = { viewport: { columns: 20, rows: 4 } };

    const first = cache.render(scene, options);
    const second = cache.render(scene, options);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(cache.size).toBe(0);
    expect(cache.weight).toBe(0);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 0, misses: 2 });
  });

  it("bounds normalized scene references across repeated revisions", () => {
    const maxWeight = 2_048;
    const cache = createSceneRenderCache({ maxEntries: 4, maxWeight });
    const options = { viewport: { columns: 20, rows: 4 } };
    const text = "x".repeat(maxWeight);
    const baseRevisions: readonly (string | null)[] = [
      null,
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "11",
    ];

    for (const [index, baseRevision] of baseRevisions.entries()) {
      const revision = index + 1;
      const scene = freezeScene(textScene(text, String(revision), baseRevision));
      const rendered = cache.render(scene, {
        ...options,
        frameId: String(revision),
      });
      expect(rendered.ok).toBe(true);
      expect(cache.weight).toBeLessThanOrEqual(cache.maxWeight);
    }

    expect(cache.size).toBe(0);
    expect(cache.weight).toBe(0);
    expect(cache.stats.misses).toBe(12);
  });
});
