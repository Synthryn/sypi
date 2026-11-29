import { afterEach, expect, it } from "vitest";
import { mountShell } from "../../shell/testing.tsx";
import { createSessionTabsFeature } from "./index.tsx";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

it("the shell draws the strip above the header, and zen mode takes it away", async () => {
  const m = await mountShell([createSessionTabsFeature()]);
  stop = m.stop;
  m.client.push(
    { sessionId: "s1", seq: 1, type: "session.opened", title: "Default" },
    { sessionId: "s2", seq: 2, type: "session.opened", title: "Other" },
  );
  m.client.flush();
  m.client.switchSession("s1");
  m.client.switchSession("s2");
  await m.settle();
  const rows = m.view.frame().split("\n");
  expect(rows[0]).toContain("Default");
  expect(rows[0]).toContain("Other");
  expect(rows.findIndex((row) => row.includes("SyPi"))).toBeGreaterThan(0);
  m.app.set((state) => ({ ...state, zen: true }));
  await m.settle();
  expect(m.view.frame()).not.toContain("Other");
});
