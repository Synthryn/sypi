import { afterEach, expect, it } from "vitest";
import type { LibrarySession } from "../../../../apps/sypi/src/runtime/control.ts";
import { setRecentLoader } from "../../../../apps/sypi/src/shell/shell-client.ts";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { mountShell } from "./testing.tsx";
import { eventually } from "../../../helpers/eventually.ts";

let mounted: { readonly stop: () => Promise<void> } | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const saved = (id: string, title: string, hoursAgo: number): LibrarySession => ({
  id,
  title,
  pinned: false,
  archived: false,
  profileId: null,
  sequence: "1",
  revision: "1",
  updatedAt: Date.now() - hoursAgo * 3_600_000,
});

it("lists saved sessions with their age, and leaves archived ones out", async () => {
  const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 30 });
  mounted = t;
  setRecentLoader(t.app, () =>
    Promise.resolve([saved("a", "Auth fix", 2), { ...saved("b", "Old thing", 5), archived: true }]),
  );
  await eventually(async () => {
    await t.settle();
    expect(t.view.frame()).toMatch(/Auth fix\s+2h/u);
  });
  expect(t.view.frame()).not.toContain("Old thing");
});
