import { afterEach, expect, it } from "vitest";
import type { Feature } from "../features/feature.ts";
import { mountShell } from "./testing.tsx";

const lines = (name: string, count: number) => (): React.ReactElement => (
  <div className="flex flex-col">
    {Array.from({ length: count }, (_, i) => (
      <span key={i}>{`${name}${i}`}</span>
    ))}
  </div>
);

const stack = (dock: "approval" | "ask", count: number): Feature => ({
  id: "dock-height",
  install: ({ slots }) => {
    const panels = slots.register({
      slot: "plugin.views",
      owner: "dock-height",
      op: { kind: "add" },
      render: lines("PANEL", 30) as never,
    });
    const approval = slots.register({
      slot: dock,
      owner: "dock-height",
      op: { kind: "add" },
      render: lines("ASK", count) as never,
    });
    return () => {
      if (panels.ok) panels.registration.dispose();
      if (approval.ok) approval.registration.dispose();
    };
  },
});

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

// The question card's own minimum is 11 rows, so it is taller than that to tell keeping from shrinking.
it.each([
  ["approval", 8, 20],
  ["ask", 14, 40],
] as const)(
  "the %s card keeps every row while plugin panels are open: the panels yield",
  async (dock, count, rows) => {
    mounted = await mountShell([stack(dock, count)], {}, { columns: 100, rows });
    await mounted.settle();
    const frame = mounted.view.frame();
    for (let i = 0; i < count; i++) expect(frame).toContain(`ASK${i}`);
    expect(frame).toContain("PANEL0");
  },
);

it("the panel's home share applies live when the setting changes", async () => {
  const panel: Feature = {
    id: "home-share",
    install: ({ slots }) => {
      const result = slots.register({
        slot: "plugin.views",
        owner: "home-share",
        op: { kind: "add" },
        render: lines("PANEL", 40) as never,
      });
      return () => {
        if (result.ok) result.registration.dispose();
      };
    },
  };
  mounted = await mountShell(
    [panel],
    { pluginViews: { maxShare: 30, homeShare: 30 } },
    {
      columns: 100,
      rows: 40,
    },
  );
  mounted.app.set((state) => ({ ...state, panelHome: true }));
  await mounted.settle();
  const rows = () => (mounted?.view.frame().match(/PANEL\d+/gu) ?? []).length;
  const before = rows();
  expect(mounted.view.frame()).toContain("TRANSCRIPT");
  mounted.config.set((current) => ({
    ...current,
    pluginViews: { ...current.pluginViews, homeShare: 90 },
  }));
  await mounted.settle();
  expect(rows()).toBeGreaterThan(before + 10);
  expect(mounted.view.frame()).toContain("TRANSCRIPT");
});
