import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import {
  keyTogglesFeature,
  THINKING_TOGGLE,
  TOOL_ACTIVITY_CYCLE,
} from "../../../../../apps/sypi/src/features/key-toggles/index.ts";
import { freshRoot } from "../onboarding/harness.tsx";
import { mountFeature } from "../testing.tsx";

async function setup() {
  const home = join(freshRoot(), "home");
  const settings = new Settings({ registry: SETTINGS, home });
  const config = createStore(configFrom(settings, home));
  const m = await mountFeature(keyTogglesFeature({ settings }), [], { config });
  const unbind = bindSettings(settings, home, { config, app: m.app });
  const done = async () => {
    unbind();
    settings.close();
    await m.view.unmount();
  };
  return { m, config, done };
}

describe("keys that flip a display setting", () => {
  it("the thinking key hides the model's thinking and shows it again", async () => {
    const { m, config, done } = await setup();
    expect(config.get().transcript.thinkingHidden).toBe(false);
    expect(await m.actions.run(THINKING_TOGGLE)).toMatchObject({ ok: true });
    expect(config.get().transcript.thinkingHidden).toBe(true);
    await m.actions.run(THINKING_TOGGLE);
    expect(config.get().transcript.thinkingHidden).toBe(false);
    await done();
  });

  it("the tool activity key cycles detailed, short, hidden and round again", async () => {
    const { m, config, done } = await setup();
    const seen: string[] = [config.get().chat.toolActivity];
    const said: (string | undefined)[] = [];
    for (let step = 0; step < 3; step += 1) {
      const result = await m.actions.run(TOOL_ACTIVITY_CYCLE);
      said.push(result && "message" in result ? result.message : undefined);
      seen.push(config.get().chat.toolActivity);
    }
    expect(seen).toEqual(["detailed", "concise", "hidden", "detailed"]);
    expect(said).toEqual([
      "Tool activity: Short",
      "Tool activity: Hidden",
      "Tool activity: Detailed",
    ]);
    await done();
  });
});
