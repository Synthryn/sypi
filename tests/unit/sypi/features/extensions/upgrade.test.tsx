import { afterEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { mountFeature } from "../testing.tsx";
import { extensionsFeature } from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import {
  UPGRADE_DISMISS,
  UPGRADE_REVIEW,
} from "../../../../../apps/sypi/src/features/extensions/upgrade.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const details = (id: string, name: string): ExtensionDetails => ({
  id,
  name,
  version: "1.0.0",
  description: "",
  permissions: { mode: "required", capabilities: [] },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
});
const STATS = details("stats", "Usage stats");
const PANES = details("panes", "Panes and split view");
const offers = [STATS, PANES].map(({ id, version, description }) => ({ id, version, description }));

async function mount(
  onboarded: boolean,
  installed: readonly ExtensionDetails[] = [],
  history = true,
) {
  const written: string[] = [];
  const settings = {
    set: (definition: { id: string }) => {
      written.push(definition.id);
      return { ok: true };
    },
  } as unknown as Settings;
  const source = inMemoryExtensions(
    { "catalog:stats": STATS, "catalog:panes": PANES },
    offers,
    [],
    installed,
  );
  const feature: Feature = {
    id: "both",
    install: (context) => {
      const stops = [
        toastsFeature.install(context),
        extensionsFeature({ source, settings, hadHistory: async () => history }).install(context),
      ];
      return () => stops.forEach((stop) => stop());
    },
  };
  const m = await mountFeature(feature, ["toasts", "palette"], {
    settings: { onboarding: { done: onboarded } },
    columns: 120,
    rows: 40,
  });
  unmount = () => m.view.unmount();
  await vi.waitFor(async () => {
    await m.settle();
    expect(m.actions.get(UPGRADE_REVIEW)).toBeDefined();
  });
  return { ...m, written };
}

describe("packages that moved out of the client", () => {
  it("offers the missing ones once to an existing setup, through the normal review", async () => {
    const m = await mount(true);
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Review panes");
    });
    expect(m.view.frame()).toContain("Review stats");
    expect(m.view.frame()).toContain("Dismiss");
    expect(m.written).toEqual([]);

    await m.actions.run(UPGRADE_REVIEW, "panes");
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Panes and split view");
    });
    expect(m.written).toEqual(["extensions.upgradeNoticeDone"]);
    // Nothing was installed by asking for the review.
    expect(m.view.frame()).toContain("Install");
  });

  it("stays quiet on a home that never held a conversation, and records that", async () => {
    const fresh = await mount(true, [], false);
    await vi.waitFor(() => expect(fresh.written).toEqual(["extensions.upgradeNoticeDone"]));
    expect(fresh.view.frame()).not.toContain("Review panes");
  });

  it("remembers a dismissal", async () => {
    const m = await mount(true);
    await m.actions.run(UPGRADE_DISMISS);
    expect(m.written).toEqual(["extensions.upgradeNoticeDone"]);
  });

  it("stays quiet on a first run and when both are installed, and records that", async () => {
    const first = await mount(false);
    await vi.waitFor(() => expect(first.written).toEqual(["extensions.upgradeNoticeDone"]));
    expect(first.view.frame()).not.toContain("Review panes");
    await unmount?.();
    const has = await mount(true, [STATS, PANES]);
    await vi.waitFor(() => expect(has.written).toEqual(["extensions.upgradeNoticeDone"]));
    expect(has.view.frame()).not.toContain("Review panes");
  });
});
