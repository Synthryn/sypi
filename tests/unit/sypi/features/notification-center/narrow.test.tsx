import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import { announceNotice } from "../../../../../apps/sypi/src/features/notifications/observers.ts";
import { notificationCenter } from "../../../../../apps/sypi/src/features/notification-center/index.tsx";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";

const stack: Feature = {
  id: "stack",
  install(context) {
    const undo = [toastsFeature, notificationCenter].map((f) => f.install(context));
    return () => undo.toReversed().forEach((step) => step());
  },
};

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function opened(columns: number) {
  const t = await mountFeature(stack, ["toasts", "palette"], { columns, rows: 30 });
  unmount = () => t.view.unmount();
  announceNotice(t.app, {
    event: "runFinished",
    title: "Run finished",
    body: "The agent is done.",
    sessionId: "s1",
  });
  await t.actions.run("center.open");
  await t.settle();
  return t;
}

describe("the notification center on a narrow window", () => {
  it("keeps both filters and every action button", async () => {
    const t = await opened(40);
    const frame = t.view.frame();
    for (const word of ["Source: All sources", "Severity: All severities"]) {
      expect(frame).toContain(word);
    }
    for (const name of ["Mark all read", "Clear", "Do not disturb", "Close"]) {
      expect(t.view.getByRole("button", { name })).toBeDefined();
    }
  });

  it("names its three actions in words where there is room, and only by icon on a phone", async () => {
    const wide = (await opened(120)).view.frame();
    for (const word of ["Mark all read", "Clear", "Do not disturb"]) expect(wide).toContain(word);
    await unmount?.();
    const narrow = (await opened(40)).view.frame();
    for (const word of ["Mark all read", "Do not disturb"]) expect(narrow).not.toContain(word);
  });

  it.each([40, 120])("puts the time under the message at %i columns", async (columns) => {
    const lines = (await opened(columns)).view.frame().split("\n");
    const at = lines.findIndex((line) => line.includes("The agent is done."));
    expect(lines[at + 1]).toMatch(/\d{1,2}:\d{2}/u);
  });
});
