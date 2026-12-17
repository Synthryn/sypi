import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { labelTitle } from "../../../../../apps/sypi/src/config/domains/labels.ts";
import { uiMode } from "../../../../../apps/sypi/src/config/domains/ui.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import {
  UI_MODE_TOGGLE,
  uiModeFeature,
} from "../../../../../apps/sypi/src/features/ui-mode/index.ts";
import { freshRoot } from "../onboarding/harness.tsx";
import { mountFeature } from "../testing.tsx";

describe("interface mode", () => {
  it("/ui cycles full, minimal and zen, or takes the name, and saves the choice for the next start", async () => {
    const home = join(freshRoot(), "home");
    const settings = new Settings({ registry: SETTINGS, home });
    const config = createStore(configFrom(settings, home));
    const m = await mountFeature(uiModeFeature({ settings }), [], { config });
    const unbind = bindSettings(settings, home, { config, app: m.app });
    expect(config.get().ui.mode).toBe("full");
    await m.actions.run(UI_MODE_TOGGLE);
    expect(config.get().ui.mode).toBe("minimal");
    await m.actions.run(UI_MODE_TOGGLE);
    expect(config.get().ui.mode).toBe("zen");
    expect(settings.get(uiMode, "global")).toBe("zen");
    await m.actions.run(UI_MODE_TOGGLE, "full");
    expect(config.get().ui.mode).toBe("full");
    unbind();
    settings.close();
    await m.view.unmount();
  });

  it("reads a saved layout.composition as the interface mode and keeps the rest of the file", () => {
    const home = join(freshRoot(), "home");
    mkdirSync(join(home, "config"), { recursive: true });
    writeFileSync(
      join(home, "config", "a.toml"),
      "[labels]\ntitle = 'Kept'\n[layout]\ncomposition = \"minimal\"\n",
    );
    const settings = new Settings({ registry: SETTINGS, home });
    expect(settings.get(uiMode)).toBe("zen");
    expect(settings.get(labelTitle)).toBe("Kept");
    expect(settings.problems.map((p) => p.key)).toEqual(["layout.composition"]);
    settings.close();
  });
});
