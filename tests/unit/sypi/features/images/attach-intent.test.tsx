import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { mount } from "../composer/harness.tsx";
import {
  parseIntent,
  runIntent,
} from "../../../../../apps/sypi/src/features/plugin-views/intents.ts";

let dir = "";
let shot = "";
let notes = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sypi-attach-"));
  shot = join(dir, "shot-1.png");
  notes = join(dir, "notes.png");
  writeFileSync(shot, samplePng(80, 50));
  writeFileSync(notes, "plain text, not a picture");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const noShare = {
  packageId: "files",
  payloads: new Map<string, string>(),
  readText: async () => ({ ok: false as const, reason: "none" }),
  pending: { current: undefined },
};

const intentOf = (path: string) => {
  const intent = parseIntent(`client:attach:${path}`);
  if (intent === undefined) throw new Error("not an intent");
  return intent;
};

it("a package's attach button puts the picture on the unsent message as a chip", async () => {
  const m = await mount({}, { images: {} });
  try {
    m.client.switchSession("s1");
    const said = await runIntent(intentOf(shot), {
      client: m.client,
      actions: m.actions,
      copy: () => undefined,
      ...noShare,
      labels: m.configStore.get().pluginViews,
    });
    await m.settle();
    expect(said).toBe("Attached to your message");
    expect(m.view.frame()).toContain("shot-1.png 80x50");
    // The attachment stays a draft: nothing was sent.
    expect(m.sent).toEqual([]);
  } finally {
    await m.view.unmount();
  }
});

it("a file that is not a picture, or a missing one, is refused with the reason", async () => {
  const m = await mount({}, { images: {} });
  try {
    m.client.switchSession("s1");
    const labels = m.configStore.get().pluginViews;
    const run = (path: string) =>
      runIntent(intentOf(path), {
        client: m.client,
        actions: m.actions,
        copy: () => undefined,
        ...noShare,
        labels,
      });
    expect(await run(notes)).toContain("notes.png");
    expect(await run(join(dir, "gone.png"))).toContain("does not exist");
    expect(m.intake?.drafts.get()).toEqual({});
  } finally {
    await m.view.unmount();
  }
});

it("the attached text is a setting", async () => {
  const m = await mount({ pluginViews: { attachedText: "Picture added" } }, { images: {} });
  try {
    m.client.switchSession("s1");
    const said = await runIntent(intentOf(shot), {
      client: m.client,
      actions: m.actions,
      copy: () => undefined,
      ...noShare,
      labels: m.configStore.get().pluginViews,
    });
    expect(said).toBe("Picture added");
  } finally {
    await m.view.unmount();
  }
});
