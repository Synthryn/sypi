import { showFocus } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import {
  inMemoryExtensions,
  type ExtensionData,
  type ExtensionDetails,
  type ExtensionReview,
  type ExtensionsSource,
  type ExtensionUpdateProgress,
  type RemoveOptions,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { configWith, mountFeature } from "../testing.tsx";
import {
  fakeViews,
  layoutRecord,
  componentRecord,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { createPluginProfile } from "../../../../../apps/sypi/src/features/extensions/profile.ts";
import { inMemoryPluginProfile, framesWhileScrolling } from "./harness.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const CLOCK: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [{ name: "status", description: "Show the status" }],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

interface Extras {
  update?: ExtensionUpdateProgress;
  data?: ExtensionData;
  collisions?: ExtensionReview["collisions"];
}

/** The in-memory source with what only a real runtime reports laid over it, and a log of calls. */
function source(extras: Extras = {}, installed: readonly ExtensionDetails[] = []) {
  const base = inMemoryExtensions({ "/ext/clock": CLOCK }, [], [], installed);
  const settled: string[] = [];
  const removed: (RemoveOptions | undefined)[] = [];
  const watchers = new Set<() => void>();
  const wrapped: ExtensionsSource = {
    ...base,
    async list() {
      const listing = await base.list();
      if (!listing.ok) return listing;
      return {
        ...listing,
        installed: listing.installed.map((item) => ({
          ...item,
          ...(extras.update === undefined ? {} : { update: extras.update }),
          ...(extras.data === undefined ? {} : { data: extras.data }),
        })),
      };
    },
    async review(target) {
      const result = await base.review(target);
      return result.ok
        ? {
            ok: true,
            review: {
              ...result.review,
              ...(extras.collisions === undefined ? {} : { collisions: extras.collisions }),
            },
          }
        : result;
    },
    remove(id, options) {
      removed.push(options);
      return base.remove(id, options);
    },
    onChanged(listener) {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    settleUpdate(_id, mode) {
      settled.push(mode);
      return Promise.resolve({ ok: true });
    },
  };
  return {
    source: wrapped,
    extras,
    settled,
    removed,
    /** The source reports a change, as a runtime does: the manager reads the list again. */
    changed: () => watchers.forEach((listener) => listener()),
  };
}

async function mount(
  held: ReturnType<typeof source>,
  settings: Record<string, Record<string, unknown>> = {},
  profile?: ReturnType<typeof inMemoryPluginProfile>,
  views = fakeViews(),
) {
  const m = await mountFeature(
    extensionsFeature({
      source: held.source,
      ...(profile === undefined ? {} : { profile: { source: profile, views: views.views } }),
    }),
    ["palette"],
    { settings: { progress: { reduceMotion: true }, ...settings }, columns: 110, rows: 50 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  return { ...m, views };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
const install = async (m: Mounted) => {
  await press(m, /^Install from path…$/u);
  await m.view.user.keyboard("/ext/clock");
  await m.settle();
  await press(m, /^Review$/u);
  await press(m, /^Install and enable$/u);
};

describe("update progress", () => {
  it("offers draining by pointer and cancelling by keyboard, and reads the cleanup note when done", async () => {
    const held = source({ update: { state: "draining", runs: 2, writers: 1 } });
    // No polling: a list read again every 20 ms keeps the page redrawing under the keys.
    const m = await mount(held, { extensionOps: { pollMs: 0 } });
    await install(m);
    expect(m.view.frame()).toContain("Installed Clock 1.0.0");
    expect(m.view.frame()).toContain("Clock 1.0.0 is on; the old version is still finishing");
    expect(m.view.frame()).not.toContain("retained runs");
    await press(m, /^Show update details$/u);
    expect(m.view.frame()).toContain("Update: draining; retained runs: 2; writers: 1");
    await press(m, /^Hide update details$/u);
    expect(m.view.frame()).not.toContain("retained runs");
    await press(m, /^Drain old work$/u);
    expect(held.settled).toEqual(["drain"]);
    // Keyboard: the pointer press left focus on Drain; Tab moves to Cancel and Enter presses it.
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}{Enter}");
    await m.settle();
    expect(held.settled.at(-1)).toBe("cancel");
    // Once done, a cleanup problem is a note, not a refusal; the source reports the change.
    held.extras.update = { state: "done", runs: 0, writers: 0, reason: "cleanup failed" };
    held.changed();
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Committed cleanup: cleanup failed");
    expect(frame).not.toContain("Refused: cleanup failed");
    expect(frame).not.toContain("Drain old work");
  });

  it("reads progress again by itself until it is done", async () => {
    const held = source({ update: { state: "draining", runs: 2, writers: 1 } }, [CLOCK]);
    // Polling stays off while the page is driven, as above, and is switched on once to watch it end.
    const m = await mount(held, { extensionOps: { pollMs: 60_000 } });
    expect(m.view.frame()).toContain("Drain old work");
    // 200 ms, not 20: a redraw costs more than 20 ms under load, and a faster poll starves the wait.
    m.config.set((c) => ({ ...c, extensionOps: { ...c.extensionOps, pollMs: 200 } }));
    held.changed();
    await m.settle();
    held.extras.update = { state: "done", runs: 0, writers: 0, reason: "cleanup failed" };
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Committed cleanup: cleanup failed");
    });
    expect(m.view.frame()).not.toContain("Drain old work");
  });

  it("a refused update says so, and the wording follows the settings", async () => {
    const held = source(
      { update: { state: "refused", runs: 0, writers: 0, reason: "bad digest" } },
      [CLOCK],
    );
    const m = await mount(held, { extensionOps: { refusedNote: "No: {reason}", pollMs: 0 } });
    expect(m.view.frame()).toContain("No: bad digest");
    expect(m.view.frame()).not.toContain("Committed cleanup");
  });

  it("the draining update's labels follow the settings", async () => {
    const draining = source({ update: { state: "draining", runs: 1, writers: 0 } }, [CLOCK]);
    const d = await mount(draining, {
      extensionOps: { drainLabel: "Wait for it", updateProgress: "{state}: {runs}/{writers}" },
    });
    await press(d, /^Show update details$/u);
    expect(d.view.frame()).toContain("draining: 1/0");
    expect(d.view.frame()).toContain("Wait for it");
  });
});

describe("removing a package and its data", () => {
  const data: ExtensionData = {
    namespaces: [{ profile: "work", namespace: "notes" }],
    unattributed: true,
  };

  it("discloses where the data is, asks again, and only then deletes it", async () => {
    const held = source({ data }, [CLOCK]);
    const m = await mount(held);
    // The card carries one quiet Remove; deleting the data is offered only once removal is asked.
    expect(m.view.frame()).not.toContain("Remove and delete package data");
    await press(m, /^Uninstall$/u);
    expect(held.removed).toEqual([]);
    await press(m, /^Remove and delete package data$/u);
    const frame = m.view.frame();
    expect(frame).toContain("Profile work: namespace notes");
    expect(frame).toContain("Some stored data belongs to no profile");
    expect(held.removed).toEqual([]);
    // Backing out leaves everything; the plain Remove keeps the data.
    await press(m, /^Cancel$/u);
    expect(held.removed).toEqual([]);
    await press(m, /^Uninstall$/u);
    await press(m, /^Remove and delete package data$/u);
    await press(m, /^Confirm remove and delete data \(drain\)$/u);
    expect(held.removed).toEqual([{ purge: true }]);
    expect(m.view.frame()).toContain("Package removed and package data deleted");
    expect(m.view.frame()).toContain("No plugins installed.");
  });

  it("plain removal keeps the data and the confirmation wording follows the settings", async () => {
    const held = source({ data }, [CLOCK]);
    const m = await mount(held, {
      extensions: { settleMode: "cancel" },
      extensionOps: { confirmDelete: "Wipe it ({mode})", removedKept: "Gone, data kept" },
    });
    await press(m, /^Uninstall$/u);
    await press(m, /^Remove and delete package data$/u);
    expect(m.view.frame()).toContain("Wipe it (cancel)");
    await press(m, /^Cancel$/u);
    await press(m, /^Uninstall$/u);
    await press(m, /Yes, remove/u);
    expect(held.removed).toEqual([undefined]);
    expect(m.view.frame()).toContain("Gone, data kept");
  });
});

describe("command collisions", () => {
  it("are disclosed in the review, before anything is installed", async () => {
    const held = source({
      collisions: [{ profile: "work", name: "status", owners: ["fixture/neighbor:status"] }],
    });
    const m = await mount(held, { extensionOps: { collisionHeading: "Name clash" } });
    await press(m, /^Install from path…$/u);
    await m.view.user.keyboard("/ext/clock");
    await m.settle();
    await press(m, /^Review$/u);
    const frame = await framesWhileScrolling(m.view, m.settle, "Permissions");
    expect(frame).toContain("Name clash");
    expect(frame).toContain("profile work: /status also offered by fixture/neighbor:status");
    expect(await held.source.list()).toMatchObject({ ok: true, installed: [] });
    const quiet = await mount(source());
    await press(quiet, /^Install from path…$/u);
    await quiet.view.user.keyboard("/ext/clock");
    await quiet.settle();
    await press(quiet, /^Review$/u);
    expect(quiet.view.frame()).not.toContain("Active command name collision");
  });
});

describe("plugin order and layout", () => {
  const a = { origin: "fixture", packageId: "first" };
  const b = { origin: "fixture", packageId: "second" };

  it("exposes order conflicts and keeps edits in the profile draft until saved", async () => {
    const profile = inMemoryPluginProfile({ order: [b, a], available: [a] });
    const m = await mount(source(), {}, profile);
    const frame = m.view.frame();
    expect(frame).toContain("Unavailable plugin: fixture/second");
    expect(frame).toContain("Resolved order: fixture/first");
    const available = inMemoryPluginProfile({ order: [], available: [a, b] });
    const n = await mount(source(), {}, available);
    expect(n.view.frame()).toContain("No order conflicts");
    // Moves the first row later by keyboard: the draft holds the new order, nothing is saved.
    await showFocus(n.view.user);
    await n.view.user.keyboard("{Tab}{Tab}{Tab}{Enter}");
    await n.settle();
    expect(n.view.frame()).toContain("Resolved order: fixture/second → fixture/first");
    await press(n, /^Apply plugin order to draft$/u);
    expect(n.view.frame()).toContain("Plugin order updated in draft");
    expect(await available.order()).toMatchObject({ ok: true, order: [b, a] });
    expect(available.saved().order).toEqual([]);
    await press(n, /^Save profile changes$/u);
    expect(available.saved().order).toEqual([b, a]);
    expect(n.view.frame()).toContain("Profile saved");
  });

  it("registered layout controls keep the draft and refuse retired registrations", async () => {
    const profile = inMemoryPluginProfile();
    const views = fakeViews();
    views.set({
      records: [layoutRecord("panels", "one", ["body"]), componentRecord("panels", "body", "BODY")],
    });
    const m = await mount(source(), {}, profile, views);
    expect(m.view.frame()).toContain("panels/one");
    expect(m.view.frame()).toContain("not placed");
    await press(m, /^Right$/u);
    expect(m.view.frame()).toContain("right");
    expect(m.view.frame()).toContain("Unsaved layout changes");
    const placed = await profile.layout();
    expect(placed.ok && placed.layout).toEqual([
      {
        slot: "right",
        contents: [{ origin: "fixture", packageId: "panels", contributionId: "one" }],
        collapsed: false,
      },
    ]);

    // The package is replaced by a newer generation: the old registration is gone, so a control
    // that still names it is refused and the draft is untouched.
    const retired = { origin: "fixture", packageId: "panels", contributionId: "one" };
    views.set({ records: [] });
    await m.settle();
    expect(m.view.frame()).toContain("No plugin layouts registered");
    const model = createPluginProfile(profile, views.views, () => configWith({}).extensionOps);
    await model.load();
    await model.place(retired, "left");
    expect(model.state.get().error).toBe(configWith({}).extensionOps.layoutRetired);
    expect(model.state.get().layout).toEqual(placed.ok ? placed.layout : []);
    expect(profile.dirty()).toBe(true);
  });

  it("the layout wording follows the settings", async () => {
    const views = fakeViews();
    views.set({ records: [layoutRecord("panels", "one", [])] });
    const m = await mount(
      source(),
      { extensionOps: { layoutRight: "To the right" } },
      inMemoryPluginProfile(),
      views,
    );
    expect(m.view.frame()).toContain("To the right");
  });
});
