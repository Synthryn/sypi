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

const stack: Feature = {
  id: "dock-height",
  install: ({ slots }) => {
    const panels = slots.register({
      slot: "plugin.views",
      owner: "dock-height",
      op: { kind: "add" },
      render: lines("PANEL", 30) as never,
    });
    const approval = slots.register({
      slot: "approval",
      owner: "dock-height",
      op: { kind: "add" },
      render: lines("ASK", 8) as never,
    });
    return () => {
      if (panels.ok) panels.registration.dispose();
      if (approval.ok) approval.registration.dispose();
    };
  },
};

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

it("the approval card keeps every row while plugin panels are open: the panels yield", async () => {
  mounted = await mountShell([stack], {}, { columns: 100, rows: 20 });
  await mounted.settle();
  const frame = mounted.view.frame();
  for (let i = 0; i < 8; i++) expect(frame).toContain(`ASK${i}`);
  expect(frame).toContain("PANEL0");
});
