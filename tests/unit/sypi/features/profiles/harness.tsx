import { toolSwitches } from "../grants/switches.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { mountFeature } from "../testing.tsx";
import { inMemoryDestinations } from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { inMemoryGrants } from "../../../../../apps/sypi/src/runtime/grants.ts";
import type { ProfileAdmin } from "../../../../../apps/sypi/src/runtime/profile-admin.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import {
  inMemoryTransfer,
  type ExportView,
  type ScanRoots,
} from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";
import { grantsFeature } from "../../../../../apps/sypi/src/features/grants/index.tsx";
import { profilesFeature } from "../../../../../apps/sypi/src/features/profiles/index.tsx";
import { ProfileStore } from "../../../../../apps/sypi/src/features/profiles/store.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** Two runtime profiles (`main` in use, `alpha`) with the in-memory draft rules, and two models to choose from. */
export function testAdmin(
  options: { exports?: Record<string, ExportView>; roots?: ScanRoots } = {},
) {
  const editor = inMemoryProfileEditor({
    profiles: [
      { id: "main", name: "Main", body: { instructions: "Be brief." } },
      { id: "alpha", name: "Alpha", body: { instructions: "Review first.", skills: ["lint"] } },
    ],
    active: "main",
    bindings: [
      { credential: "acct-a", model: "fast", label: "Acct A Fast" },
      { credential: "acct-b", model: "deep", label: "Acct B Deep" },
    ],
  });
  const grants = inMemoryGrants({ profile: "main" });
  const transfer = inMemoryTransfer(options.exports, (name) => editor.create(name), options.roots);
  const admin: ProfileAdmin & {
    editor: typeof editor;
    transfer: typeof transfer;
    grants: typeof grants;
  } = {
    editor,
    grants,
    destinations: inMemoryDestinations(),
    transfer,
  };
  return admin;
}

/** The Profiles feature over real files in a throwaway home; the transcript draws `labels.title`. */
export async function mountProfiles(
  admin = testAdmin(),
  options: {
    columns?: number;
    rows?: number;
    seed?: (home: string) => void;
    onAttach?: (listener: () => void) => () => void;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "sypi-profiles-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  options.seed?.(home);
  const settings = new Settings({ registry: SETTINGS, home, pollMs: 30, debounceMs: 10 });
  const config = createStore(configFrom(settings, home));
  const store = new ProfileStore(home, SETTINGS);
  const mounted = await mountFeature(
    profilesFeature({
      settings,
      home,
      admin,
      ...(options.onAttach === undefined ? {} : { onAttach: options.onAttach }),
    }),
    ["transcript", "composer", "palette"],
    {
      config,
      ...(options.columns === undefined ? {} : { columns: options.columns }),
      rows: options.rows ?? 40,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>{`TITLE=${config.get().labels.title}`}</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  grantsFeature({ source: admin.grants, tools: toolSwitches().tools }).install(mounted);
  const unbind = bindSettings(settings, home, { config, app: mounted.app });
  settings.start();
  cleanups.push(async () => {
    unbind();
    settings.close();
    await mounted.view.unmount();
    rmSync(root, { recursive: true, force: true });
  });
  const keys = async (text: string): Promise<void> => {
    await mounted.view.user.keyboard(text);
    await mounted.settle();
  };
  return { ...mounted, settings, store, admin, keys, frame: () => mounted.view.frame() };
}
