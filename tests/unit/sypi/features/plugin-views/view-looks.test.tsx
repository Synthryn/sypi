import { afterEach, describe, expect, it } from "vitest";
import {
  node,
  type PublicClientNode,
} from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  toneOf,
  primaryButtonId,
} from "../../../../../apps/sypi/src/features/plugin-views/text.ts";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { configWith, mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(root: PublicClientNode, options: { docked?: boolean; graphics?: boolean }) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root, packageId: "files" })] });
  const release = holdBack(fake);
  const m = await mountFeature(
    pluginViewsFeature({ views: fake.views }),
    ["sidebar.left", "sidebar.right", "plugin.views"],
    {
      settings: options.docked ? { pluginViews: { dockedPanels: "files" } } : {},
      columns: 160,
      rows: 40,
      graphics: options.graphics ?? false,
    },
  );
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}

const panel = (...children: PublicClientNode[]): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Panel",
  children,
});
const table: PublicClientNode = {
  kind: "table",
  nodeId: "t",
  columns: [
    { label: "Job", align: "left" },
    { label: "Took", align: "right" },
  ],
  rows: [["build", "5s"]],
};
const progress: PublicClientNode = {
  kind: "progress",
  nodeId: "p",
  label: "Indexing",
  value: 1,
  max: 2,
};
const rowWith = (frame: string, text: string) =>
  frame.split("\n").findIndex((r) => r.includes(text));

describe("how a package panel looks", () => {
  for (const docked of [false, true]) {
    const where = docked ? "docked" : "wide";

    it(`keeps a short table together, ${where}`, async () => {
      const m = await mount(panel(table), { docked });
      const row = m.view.frame().split("\n")[rowWith(m.view.frame(), "build")] ?? "";
      expect(row.indexOf("5s") - row.indexOf("build")).toBeLessThan(16);
    });

    it(`leaves a blank row under the card title, ${where}`, async () => {
      const m = await mount(panel({ kind: "text", nodeId: "x", text: "first line" }), { docked });
      const frame = m.view.frame();
      expect(rowWith(frame, "first line") - rowWith(frame, "Panel")).toBeGreaterThan(1);
    });

    it(`draws progress with the smooth bar on pixels, ${where}`, async () => {
      const m = await mount(panel(progress), { docked, graphics: true });
      expect(m.view.queryByRole("progressbar", { name: "Indexing" })).not.toBeNull();
    });
  }

  it("keeps the package's glyphs on cells", async () => {
    const m = await mount(panel(progress), {});
    expect(m.view.queryByRole("progressbar", { name: "Indexing" })).toBeNull();
    expect(m.view.frame()).toContain(configWith({}).pluginViews.progressFill.repeat(3));
  });
});

describe("button emphasis", () => {
  const config = configWith({}).pluginViews;
  const reset = { kind: "button", nodeId: "reset", label: "Reset", emphasis: "danger" } as const;
  const add = { kind: "button", nodeId: "add", label: "Add ten", emphasis: "primary" } as const;
  const root = panel(reset, add);

  it("wins over the words in the label", () => {
    const primary = primaryButtonId(root);
    expect(primary).toBe("add");
    expect(toneOf(reset, primary, config)).toBe("danger");
    expect(toneOf(add, primary, config)).toBe("primary");
  });

  it("is accepted from a package, and nothing else is", () => {
    expect(node(reset)).toEqual(reset);
    expect(() => node({ ...reset, emphasis: "loud" })).toThrow("invalid public session contract");
  });
});
