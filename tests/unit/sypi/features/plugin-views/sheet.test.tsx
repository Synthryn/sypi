import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import { delivery, fakeViews } from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { mountShell } from "../../shell/testing.tsx";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

/** A session with one message and a published panel holding one button. */
async function start(settings: Record<string, Record<string, unknown>>) {
  const fake = fakeViews();
  const m = await mountShell([pluginViewsFeature({ views: fake.views })], settings, {
    columns: 100,
    rows: 30,
  });
  mounted = m;
  let focused = 0;
  m.actions.register({
    id: "composer.focus",
    title: "Focus composer",
    owner: "core",
    palette: false,
    run: () => {
      focused += 1;
      return { ok: true };
    },
  });
  m.client.switchSession("s1");
  m.client.push(
    { sessionId: "s1", seq: 1, type: "message.started", messageId: "u", role: "user" },
    { sessionId: "s1", seq: 2, type: "block.delta", messageId: "u", blockId: "b", text: "hi" },
  );
  m.client.flush();
  fake.set({
    deliveries: [
      delivery({
        packageId: "jobs",
        root: {
          kind: "group",
          nodeId: "root",
          label: "Jobs",
          children: [{ kind: "button", nodeId: "run", label: "Run" }],
        },
      }),
    ],
  });
  await m.settle();
  await vi.waitFor(() => expect(m.view.frame()).toContain("Run"));
  return { m, focusRuns: () => focused };
}

describe("a plugin panel the keyboard is in", () => {
  it("fills the Minimal screen and Escape returns to the focused composer", async () => {
    const { m, focusRuns } = await start({ ui: { mode: "minimal" } });
    const frame = m.view.frame();
    expect(frame).not.toContain("TRANSCRIPT");
    expect(frame).not.toContain("COMPOSER");
    expect(frame).not.toContain("STATUS");
    await m.view.user.keyboard("{Escape}");
    await vi.waitFor(() => expect(m.view.frame()).toContain("COMPOSER"));
    expect(m.view.frame()).toContain("TRANSCRIPT");
    expect(m.view.frame()).not.toContain("Run");
    await vi.waitFor(() => expect(focusRuns()).toBeGreaterThan(0));
  });

  it("stays above the composer in Full", async () => {
    const { m } = await start({});
    const frame = m.view.frame();
    expect(frame).toContain("Run");
    expect(frame).toContain("TRANSCRIPT");
    expect(frame).toContain("COMPOSER");
  });
});
