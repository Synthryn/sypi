import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const button = (nodeId: string, label: string): PublicClientNode => ({
  kind: "button",
  nodeId,
  label,
});

async function frameAt(columns: number, ...children: PublicClientNode[]): Promise<string[]> {
  const fake = fakeViews();
  fake.set({
    deliveries: [
      delivery({
        packageId: "jobs",
        root: { kind: "group", nodeId: "root", label: "Jobs", children },
      }),
    ],
  });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns,
    rows: 50,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return m.view.frame().split("\n");
}

const tabs = [
  button("a", "Open"),
  button("b", "Triggered"),
  button("c", "Resolved"),
  button("d", "On call"),
];
const rowOf = (lines: readonly string[], word: string): string =>
  lines.find((line) => line.includes(word)) ?? "";

describe("a run of panel buttons", () => {
  it("is one row where it fits", async () => {
    const lines = await frameAt(100, ...tabs);
    expect(rowOf(lines, "Open")).toContain("On call");
  });

  it("splits two by two on a phone, no lone button on a row", async () => {
    const lines = await frameAt(40, ...tabs);
    const first = rowOf(lines, "Open");
    const second = rowOf(lines, "Resolved");
    expect(first).toContain("Triggered");
    expect(first).not.toContain("Resolved");
    expect(second).toContain("On call");
  });

  it("makes the buttons of a run that fits one row equal cells on a phone", async () => {
    const lines = await frameAt(
      45,
      button("a", "Go"),
      button("b", "Cancel"),
      button("c", "Resolves"),
    );
    const row = rowOf(lines, "Resolves");
    const centre = (word: string): number => row.indexOf(word) + word.length / 2;
    const first = centre("Cancel") - centre("Go");
    const second = centre("Resolves") - centre("Cancel");
    expect(Math.abs(first - second)).toBeLessThanOrEqual(1);
    expect(first).toBeGreaterThan(8);
  });

  it("cuts a long label with an ellipsis instead of clipping it", async () => {
    const lines = await frameAt(
      40,
      button("x", "#1234 Checkout API 5xx rate above 5% for an hour"),
    );
    expect(rowOf(lines, "#1234")).toContain("\u2026");
  });
});
