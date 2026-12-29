import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSlash } from "../../../../apps/sypi/src/features/composer/model.ts";
import { defaultMeta, registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { buildCatalog as buildActions } from "../../../../apps/sypi/src/actions/catalog.ts";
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
  lazyArrivals,
  lazyAddresses,
  lazyChangesReview,
  lazyFindBar,
  lazyForgeSetup,
  lazyHandoff,
  lazyHttpSetup,
  lazyInstructions,
  lazyMemory,
  lazyOnboarding,
  lazyProfiles,
  lazyTrackerSetup,
  lazyUsage,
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
// Sources these features hand on: whatever an opened page reads from one never answers.
// A call that takes a listener returns its unsubscribe; every other one is a read that never ends.
const silent = (): object =>
  new Proxy(() => {}, {
    get: (_, key) => (key === "then" ? undefined : silent()),
    apply: (_, __, [first]: unknown[]) =>
      typeof first === "function" ? () => {} : new Promise(() => {}),
  });
const nothing = silent() as never;
const setup = { destinations: nothing, editor: nothing, extensions: nothing };
const onboarding = (home: string) => ({
  settings: new Settings({ registry: SETTINGS, home }),
  themes: () => [],
  admin: nothing,
  extensions: nothing,
  models: nothing,
});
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
    case "changes":
      return (
        await import("../../../../apps/sypi/src/features/changes-review/index.tsx")
      ).changesReviewFeature({ home });
    case "find":
      return (await import("../../../../apps/sypi/src/features/find-bar/index.tsx")).findBarFeature;
    case "instructions":
      return (
        await import("../../../../apps/sypi/src/features/instructions/index.tsx")
      ).instructionsFeature({ control, admin: nothing });
    case "usage":
      return (await import("../../../../apps/sypi/src/features/usage/index.tsx")).usageFeature({
        control,
      });
    case "memory":
      return (await import("../../../../apps/sypi/src/features/memory/index.ts")).memoryFeature({
        source: nothing,
      });
    case "forge":
      return (
        await import("../../../../apps/sypi/src/features/forge-setup/index.tsx")
      ).forgeSetupFeature(setup);
    case "tracker":
      return (
        await import("../../../../apps/sypi/src/features/tracker-setup/index.tsx")
      ).trackerSetupFeature(setup);
    case "http":
      return (
        await import("../../../../apps/sypi/src/features/http-setup/index.tsx")
      ).httpSetupFeature(setup);
    case "profiles":
      return (
        await import("../../../../apps/sypi/src/features/profiles/index.tsx")
      ).profilesFeature({
        settings: new Settings({ registry: SETTINGS, home }),
        home,
        admin: nothing,
      });
    case "onboarding":
      return (
        await import("../../../../apps/sypi/src/features/onboarding/index.tsx")
      ).onboardingFeature({ ...onboarding(home), auto: false });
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
  changes: () => lazyChangesReview({ home }),
  find: lazyFindBar,
  instructions: () => lazyInstructions({ control, admin: nothing }),
  usage: () => lazyUsage({ control }),
  memory: () => lazyMemory({ source: nothing }),
  forge: () => lazyForgeSetup(setup),
  tracker: () => lazyTrackerSetup(setup),
  http: () => lazyHttpSetup(setup),
  profiles: () =>
    lazyProfiles({
      settings: new Settings({ registry: SETTINGS, home }),
      home,
      admin: nothing,
    }),
  onboarding: () => lazyOnboarding(onboarding(home)),
  tour: () => lazyTour({ settings: new Settings({ registry: SETTINGS, home }) }),
};

/** The default actions these features only give a handler to, as the client registers them. */
function declaredActions(): ActionRegistry {
  const actions = createActionRegistry();
  actions.register({ id: "find.open", title: "Find in conversation", run: () => undefined });
  actions.register({ id: "profile.pick", title: "Choose profile", run: () => undefined });
  return actions;
}

describe("lazy features", () => {
  for (const [name, make] of Object.entries(lazy)) {
    it(`${name}: its entries match the real feature's before and after it loads`, async () => {
      const wanted = declaredActions();
      const uninstall = (await real(name, home)).install(context(wanted));

      const actions = declaredActions();
      const stop = make().install(context(actions));
      expect(entries(actions)).toEqual(entries(wanted));

      const own = actions.list().find((a) => declaredActions().get(a.id) === undefined);
      const first = own ?? actions.get(name === "find" ? "find.open" : "profile.pick");
      if (first === undefined) throw new Error("no entry");
      // The action itself may wait for a source that never answers; loading replaces its entry.
      const lazyEntry = actions.get(first.id);
      void actions.run(first.id);
      await vi.waitFor(() => expect(actions.get(first.id)).not.toBe(lazyEntry), 30_000);
      expect(entries(actions)).toEqual(entries(wanted));
      stop();
      expect(entries(actions)).toEqual(entries(declaredActions()));
      uninstall();
    });
  }

  it("keeps a key press and a slash command that come before the late features", async () => {
    const parts = context();
    const { actions, app, config } = parts;
    const catalog = buildCatalog(builtinThemes());
    registerDefaultActions(actions, { store: app, catalog, exit: () => undefined });
    const ran: string[] = [];
    // One action the client declares (it has a key) and one only the late feature knows.
    const late: Feature = {
      id: "late",
      install({ actions: into }) {
        const undo = [
          into.provide({ id: "settings.open", run: () => void ran.push("key") }),
          into.provide({
            id: "late.only",
            title: "Late only",
            slash: ["late-only"],
            run: () => void ran.push("slash"),
          }),
        ];
        return () => undo.forEach((step) => step());
      },
    };
    let painted!: () => void;
    const arrivals = lazyArrivals(
      parts,
      new Promise<void>((resolve) => (painted = resolve)),
      async () => [late],
    );

    const typed = resolveSlash(
      "late-only",
      buildActions(defaultMeta(config.get().keys)),
      actions,
      config.get().actions,
    ).then((found) => found && actions.run(found.id));
    expect(ran).toEqual([]);
    const pressed = actions.run("settings.open");
    painted();
    await Promise.all([typed, pressed]);
    expect(ran.toSorted()).toEqual(["key", "slash"]);
    arrivals.stop();
  });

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
