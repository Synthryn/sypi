import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { bindSettings } from "../../config/bind.ts";
import { SETTINGS } from "../../config/definitions.ts";
import { configFrom } from "../../config/schema.ts";
import { Settings } from "../../config/settings.ts";
import { createStore } from "../../state/create-store.ts";
import { mountFeature } from "../testing.tsx";
import { inMemoryDestinations } from "../../runtime/destinations.ts";
import { inMemoryGrants } from "../../runtime/grants.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import { inMemoryProfileEditor } from "../../runtime/profile-editor-memory.ts";
import {
  inMemoryTransfer,
  type ExportView,
  type ScanRoots,
} from "../../runtime/profile-transfer.ts";
import { grantsFeature } from "../grants/index.tsx";
import { profilesFeature } from "./index.tsx";
import { ProfileStore } from "./store.ts";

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
  options: { columns?: number; seed?: (home: string) => void } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "sypi-profiles-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  options.seed?.(home);
  const settings = new Settings({ registry: SETTINGS, home, pollMs: 30, debounceMs: 10 });
  const config = createStore(configFrom(settings, home));
  const store = new ProfileStore(home, SETTINGS);
  const mounted = await mountFeature(
    profilesFeature({ settings, home, admin }),
    ["transcript", "composer", "palette"],
    {
      config,
      ...(options.columns === undefined ? {} : { columns: options.columns }),
      rows: 40,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>{`TITLE=${config.get().labels.title}`}</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  grantsFeature({ source: admin.grants }).install(mounted);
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
