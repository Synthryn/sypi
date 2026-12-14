import { afterEach, describe, expect, it } from "vitest";
import { splitFeature } from "../../../../apps/sypi/src/client-modules/split/index.tsx";
import { transcriptFeature } from "../../../../apps/sypi/src/features/transcript/index.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { FakeLibrary } from "../features/library/harness.tsx";
import { mountShell } from "../shell/testing.tsx";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const NO_SIDEBARS = { layout: { leftSidebarMinColumns: 400, rightSidebarMinColumns: 400 } };

async function mountSplit(settings: Record<string, Record<string, unknown>> = {}) {
  const library = new FakeLibrary([]);
  const control = {
    library: { list: library.list, update: library.update, recorded: library.recorded },
  } as unknown as RuntimeControl;
  const t = await mountShell(
    [transcriptFeature, splitFeature({ control })],
    { ...NO_SIDEBARS, ...settings },
    { columns: 140, rows: 30 },
  );
  mounted = t;
  t.client.push(
    { type: "session.opened", sessionId: "main", seq: 1, title: "Primary" },
    { type: "message.started", sessionId: "main", seq: 2, messageId: "m1", role: "user" },
    {
      type: "block.delta",
      sessionId: "main",
      seq: 3,
      messageId: "m1",
      blockId: "b1",
      kind: "text",
      text: "primary body",
    },
    { type: "session.opened", sessionId: "other", seq: 4, title: "Reference" },
    { type: "message.started", sessionId: "other", seq: 5, messageId: "m2", role: "user" },
    {
      type: "block.delta",
      sessionId: "other",
      seq: 6,
      messageId: "m2",
      blockId: "b2",
      kind: "text",
      text: "reference body",
    },
  );
  t.client.flush();
  t.client.switchSession("main");
  await t.actions.run("split.pick", "other");
  await t.settle();
  return t;
}

describe("Wave 2A split pane chrome and ASCII cleanliness", () => {
  it("renders Read only badge, Continue here, Change, Close, and full screen toggle with Alt+Shift+F", async () => {
    const t = await mountSplit();
    const frame = t.view.frame();
    expect(frame).toContain("Reference");
    expect(frame).toContain("Read only");
    expect(frame).toContain("Change");
    expect(frame).toContain("Continue here");
    expect(frame).toContain("Close");
    expect(frame).toContain("full screen");
    expect(frame).toContain("Alt+Shift+F");

    // Toggling full screen expands the split pane and flips label to restore.
    await t.view.user.press(t.view.getByRole("button", { name: "full screen" }));
    await t.settle();
    expect(t.view.frame()).toContain("restore");
    expect(t.view.frame()).not.toContain("primary body");

    await t.view.user.press(t.view.getByRole("button", { name: "restore" }));
    await t.settle();
    expect(t.view.frame()).toContain("full screen");
    expect(t.view.frame()).toContain("primary body");
  });

  it("emits zero leaked Unicode glyphs in split chrome when ASCII mode is enabled", async () => {
    const t = await mountSplit({ appearance: { ascii: true, icons: "ascii" } });
    const frame = t.view.frame();
    expect(frame).toContain("Read only");
    expect(frame).toContain("Continue here");
    expect(frame).toContain("Close");
    expect(frame).not.toMatch(/[\u2713\u25a0\u25c6\u25cf\u25b2\u00d7]/u);
  });
});
