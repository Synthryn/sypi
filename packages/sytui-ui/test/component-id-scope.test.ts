import { describe, expect, it } from "vitest";

import { Chart, Stack, Transcript } from "../src/index.ts";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";

function isSharedPoint(node: SceneSnapshot["nodes"][number]): boolean {
  return node.semantics?.role === "listitem" && node.semantics.name === "shared";
}

function render(element: UIElement): RenderedElement {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("collection component node identity", () => {
  it("keeps identical transcript entries distinct across component instances", () => {
    const entries = [{ id: "shared", content: "message", kind: "plain" as const }];
    const left = Transcript({ id: "left-transcript", entries });
    const right = Transcript({ id: "right-transcript", entries });

    expect(left.children[0]?.props.id).toBe("left-transcript:transcript-entry:key-shared");
    expect(right.children[0]?.props.id).toBe("right-transcript:transcript-entry:key-shared");

    const result = render(Stack({ children: [left, right] }));
    const rows = result.scene.nodes.filter((node) => node.semantics?.role === "listitem");
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
  });

  it("keeps identical chart points distinct and cross-referenced", () => {
    const points = [{ id: "shared", label: "shared", value: 1 }];
    const left = Chart({ id: "left-chart", points });
    const right = Chart({ id: "right-chart", points });

    expect(left.props.semantics).toMatchObject({
      relationships: ["left-chart:chart-point:key-shared"],
    });
    expect(right.props.semantics).toMatchObject({
      relationships: ["right-chart:chart-point:key-shared"],
    });

    const result = render(Stack({ children: [left, right] }));
    const pointsInScene = result.scene.nodes.filter(isSharedPoint);
    expect(pointsInScene).toHaveLength(2);
    expect(new Set(pointsInScene.map((point) => point.id)).size).toBe(2);
  });
});
