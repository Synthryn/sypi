import { afterEach, describe, expect, it } from "vitest";
import { createTranscriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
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

async function start(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(both, ["transcript"], { settings, rows: 30 });
  mounts.push(m);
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

describe("the Edit button", () => {
  it("sits under each message of yours", async () => {
    const m = await start();
    expect(count(m)).toBe(2);
  });

  it("puts the message it belongs to in the composer when pressed", async () => {
    const m = await start({ promptHistory: { editButton: "last" } });
    await m.view.user.press(m.view.getByRole("button", { name: "Edit" }));
    await m.settle();
    expect(selectSessionUi(m.client.get(), "s1").editing).toMatchObject({
      number: 2,
      messageId: "user-s11",
    });
  });

  it("shows only on the latest message, or nowhere, by setting", async () => {
    const last = await start({ promptHistory: { editButton: "last" } });
    expect(count(last)).toBe(1);
    const off = await start({ promptHistory: { editButton: "off" } });
    expect(count(off)).toBe(0);
  });

  it("sits on the footnote row under the bubble, so the bubble hugs its text", async () => {
    const m = await start({ promptHistory: { editButton: "last" } });
    const lines = m.view.frame().split("\n");
    const edit = lines.findIndex((l) => l.includes("\u270e"));
    const text = lines.findIndex((l) => l.includes("second question"));
    // The glyph is below the words, not beside them, with one spacer row (DESIGN.md: the footnote
    // clears the bubble) and none of the bubble itself between.
    expect(edit).toBeGreaterThan(text);
    expect(lines[text]).not.toContain("\u270e");
    expect(edit - text).toBeLessThanOrEqual(3);
  });
});
