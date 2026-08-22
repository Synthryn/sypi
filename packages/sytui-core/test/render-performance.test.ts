import { describe, expect, it, vi } from "vitest";

import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

import { renderScene, type SceneRenderMetrics, type SceneRenderResult } from "../src/index.ts";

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

function inputScene(value: string): SceneSnapshot {
  const root = textScene("").nodes[0];
  if (root === undefined) throw new Error("input scene root is missing");
  return {
    ...textScene(""),
    nodes: [
      {
        ...root,
        children: ["2"],
      },
      {
        bindings: [],
        children: [],
        id: "2",
        kind: "Input",
        portalTarget: null,
        props: { kind: "input", multiline: false, placeholder: "", value },
        semantics: null,
        style: {
          interaction: { ...interaction, focusable: true },
          layout: { ...layout, height: { kind: "auto" } },
          paint,
        },
      },
    ],
  };
}

function requireRender(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function renderWithDeterministicClock(
  scene: SceneSnapshot,
  viewport: { readonly columns: number; readonly rows: number },
  now: () => number,
): SceneRenderResult {
  return requireRender(renderScene(scene, { metrics: { now }, viewport }));
}

function assertMeasured(
  metrics: SceneRenderMetrics | undefined,
): asserts metrics is SceneRenderMetrics {
  if (metrics === undefined) throw new Error("render metrics are missing");
  expect(Object.isFrozen(metrics)).toBe(true);
  expect(Object.isFrozen(metrics.stages)).toBe(true);
  expect(metrics.totalMs).toBeGreaterThan(0);
  expect(Object.values(metrics.stages).every((elapsed) => elapsed >= 0)).toBe(true);
}

function stepClock(): () => number {
  let now = 0;
  return (): number => {
    now += 1;
    return now;
  };
}

function shiftClock(readings: number[], fallback: number): number {
  return readings.shift() ?? fallback;
}

describe("render performance seams", () => {
  it("keeps metrics opt-in and reports deterministic stage timings", () => {
    const scene = textScene("stable");
    const withoutMetrics = requireRender(
      renderScene(scene, { viewport: { columns: 20, rows: 4 } }),
    );
    expect(withoutMetrics.metrics).toBeUndefined();

    const measured = renderWithDeterministicClock(scene, { columns: 20, rows: 4 }, stepClock());
    assertMeasured(measured.metrics);
    expect(measured.metrics.totalMs).toBe(11);
    expect(measured.metrics.stages).toEqual({
      admission: 1,
      composition: 2,
      interaction: 1,
      layout: 1,
      unicode: 1,
    });
  });

  it("clamps a backward diagnostic clock without producing invalid metrics", () => {
    const readings = [100, 90, 80, 120, 110, 130, 125, 140, 135, 150, 145, 160];
    const result = renderScene(textScene("backward"), {
      metrics: { now: () => shiftClock(readings, 160) },
      viewport: { columns: 20, rows: 4 },
    });
    const rendered = requireRender(result);
    assertMeasured(rendered.metrics);
    expect(Number.isFinite(rendered.metrics.totalMs)).toBe(true);
    expect(Object.values(rendered.metrics.stages).every(Number.isFinite)).toBe(true);
    expect(Object.values(rendered.metrics.stages).every((elapsed) => elapsed >= 0)).toBe(true);
  });

  it("uses a monotonic default clock when the wall clock rolls back", () => {
    const wallClock = vi.spyOn(Date, "now").mockReturnValueOnce(100).mockReturnValueOnce(50);
    try {
      expect(Date.now()).toBe(100);
      expect(Date.now()).toBe(50);

      const rendered = requireRender(
        renderScene(textScene("default clock"), {
          metrics: {},
          viewport: { columns: 20, rows: 4 },
        }),
      );
      assertMeasured(rendered.metrics);
      expect(Number.isFinite(rendered.metrics.totalMs)).toBe(true);
      expect(Object.values(rendered.metrics.stages).every((elapsed) => elapsed >= 0)).toBe(true);
      expect(wallClock).toHaveBeenCalledTimes(2);
    } finally {
      wallClock.mockRestore();
    }
  });

  it("contains clock failures inside the render contract result", () => {
    const throwing = renderScene(textScene("throwing"), {
      metrics: {
        now: () => {
          throw new Error("clock unavailable");
        },
      },
      viewport: { columns: 20, rows: 4 },
    });
    expect(throwing.ok).toBe(false);

    const nonFinite = renderScene(textScene("non-finite"), {
      metrics: { now: () => Number.NaN },
      viewport: { columns: 20, rows: 4 },
    });
    expect(nonFinite.ok).toBe(false);
  });

  it("keeps no-op, narrow, and long-text renders bounded and stable", () => {
    const noOpScene = textScene("no-op");
    const noOpResults = Array.from({ length: 4 }, () =>
      renderWithDeterministicClock(noOpScene, { columns: 20, rows: 4 }, stepClock()),
    );
    const noOpHashes: string[] = noOpResults.map(
      (result: SceneRenderResult): string => result.frame.frameHash,
    );
    expect(new Set(noOpHashes).size).toBe(1);

    const narrow = renderWithDeterministicClock(
      textScene("a".repeat(64)),
      { columns: 1, rows: 64 },
      stepClock(),
    );
    expect(narrow.frame.spans).toHaveLength(64);
    expect(narrow.layout.placements.find((placement) => placement.id === "2")?.rect.height).toBe(
      64,
    );

    const long = renderWithDeterministicClock(
      textScene("alpha beta界 ".repeat(256)),
      { columns: 80, rows: 32 },
      stepClock(),
    );
    expect(long.frame.cells).toHaveLength(80 * 32);
    assertMeasured(long.metrics);
  });

  it("covers edited-input and stream-like incremental workloads without stale frames", () => {
    const edits = ["", "a", "ab", "abc", "abcd", "abcde", "abcdef"];
    const editResults = edits.map((value) =>
      renderWithDeterministicClock(inputScene(value), { columns: 20, rows: 4 }, stepClock()),
    );
    const editHashes: string[] = editResults.map(
      (result: SceneRenderResult): string => result.frame.frameHash,
    );
    expect(editHashes).toHaveLength(edits.length);
    expect(new Set(editHashes).size).toBe(edits.length);

    let streamed = "";
    const streamResults = ["one ", "two ", "界 ", "three ", "four"].map((chunk) => {
      streamed += chunk;
      return renderWithDeterministicClock(
        textScene(streamed),
        { columns: 20, rows: 8 },
        stepClock(),
      );
    });
    expect(
      streamResults
        .at(-1)
        ?.frame.spans.map((span) => span.text)
        .join(""),
    ).toContain("four");
    const streamHashes: string[] = streamResults.map(
      (result: SceneRenderResult): string => result.frame.frameHash,
    );
    expect(new Set(streamHashes).size).toBe(streamResults.length);
    streamResults.forEach((result) => assertMeasured(result.metrics));
  });
});
