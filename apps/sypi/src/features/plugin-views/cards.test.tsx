import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "./index.tsx";
import { delivery, fakeViews, holdBack } from "./testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function show(root: PublicClientNode, settings = {}) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns: 90,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return m.view.frame().split("\n");
}
const column = (rows: readonly string[], text: string): number =>
  rows.find((row) => row.includes(text))?.indexOf(text) ?? -1;
const optionsOf = (count: number) =>
  Array.from({ length: count }, (_, at) => ({ id: `o${at}`, label: `Option ${at}` }));
const text = (nodeId: string, value: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: value,
});

describe("a package's panel", () => {
  it("lines the columns of a group of like rows up, however long each cell is", async () => {
    const rows = await show({
      kind: "group",
      nodeId: "root",
      label: "Files",
      children: [
        text("a", "M  src/short.ts  +3"),
        text("b", "A  src/a-much-longer-name.ts  +120"),
        text("c", "D  x.ts  +0"),
      ],
    });
    const third = column(rows, "+3");
    expect(third).toBeGreaterThan(0);
    expect(column(rows, "+120")).toBe(third);
    expect(column(rows, "+0")).toBe(third);
  });

  it("draws a nested group as a card with its title above its content", async () => {
    const rows = await show({
      kind: "group",
      nodeId: "root",
      label: "Hosts",
      children: [
        {
          kind: "group",
          nodeId: "web",
          label: "web-1",
          children: [text("t", "user@10.0.0.4 key ok")],
        },
      ],
    });
    const title = rows.findIndex((row) => row.includes("web-1"));
    const body = rows.findIndex((row) => row.includes("user@10.0.0.4"));
    expect(title).toBeGreaterThan(rows.findIndex((row) => row.includes("Hosts")));
    expect(body).toBeGreaterThan(title);
    expect(body - title).toBeLessThanOrEqual(2);
  });

  it("keeps a short choice in one row with its label and lists a long one as rows", async () => {
    const choice = (count: number): PublicClientNode => ({
      kind: "choice",
      nodeId: "pick",
      label: "Pick one",
      options: optionsOf(count),
      selectedId: "o0",
    });
    const few = await show(choice(2));
    expect(few.find((row) => row.includes("Pick one"))).toContain("Option 1");
    await unmount?.();
    const many = await show(choice(5));
    expect(many.find((row) => row.includes("Pick one"))).not.toContain("Option 0");
    expect(many.some((row) => row.includes("✓ Option 0"))).toBe(true);
    expect(column(many, "Option 3")).toBe(column(many, "Option 4"));
  });

  it("marks the chosen option with the selected mark from the settings", async () => {
    const root: PublicClientNode = {
      kind: "choice",
      nodeId: "pick",
      label: "Pick",
      options: [{ id: "a", label: "Alpha" }],
      selectedId: "a",
    };
    expect((await show(root)).join("\n")).toContain("✓ Alpha");
    await unmount?.();
    expect((await show(root, { pluginViews: { selectedMark: "> " } })).join("\n")).toContain(
      "> Alpha",
    );
  });

  it("labels an input above its field and offers its apply button beside it", async () => {
    const rows = await show({
      kind: "input",
      nodeId: "msg",
      label: "Commit message",
      value: "feat: add",
      maxBytes: 100,
    });
    const label = rows.findIndex((row) => row.includes("Commit message"));
    const field = rows.findIndex((row) => row.includes("feat: add"));
    expect(label).toBeGreaterThanOrEqual(0);
    expect(field).toBeGreaterThan(label);
    expect(rows[field]).toContain("Apply");
    expect(rows.join("\n").match(/Commit message/gu)).toHaveLength(1);
  });
});
