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

async function show(root: PublicClientNode, settings = {}, columns = 90) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns,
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
const button = (icon: string): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Actions",
  children: [{ kind: "button", nodeId: "go", label: "Run it", icon }],
});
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
    expect(many.find((row) => row.includes("Option 0"))).toContain("✓");
    expect(column(many, "Option 3")).toBe(column(many, "Option 4"));
  });

  it("marks the chosen option with the selected mark from the settings", async () => {
    const root: PublicClientNode = {
      kind: "choice",
      nodeId: "pick",
      label: "Pick",
      options: optionsOf(4).map((option) => ({ ...option, label: `Alpha ${option.id}` })),
      selectedId: "o0",
    };
    const marked = async (settings = {}): Promise<string | undefined> =>
      (await show(root, settings)).find((row) => row.includes("Alpha o0"));
    expect(await marked()).toContain("✓");
    await unmount?.();
    const other = await marked({ pluginViews: { selectedMark: ">" } });
    expect(other).toContain(">");
    expect(other).not.toContain("✓");
  });

  it("labels an input above its field and offers its apply button beside it", async () => {
    const rows = await show(
      {
        kind: "input",
        nodeId: "msg",
        label: "Commit message",
        value: "feat: add",
        maxBytes: 100,
      },
      { ui: { labels: "all" } },
    );
    const label = rows.findIndex((row) => row.includes("Commit message"));
    const field = rows.findIndex((row) => row.includes("feat: add"));
    expect(label).toBeGreaterThanOrEqual(0);
    expect(field).toBeGreaterThan(label);
    // The button is three rows tall, so its words sit on the field's middle row.
    expect(rows.slice(field, field + 3).join("\n")).toContain("Apply");
    expect(rows.join("\n").match(/Commit message/gu)).toHaveLength(1);
  });

  it("draws a button's icon from the pack before its words, and the words alone for an unknown one", async () => {
    const known = (await show(button("send"), { ui: { labels: "all" } })).join("\n");
    expect(known).toMatch(/\S\s+Run it/u);
    const glyph = known.match(/(\S)\s+Run it/u)?.[1];
    await unmount?.();
    const unknown = (await show(button("no-such-icon"), { ui: { labels: "all" } })).join("\n");
    expect(unknown).toContain("Run it");
    expect(unknown).not.toContain(`${glyph ?? "?"} Run it`);
    await unmount?.();
    const bare = (await show(button("send"), { ui: { labels: "none" } })).join("\n");
    expect(bare).not.toContain("Run it");
  });

  it("names a secondary icon button where there is room and leaves the icon alone in a crowded row on a phone", async () => {
    const pair: PublicClientNode = {
      kind: "group",
      nodeId: "root",
      label: "Actions",
      children: [
        { kind: "button", nodeId: "go", label: "Run it", icon: "send" },
        { kind: "button", nodeId: "copy", label: "Copy", icon: "copy" },
        { kind: "button", nodeId: "drop", label: "Discard", icon: "close" },
      ],
    };
    expect((await show(pair)).join("\n")).toContain("Discard");
    await unmount?.();
    expect((await show(pair, { responsive: { narrowColumns: 200 } })).join("\n")).not.toContain(
      "Discard",
    );
  });

  it("keeps the words of a two-button approval on a phone, where each button has half a row", async () => {
    const approval: PublicClientNode = {
      kind: "group",
      nodeId: "root",
      label: "Retry pipeline",
      children: [
        { kind: "button", nodeId: "post", label: "Post", icon: "check" },
        { kind: "button", nodeId: "drop", label: "Discard", icon: "close" },
      ],
    };
    const frame = (await show(approval, {}, 45)).join("\n");
    expect(frame).toContain("Post");
    expect(frame).toContain("Discard");
  });
});
