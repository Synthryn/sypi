import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createActionRegistry, type ActionRegistry } from "../actions/registry.ts";
import { SETTINGS } from "../config/definitions.ts";
import type { SypiConfig } from "../config/schema.ts";
import { Settings } from "../config/settings.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import { createSlotRegistry } from "../slots/registry.ts";
import { createAppStore } from "../state/app-state.ts";
import { createClientStore } from "../state/client-store.ts";
import { createStore } from "../state/create-store.ts";
import { testConfig } from "../testing/settings.ts";
import type { Feature, FeatureContext } from "./feature.ts";
import {
  lazyHandoff,
  lazyMultiplexers,
  lazyOriginals,
  lazyPanes,
  lazyReplay,
  lazySplit,
  lazyStats,
} from "./lazy-features.ts";
import { lazyExplorer } from "./explorer/lazy.ts";
import { lazyTour } from "./tour/lazy.ts";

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
      return (await import("./explorer/index.tsx")).explorerFeature;
    case "panes":
      return (await import("./panes/index.tsx")).panesFeature;
    case "multiplexers":
      return (await import("./multiplexers/index.ts")).multiplexersFeature();
    case "replay":
      return (await import("./session-replay/index.tsx")).sessionReplay;
    case "handoff":
      return (await import("./handoff/index.tsx")).handoffFeature({ control });
    case "split":
      return (await import("./split/index.tsx")).splitFeature({ control });
    case "originals":
      return (await import("./originals/index.tsx")).originalsFeature({ control });
    case "stats": {
      const { fileStorage } = await import("./stats/file-storage.ts");
      return (await import("./stats/index.tsx")).statsFeature({
        control,
        storage: fileStorage(join(home, "stats-ledger.json")),
      });
    }
    default: {
      const settings = new Settings({ registry: SETTINGS, home });
      return (await import("./tour/index.tsx")).tourFeature({ settings, auto: true });
    }
  }
}

const home = root();
const lazy: Record<string, () => Feature> = {
  panes: lazyPanes,
  explorer: lazyExplorer,
  multiplexers: lazyMultiplexers,
  replay: lazyReplay,
  handoff: () => lazyHandoff({ control }),
  split: () => lazySplit({ control }),
  originals: () => lazyOriginals({ control }),
  stats: () => lazyStats({ control, home }),
  tour: () => lazyTour({ settings: new Settings({ registry: SETTINGS, home }), auto: true }),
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
    const stop = lazySplit({ control }).install(context(actions));
    const before = actions.get("split.toggle");
    expect(await actions.run("split.toggle")).toEqual({ ok: true });
    expect(actions.get("split.toggle")).not.toBe(before);
    stop();
  });
});
