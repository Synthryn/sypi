import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { bindSettings } from "../../config/bind.ts";
import { SETTINGS } from "../../config/definitions.ts";
import { configFrom } from "../../config/schema.ts";
import { Settings } from "../../config/settings.ts";
import { createStore } from "../../state/store.ts";
import { mountFeature } from "../testing.tsx";
import { profilesFeature } from "./index.tsx";
import { ProfileStore } from "./store.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** The Profiles feature over real files in a throwaway home; the transcript draws `labels.title`. */
export async function mountProfiles() {
  const root = mkdtempSync(join(tmpdir(), "sypi-profiles-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  const settings = new Settings({ registry: SETTINGS, home, pollMs: 30, debounceMs: 10 });
  const config = createStore(configFrom(settings, home));
  const store = new ProfileStore(home, SETTINGS);
  const mounted = await mountFeature(
    profilesFeature({ settings, home }),
    ["transcript", "composer"],
    {
      config,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>{`TITLE=${config.get().labels.title}`}</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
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
  return { ...mounted, settings, store, keys, frame: () => mounted.view.frame() };
}
