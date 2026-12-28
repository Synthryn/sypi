import { afterEach, describe, expect, it } from "vitest";
import { createTranscriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import type { UiMode } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, UiModeProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { selectSessionUi } from "../../../../../apps/sypi/src/state/selectors.ts";
import { seed } from "./harness.tsx";
import { promptHistoryFeature } from "../../../../../apps/sypi/src/features/prompt-history/index.tsx";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";

const both: Feature = {
  id: "both",
  install(context) {
    const undo = [
      createTranscriptFeature().install(context),
      promptHistoryFeature({ control: {} as RuntimeControl }).install(context),
    ];
    return () => undo.forEach((step) => step());
  },
};

const mounts: { view: { unmount(): Promise<void> } }[] = [];
afterEach(async () => {
  for (const m of mounts.splice(0)) await m.view.unmount();
});

async function start(settings: Record<string, Record<string, unknown>> = {}, mode?: UiMode) {
  const m = await mountFeature(both, mode === undefined ? ["transcript"] : ["stop"], {
    settings,
    rows: 30,
  });
  mounts.push(m);
  if (mode !== undefined)
    m.slots.register({
      slot: "stop",
      owner: "test",
      op: { kind: "add" },
      render: () => (
        <UiModeProvider value={mode}>
          <Slot id="transcript" />
        </UiModeProvider>
      ),
    });
  m.actions.register({ id: "composer.focus", title: "focus", run: () => undefined });
  seed(m.client, "s1", "Main", [
    ["first question", "first answer"],
    ["second question", "second answer"],
  ]);
  m.client.switchSession("s1");
  await m.settle();
  return m;
}

// The button is its icon alone: count the edit glyph.
const count = (m: { view: { frame(): string } }): number =>
  m.view.frame().split("\u270e").length - 1;

type Mounted = Awaited<ReturnType<typeof start>>;
async function hover(m: Mounted, text: string): Promise<void> {
  await m.view.user.hover(m.view.getByText(text, { exact: false }));
  await m.settle();
}

describe("the Edit button", () => {
  it("stays hidden at rest and shows under the message the pointer is over", async () => {
    const m = await start();
    expect(count(m)).toBe(0);
    await hover(m, "first question");
    expect(count(m)).toBe(1);
    await hover(m, "second question");
    expect(count(m)).toBe(1);
  });

  it("puts the message it belongs to in the composer when pressed", async () => {
    const m = await start({ promptHistory: { editButton: "last" } });
    await hover(m, "second question");
    await m.view.user.press(m.view.getByRole("button", { name: "Edit" }));
    await m.settle();
    expect(selectSessionUi(m.client.get(), "s1").editing).toMatchObject({
      number: 2,
      messageId: "user-s11",
    });
  });

  it("shows only on the latest message, or nowhere, by setting", async () => {
    const last = await start({ promptHistory: { editButton: "last" } });
    await hover(last, "first question");
    expect(count(last)).toBe(0);
    await hover(last, "second question");
    expect(count(last)).toBe(1);
    const off = await start({ promptHistory: { editButton: "off" } });
    await hover(off, "second question");
    expect(count(off)).toBe(0);
  });

  it("sits on the footnote row under the bubble, so the bubble hugs its text", async () => {
    const m = await start({ promptHistory: { editButton: "last" } });
    await hover(m, "second question");
    const lines = m.view.frame().split("\n");
    const edit = lines.findIndex((l) => l.includes("\u270e"));
    const text = lines.findIndex((l) => l.includes("second question"));
    // The glyph sits below the words, past the bubble and one spacer row, not beside them.
    expect(edit).toBeGreaterThan(text);
    expect(lines[text]).not.toContain("\u270e");
    expect(edit - text).toBeLessThanOrEqual(3);
  });

  it("leaves your time on its edge when it appears", async () => {
    const m = await start({ promptHistory: { editButton: "last" } });
    // A message that arrives while watched has a time; the seeded ones are saved history.
    m.client.push({
      type: "message.started",
      sessionId: "s1",
      seq: 100,
      messageId: "user-late",
      role: "user",
    });
    m.client.push({
      type: "block.delta",
      sessionId: "s1",
      seq: 101,
      messageId: "user-late",
      blockId: "user-late:text",
      kind: "text",
      text: "third question",
    });
    m.client.flush();
    await m.settle();
    const end = (): number =>
      m.view
        .frame()
        .split("\n")
        .find((line) => line.includes("You"))
        ?.trimEnd().length ?? 0;
    const before = end();
    expect(before).toBeGreaterThan(0);
    await hover(m, "third question");
    expect(count(m)).toBe(1);
    expect(end()).toBe(before);
  });

  it("stays out of the minimal transcript, but keeps editing by command", async () => {
    const m = await start({ promptHistory: { editButton: "always" } }, "minimal");
    expect(m.view.frame()).toContain("second question");
    await hover(m, "second question");
    expect(count(m)).toBe(0);
    await m.actions.run("message.edit.last");
    await m.settle();
    expect(selectSessionUi(m.client.get(), "s1").editing).toMatchObject({ number: 2 });
    const full = await start({ promptHistory: { editButton: "always" } }, "full");
    await hover(full, "second question");
    expect(count(full)).toBe(1);
  });
});
