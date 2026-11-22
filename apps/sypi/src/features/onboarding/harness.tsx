import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { bindSettings } from "../../config/bind.ts";
import { SETTINGS } from "../../config/definitions.ts";
import { configFrom } from "../../config/schema.ts";
import { Settings } from "../../config/settings.ts";
import { createStore } from "../../state/store.ts";
import { mountFeature } from "../testing.tsx";
import { paletteFeature } from "../palette/index.tsx";
import { onboardingFeature } from "./index.tsx";
import type { ModelsSource } from "../../runtime/models.ts";
import { modelsFeature } from "../models/index.tsx";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

const THEMES = ["synthryn", "paper", "midnight"];

/** A fresh root with a home; a second mount over the same root is a restart. */
export function freshRoot(globalToml?: string): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-onboarding-"));
  mkdirSync(join(root, "home", "config"), { recursive: true });
  if (globalToml !== undefined)
    writeFileSync(join(root, "home", "config", "settings.toml"), globalToml);
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** `models`: also install the model picker and sign-in, which the provider and model steps run. */
export async function mountOnboarding(root: string, models?: ModelsSource) {
  const home = join(root, "home");
  const settings = new Settings({ registry: SETTINGS, home });
  const config = createStore(configFrom(settings, home));
  const mounted = await mountFeature(
    onboardingFeature({ settings, themes: () => THEMES, auto: true }),
    ["transcript", "composer", "palette"],
    {
      config,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  paletteFeature.install(mounted);
  if (models !== undefined) modelsFeature({ source: models }).install(mounted);
  const themed: string[] = [];
  mounted.actions.register({
    id: "theme.set",
    title: "Set theme",
    run: (id) => {
      themed.push(id ?? "");
      mounted.app.set((s) => ({ ...s, themeId: id ?? s.themeId }));
    },
  });
  const unbind = bindSettings(settings, home, { config, app: mounted.app });
  cleanups.push(async () => {
    unbind();
    settings.close();
    await mounted.view.unmount();
  });
  const keys = async (text: string): Promise<void> => {
    await mounted.view.user.keyboard(text);
    await mounted.settle();
  };
  const file = join(home, "config", "settings.toml");
  return {
    ...mounted,
    settings,
    themed,
    keys,
    frame: () => mounted.view.frame(),
    written: () => (existsSync(file) ? readFileSync(file, "utf8") : ""),
  };
}
