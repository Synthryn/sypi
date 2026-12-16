import { afterEach, describe, expect, it } from "vitest";
import { Slot } from "../../../../../apps/sypi/src/slots/slot.tsx";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { FakeOriginals, REF } from "./harness.tsx";
import { originalsFeature } from "../../../../../apps/sypi/src/features/originals/index.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

async function mountCard(
  options: {
    readonly original?: boolean;
    readonly settings?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const originals = new FakeOriginals();
  const control = { originals } as unknown as RuntimeControl;
  const both: Feature = {
    id: "both",
    install: (context) => {
      const stop = [toolCards, originalsFeature({ control })].map((f) => f.install(context));
      return () => stop.forEach((undo) => undo());
    },
  };
  const settings = { originals: { showOnCards: true }, ...options.settings };
  const m = await mountFeature(both, ["transcript"], { settings });
  unmounts.push(() => m.view.unmount());
  m.client.switchSession("s1");
  m.emit(
    { type: "message.started", sessionId: "s1", seq: 1, messageId: "m1", role: "assistant" },
    {
      type: "toolcall.started",
      sessionId: "s1",
      seq: 2,
      messageId: "m1",
      toolCallId: "c1",
      name: "bash",
      input: "run tests",
    },
    { type: "toolcall.output", sessionId: "s1", seq: 3, toolCallId: "c1", text: "preview…" },
    {
      type: "toolcall.finished",
      sessionId: "s1",
      seq: 4,
      toolCallId: "c1",
      ok: true,
      ...(options.original === false ? {} : { original: REF }),
    },
  );
  m.slots.declare("transcript", () => <Slot id="tool.card.bash" props={{ toolCallId: "c1" }} />);
  await m.settle();
  return { ...m, originals };
}

describe("original button on a tool card", () => {
  it("opens the stored original of that call from the card", async () => {
    const m = await mountCard();
    expect(m.view.frame()).toContain("Show original");
    await m.view.user.press(m.view.getByRole("button", { name: "Show original" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await m.settle();
    expect(m.originals.reads).toEqual([REF]);
    expect(m.view.frame()).toContain("STORED BYTES");
  });

  it("offers nothing for a call with no stored original", async () => {
    const m = await mountCard({ original: false });
    expect(m.view.frame()).toContain("preview…");
    expect(m.view.frame()).not.toContain("Show original");
  });

  it("follows the label and the show-on-cards setting", async () => {
    const m = await mountCard({
      settings: { originals: { showOnCards: true, cardButton: "Full output" } },
    });
    expect(m.view.frame()).toContain("Full output");
    expect(m.view.frame()).not.toContain("Show original");

    const hidden = await mountCard({ settings: { originals: { showOnCards: false } } });
    expect(hidden.view.frame()).toContain("preview…");
    expect(hidden.view.frame()).not.toContain("Show original");
  });

  it("draws no button on the card by default", async () => {
    const m = await mountCard({ settings: { originals: {} } });
    expect(m.view.frame()).toContain("preview…");
    expect(m.view.frame()).not.toContain("Show original");
  });
});
