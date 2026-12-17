import { afterEach, describe, expect, it } from "vitest";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import type { UiMode } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, UiModeProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { mountFeature } from "../testing.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function open(
  mode: UiMode,
  ok: boolean,
  text = "BODY-TEXT",
  toolsOpen: "per-tool" | "collapsed" = "per-tool",
) {
  const m = await mountFeature(toolCards, ["stop"], {
    settings: { progress: { cardMotion: false }, chat: { toolsOpen } },
  });
  mounted = m;
  m.client.switchSession("s1");
  m.emit(
    { sessionId: "s1", seq: 1, type: "message.started", messageId: "m1", role: "assistant" },
    {
      sessionId: "s1",
      seq: 2,
      type: "toolcall.started",
      messageId: "m1",
      toolCallId: "t1",
      name: "bash",
      input: '{"command":"make all"}',
    },
    { sessionId: "s1", seq: 3, type: "toolcall.output", toolCallId: "t1", text },
    { sessionId: "s1", seq: 4, type: "toolcall.finished", toolCallId: "t1", ok },
  );
  m.slots.register({
    slot: "stop",
    owner: "test",
    op: { kind: "add" },
    render: () => (
      <UiModeProvider value={mode}>
        <Slot id="tool.card.bash" props={{ toolCallId: "t1" }} />
      </UiModeProvider>
    ),
  });
  await m.settle();
  return m;
}

describe("zen tool line", () => {
  it("is one row of status, tool and argument with the body folded", async () => {
    const m = await open("zen", true, "BODY-TEXT", "collapsed");
    const rows = m.view
      .frame()
      .split("\n")
      .filter((r) => r.trim() !== "");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/bash.*make all/u);
  });

  it("opens a passing command like the full card when Tool cards start open per tool", async () => {
    const m = await open("zen", true);
    expect(m.view.frame()).toContain("BODY-TEXT");
  });

  it("opens a failed call so its reason shows, and the press folds it", async () => {
    const m = await open("zen", false);
    expect(m.view.frame()).toContain("BODY-TEXT");
    await m.view.user.press(m.view.getByText(/bash/u));
    await m.settle();
    expect(m.view.frame()).not.toContain("BODY-TEXT");
  });

  it("draws the output gutter bar on the first output line only", async () => {
    const m = await open("zen", false, "FIRST\nSECOND");
    const rows = m.view.frame().split("\n");
    expect(rows.find((r) => r.includes("FIRST"))).toMatch(/\u2502\s+FIRST/u);
    expect(rows.find((r) => r.includes("SECOND"))).not.toContain("\u2502");
  });

  it("leaves the full card with its body shown as before", async () => {
    const m = await open("full", true);
    expect(m.view.frame()).toContain("make all");
    expect(
      m.view
        .frame()
        .split("\n")
        .filter((r) => r.trim() !== "").length,
    ).toBeGreaterThan(1);
  });
});
