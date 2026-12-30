import { afterEach, describe, expect, it } from "vitest";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { mountShell } from "./testing.tsx";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

describe("sidebars as the window changes size", () => {
  it("lists sessions in a wide, low window: the docked panels give up their rows", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 120, rows: 16 });
    mounted = t;
    t.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "Alpha build" });
    t.client.flush();
    t.client.switchSession("s1");
    await t.settle();
    expect(t.view.frame()).toContain("Alpha build");
    expect(t.view.frame()).not.toContain("Notifications");
  });

  it("leaves the conversation when a panel opened as a drawer was widened and narrowed", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 80, rows: 30 });
    mounted = t;
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("TRANSCRIPT");
    for (const columns of [150, 80]) {
      await t.view.user.resize(columns, 30);
      await t.settle();
      await t.settle();
    }
    expect(t.view.frame()).toContain("TRANSCRIPT");
  });
});
