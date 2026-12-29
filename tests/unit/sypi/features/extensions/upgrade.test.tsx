import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import type { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { gate } from "../onboarding/harness.tsx";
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
const STATS = details("usage-insights", "Usage insights");
const PANES = details("panes", "Panes and split view");
const offers = [STATS, PANES].map(({ id, version, description }) => ({ id, version, description }));

interface Setup {
  readonly onboarded?: boolean;
  readonly installed?: readonly ExtensionDetails[];
  /** What the conversation history says when asked. */
  readonly history?: () => Promise<boolean>;
  /** Holds the package list, so the packages are still loading until it opens. */
  readonly loading?: Promise<void>;
  readonly answered?: boolean;
}

async function mount({
  onboarded = true,
  installed = [],
  history = async () => true,
  loading = Promise.resolve(),
  answered = false,
}: Setup = {}) {
  const written: string[] = [];
  const config = createStore<SypiConfig>(
    configWith({ onboarding: { done: onboarded }, extensions: { upgradeNoticeDone: answered } }),
  );
  // Saving the answer reaches the live settings, as the real store does.
  const settings = {
    set: (definition: { id: string }) => {
      written.push(definition.id);
      config.set((now) => ({ ...now, extensions: { ...now.extensions, upgradeNoticeDone: true } }));
      return { ok: true };
    },
  } as unknown as Settings;
  const base = inMemoryExtensions(
    { "catalog:usage-insights": STATS, "catalog:panes": PANES },
    offers,
    [],
    installed,
  );
  const changed = new Set<() => void>();
  let lists = 0;
  const source = {
    ...base,
    onChanged: (listener: () => void) => {
      changed.add(listener);
      return () => void changed.delete(listener);
    },
    list: async () => {
      await loading;
      const list = await base.list();
      lists += 1;
      return list;
    },
  };
  const feature: Feature = {
    id: "both",
    install: (context) => {
      const stops = [
        toastsFeature.install(context),
        extensionsFeature({ source, settings, hadHistory: history }).install(context),
      ];
      return () => stops.forEach((stop) => stop());
    },
  };
  const m = await mountFeature(feature, ["toasts", "palette"], {
    config,
    columns: 120,
    rows: 40,
  });
  unmount = () => m.view.unmount();
  await eventually(async () => {
    await m.settle();
    expect(m.actions.get(UPGRADE_REVIEW)).toBeDefined();
  });
  return {
    ...m,
    written,
    lists: () => lists,
    /** The package list changed on disk: the feature reads it again. */
    change: () => changed.forEach((listener) => listener()),
  };
}

describe("packages that moved out of the client", () => {
  it("offers the missing ones once to an existing setup, through the normal review", async () => {
    const m = await mount();
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Review panes");
    });
    expect(m.view.frame()).toContain("Review usage-insights");
    expect(m.view.frame()).toContain("Dismiss");
    expect(m.written).toEqual([]);

    await m.actions.run(UPGRADE_REVIEW, "panes");
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Panes and split view");
    });
    expect(m.written).toEqual(["extensions.upgradeNoticeDone"]);
    // Nothing was installed by asking for the review.
    expect(m.view.frame()).toContain("Install");
  });

  it("stays quiet on a home that never held a conversation, and records that", async () => {
    const fresh = await mount({ history: async () => false });
    await eventually(() => expect(fresh.written).toEqual(["extensions.upgradeNoticeDone"]));
    expect(fresh.view.frame()).not.toContain("Review panes");
  });

  it("remembers a dismissal", async () => {
    const m = await mount();
    await m.actions.run(UPGRADE_DISMISS);
    expect(m.written).toEqual(["extensions.upgradeNoticeDone"]);
  });

  it("stays quiet on a first run and when both are installed, and records that", async () => {
    const first = await mount({ onboarded: false });
    await eventually(() => expect(first.written).toEqual(["extensions.upgradeNoticeDone"]));
    expect(first.view.frame()).not.toContain("Review panes");
    await unmount?.();
    const has = await mount({ installed: [STATS, PANES] });
    await eventually(() => expect(has.written).toEqual(["extensions.upgradeNoticeDone"]));
    expect(has.view.frame()).not.toContain("Review panes");
  });

  it("counts an installed stats package as the page it now ships in", async () => {
    const m = await mount({ installed: [details("stats", "Usage stats"), PANES] });
    await eventually(() => expect(m.written).toEqual(["extensions.upgradeNoticeDone"]));
    expect(m.view.frame()).not.toContain("Review usage-insights");
  });

  it("stays quiet on a new home whose first chat ends before the packages finish loading", async () => {
    const packages = gate();
    let conversations = 0;
    const m = await mount({ history: async () => conversations > 0, loading: packages.promise });
    conversations = 1; // This run's own first turn is saved while the list is still held.
    packages.resolve();
    await eventually(async () => {
      await m.settle();
      expect(m.written).toEqual(["extensions.upgradeNoticeDone"]);
    });
    expect(m.view.frame()).not.toContain("Review panes");
  });

  it("shows the notice once to a home with earlier conversations, however often the list changes", async () => {
    const packages = gate();
    const m = await mount({ loading: packages.promise });
    packages.resolve();
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Review panes");
    });
    m.change();
    await eventually(() => expect(m.lists()).toBe(2));
    await m.settle();
    expect(m.view.frame().split("Review panes")).toHaveLength(2);
  });

  it("does not offer again, or read the history, once the notice was answered", async () => {
    let asked = 0;
    const m = await mount({
      answered: true,
      history: async () => {
        asked += 1;
        return true;
      },
    });
    await eventually(() => expect(m.lists()).toBe(1));
    await m.settle();
    expect(m.view.frame()).not.toContain("Review panes");
    expect(asked).toBe(0);
    expect(m.written).toEqual([]);
  });

  it("does not show the notice when it is dismissed while the history is still being read", async () => {
    const reading = gate();
    const m = await mount({ history: () => reading.promise.then(() => true) });
    await eventually(() => expect(m.lists()).toBe(1));
    await m.actions.run(UPGRADE_DISMISS);
    reading.resolve();
    await m.settle();
    await m.settle();
    expect(m.written).toEqual(["extensions.upgradeNoticeDone"]);
    expect(m.view.frame()).not.toContain("Review panes");
  });

  it("asks again next start when the history cannot be read", async () => {
    const m = await mount({ history: () => Promise.reject(new Error("runtime gone")) });
    await eventually(() => expect(m.lists()).toBe(1));
    await m.settle();
    await m.settle();
    expect(m.written).toEqual([]);
    expect(m.view.frame()).not.toContain("Review panes");
  });
});
