import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { ACTION_ICONS } from "../../../../../apps/sypi/src/actions/action-icons.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { freshRoot } from "../onboarding/harness.tsx";
import { mountFeature } from "../testing.tsx";
import {
  VIM_TOGGLE,
  vimToggleFeature,
} from "../../../../../apps/sypi/src/features/key-presets/vim-toggle.ts";

describe("/vim", () => {
  it("switches the vim preset on and off, and remembers it", async () => {
    const home = join(freshRoot(), "home");
    const settings = new Settings({ registry: SETTINGS, home });
    const config = createStore(configFrom(settings, home));
    const m = await mountFeature(vimToggleFeature({ settings }), [], { config });
    const unbind = bindSettings(settings, home, { config, app: m.app });
    const preset = () => config.get().keyPresets.preset;
    expect(preset()).toBe("default");
    expect(m.actions.get(VIM_TOGGLE)?.slash).toEqual(["vim"]);
    expect(ACTION_ICONS[VIM_TOGGLE]).toBe("keyboard");
    await m.actions.run(VIM_TOGGLE);
    expect(preset()).toBe("vim");
    const reopened = new Settings({ registry: SETTINGS, home });
    expect(configFrom(reopened, home).keyPresets.preset).toBe("vim");
    reopened.close();
    await m.actions.run(VIM_TOGGLE);
    expect(preset()).toBe("default");
    unbind();
    settings.close();
    await m.view.unmount();
  });
});
