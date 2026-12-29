import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { eventually } from "../../../../helpers/eventually.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { extensionsUpgradeDone } from "../../../../../apps/sypi/src/config/domains/extensions.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createEffortOnce } from "../../../../../apps/sypi/src/features/effort/once.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { lateFeatures } from "../../../../../apps/sypi/src/late-features.ts";
import type {
  LibrarySession,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { lateRuntime } from "../../testing/late-session.ts";
import { configWith, mountFeature } from "../testing.tsx";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0).toReversed()) await undo();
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

const session = (id: string): LibrarySession => ({
  id,
  title: null,
  pinned: false,
  archived: false,
  profileId: "main",
  sequence: "1",
  revision: "1",
});

/**
 * The shipped late features of a setup finished before stats and panes moved out, over a session
 * whose runtime attaches when the test says so. `saved` is the runtime's session catalogue (absent:
 * the runtime keeps none); a message that reaches the runtime is saved into it as a new session.
 */
async function lateHome(saved: LibrarySession[] | undefined) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-upgrade-attach-"));
  const home = join(root, "home");
  const workspace = join(root, "work");
  mkdirSync(join(home, "config"), { recursive: true, mode: 0o700 });
  mkdirSync(join(workspace, ".sypi"), { recursive: true, mode: 0o700 });
  const settings = new Settings({ registry: SETTINGS, home, workspace, pollMs: 50 });
  cleanups.push(() => {
    settings.close();
    rmSync(root, { recursive: true, force: true });
  });
  const library: Partial<RuntimeControl> =
    saved === undefined
      ? {}
      : {
          send: (text) => {
            saved.push(session(text));
            return Promise.resolve({ ok: true });
          },
          library: {
            list: () => Promise.resolve(saved.slice()),
            update: () => Promise.resolve({ ok: false, reason: "not in this test" }),
          },
        };
  const offers = [STATS, PANES].map(({ id, version, description }) => ({
    id,
    version,
    description,
  }));
  const base = inMemoryExtensions(
    { "catalog:usage-insights": STATS, "catalog:panes": PANES },
    offers,
  );
  let lists = 0;
  const runtime = lateRuntime(workspace, library, {
    extensions: {
      ...base,
      list: async () => {
        const list = await base.list();
        lists += 1;
        return list;
      },
    },
  });
  const config = createStore<SypiConfig>(configWith({ onboarding: { done: true } }));
  const features = lateFeatures({
    settings,
    catalog: buildCatalog(builtinThemes()),
    home,
    session: runtime.switched,
    control: runtime.switched.control,
    effortOnce: createEffortOnce(),
    config,
    profiles: () => [],
    connected: runtime.ready,
  });
  const extensions = features.find((candidate) => candidate.id === "extensions");
  if (extensions === undefined) throw new Error("no extensions feature");
  const both: Feature = {
    id: "both",
    install: (context) => {
      const stops = [toastsFeature.install(context), extensions.install(context)];
      return () => stops.forEach((stop) => stop());
    },
  };
  const m = await mountFeature(both, ["toasts", "palette"], { config, columns: 120, rows: 40 });
  cleanups.push(() => m.view.unmount());
  return {
    ...m,
    runtime,
    /** The answer recorded for this and every later start; undefined while none was. */
    answered: () => settings.get(extensionsUpgradeDone, "global"),
    /** Nothing is decided before the package list arrives; after it, the decision has time to show. */
    listed: async () => {
      await eventually(() => expect(lists).toBeGreaterThan(0));
      await m.settle();
      await m.settle();
    },
  };
}

describe("moved packages notice on a runtime that attaches after the screen is up", () => {
  it("shows the notice to a home with earlier conversations once the runtime is there", async () => {
    const m = await lateHome([session("earlier")]);
    await m.settle();
    await m.runtime.attach();
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Review panes");
    });
    expect(m.view.frame()).toContain("Review usage-insights");
    expect(m.answered()).toBeUndefined();
  });

  it("stays quiet on a new home whose first message was sent while connecting, and records that", async () => {
    const saved: LibrarySession[] = [];
    const m = await lateHome(saved);
    await m.settle();
    void m.runtime.switched.control.send("first", [], []);
    await m.runtime.attach();
    await eventually(() => expect(m.answered()).toBe(true));
    // The message did reach the runtime: the catalogue holds it now, yet it is not an earlier chat.
    expect(saved.map((entry) => entry.id)).toEqual(["first"]);
    await m.settle();
    expect(m.view.frame()).not.toContain("Review panes");
  });

  it("decides nothing, and asks next start, when the runtime keeps no session catalogue", async () => {
    const m = await lateHome(undefined);
    await m.settle();
    await m.runtime.attach();
    await m.listed();
    expect(m.view.frame()).not.toContain("Review panes");
    expect(m.answered()).toBeUndefined();
  });
});
