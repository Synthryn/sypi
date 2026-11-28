import { afterEach, describe, expect, it } from "vitest";
import { createTranscriptFeature } from "../transcript/index.ts";
import type { Feature } from "../feature.ts";
import { mountFeature } from "../testing.tsx";
import { selectSessionUi } from "../../state/selectors.ts";
import { seed } from "./harness.tsx";
import { promptHistoryFeature } from "./index.tsx";
import type { RuntimeControl } from "../../runtime/control.ts";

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

const count = (frame: string): number => frame.split("Edit").length - 1;

describe("the Edit button", () => {
  it("sits under each message of yours", async () => {
    const m = await start();
    expect(count(m.view.frame())).toBe(2);
  });

  it("puts the message it belongs to in the composer when pressed", async () => {
    const m = await start({ promptHistory: { editButton: "last" } });
    await m.view.user.press(m.view.getByText("Edit", { exact: true }));
    await m.settle();
    expect(selectSessionUi(m.client.get(), "s1").editing).toMatchObject({
      number: 2,
      messageId: "user-s11",
    });
  });

  it("shows only on the latest message, or nowhere, by setting", async () => {
    const last = await start({ promptHistory: { editButton: "last" } });
    expect(count(last.view.frame())).toBe(1);
    const off = await start({ promptHistory: { editButton: "off" } });
    expect(count(off.view.frame())).toBe(0);
  });
});
