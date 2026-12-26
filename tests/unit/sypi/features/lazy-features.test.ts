import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createActionRegistry,
  type ActionRegistry,
} from "../../../../apps/sypi/src/actions/registry.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import type { Feature, FeatureContext } from "../../../../apps/sypi/src/features/feature.ts";
import {
  lazyAddresses,
  lazyHandoff,
  lazyMultiplexers,
  lazyOriginals,
  lazyReplay,
} from "../../../../apps/sypi/src/features/lazy-features.ts";
import { lazyExplorer } from "../../../../apps/sypi/src/features/explorer/lazy.ts";
import { lazyTour } from "../../../../apps/sypi/src/features/tour/lazy.ts";
import { lazySettings } from "../../../../apps/sypi/src/features/settings/lazy.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const root = (): string => {
  const made = mkdtempSync(join(tmpdir(), "sypi-lazy-"));
  roots.push(made);
  return made;
};

function context(actions: ActionRegistry = createActionRegistry()): FeatureContext {
  const config = createStore<SypiConfig>(testConfig());
  return {
    slots: createSlotRegistry(),
    client: createClientStore({ schedule: () => () => undefined }),
    app: createAppStore({
      themeId: config.get().theme.id,
      runtime: { profile: "Default", workspace: "/work/project" },
    }),
    config,
    actions,
  };
}

const control = {} as RuntimeControl;
const entries = (actions: ActionRegistry) =>
  actions
    .list()
    .map(({ id, title, slash, palette, owner }) => ({ id, title, slash, palette, owner }))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));

/** The real feature of each lazy one, built the way the client builds it. */
async function real(name: string, home: string): Promise<Feature> {
  switch (name) {
    case "explorer":
      return (await import("../../../../apps/sypi/src/features/explorer/index.tsx"))
        .explorerFeature;
    case "multiplexers":
      return (
        await import("../../../../apps/sypi/src/features/multiplexers/index.ts")
      ).multiplexersFeature();
    case "replay":
      return (await import("../../../../apps/sypi/src/features/session-replay/index.tsx"))
        .sessionReplay;
    case "addresses":
      return (
        await import("../../../../apps/sypi/src/features/addresses/index.tsx")
      ).addressesFeature({ control });
    case "handoff":
      return (await import("../../../../apps/sypi/src/features/handoff/index.tsx")).handoffFeature({
        control,
      });
    case "originals":
      return (
        await import("../../../../apps/sypi/src/features/originals/index.tsx")
      ).originalsFeature({ control });
    default: {
      const settings = new Settings({ registry: SETTINGS, home });
      return (await import("../../../../apps/sypi/src/features/tour/index.tsx")).tourFeature({
        settings,
      });
    }
  }
}

const home = root();
const lazy: Record<string, () => Feature> = {
  explorer: lazyExplorer,
  multiplexers: lazyMultiplexers,
  replay: lazyReplay,
  handoff: () => lazyHandoff({ control }),
  addresses: () => lazyAddresses({ control }),
  originals: () => lazyOriginals({ control }),
  tour: () => lazyTour({ settings: new Settings({ registry: SETTINGS, home }) }),
};

describe("lazy features", () => {
  for (const [name, make] of Object.entries(lazy)) {
    it(`${name}: its entries match the real feature's before and after it loads`, async () => {
      const wanted = createActionRegistry();
      const uninstall = (await real(name, home)).install(context(wanted));

      const actions = createActionRegistry();
      const stop = make().install(context(actions));
      expect(entries(actions)).toEqual(entries(wanted));

      const first = actions.list()[0];
      if (first === undefined) throw new Error("no entry");
      await actions.run(first.id);
      expect(entries(actions)).toEqual(entries(wanted));
      stop();
      expect(actions.list()).toEqual([]);
      uninstall();
    });
  }

  it("runs the action that loaded it", async () => {
    const actions = createActionRegistry();
    const stop = lazyReplay().install(context(actions));
    const before = actions.get("session.timeline");
    // The real feature answered (with its own refusal: the context has no session).
    expect(await actions.run("session.timeline")).toEqual({
      ok: false,
      reason: "There is no session .",
    });
    expect(actions.get("session.timeline")).not.toBe(before);
    stop();
  });

  it("settings: closing loads nothing, and an open pressed while it loads is not lost", async () => {
    const actions = createActionRegistry();
    actions.provide({ id: "settings.open", title: "Settings", run: () => undefined });
    const parts = context(actions);
    const stop = lazySettings({
      settings: new Settings({ registry: SETTINGS, home }),
      catalog: buildCatalog(builtinThemes()),
    }).install(parts);
    const shown = () => parts.slots.contributors("transcript").map((c) => c.owner);
    expect(await actions.run("settings.close")).toEqual({ ok: true });
    expect(shown()).toEqual([]);

    const first = actions.run("settings.open");
    const second = actions.run("settings.open");
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(shown()).toEqual(["settings"]);
    stop();
    expect(shown()).toEqual([]);
  });
});
