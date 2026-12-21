import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import {
  fastCommand,
  tierAnthropic,
  tierGoogle,
  tierOpenai,
} from "../../../../../apps/sypi/src/config/domains/model-tuning.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import {
  MODEL_FAST,
  SESSION_PIN,
  SESSION_RETRY,
  sessionSlashFeature,
} from "../../../../../apps/sypi/src/features/session-commands/slash.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { freshRoot } from "../onboarding/harness.tsx";
import { mountFeature } from "../testing.tsx";

const listing = (provider: string, name: string) =>
  ({
    models: () =>
      Promise.resolve({
        ok: true,
        current: "m1",
        failures: [],
        models: [{ key: "m1", provider, name, model: name }],
      }),
  }) as never;

async function setup(control: Partial<RuntimeControl> = {}, models = listing("openai", "gpt-5")) {
  const home = join(freshRoot(), "home");
  const settings = new Settings({ registry: SETTINGS, home });
  const config = createStore(configFrom(settings, home));
  const m = await mountFeature(
    sessionSlashFeature({ control: control as RuntimeControl, settings, models }),
    [],
    { config },
  );
  const unbind = bindSettings(settings, home, { config, app: m.app });
  return {
    m,
    settings,
    done: async () => {
      unbind();
      settings.close();
      await m.view.unmount();
    },
  };
}

describe("session slash commands", () => {
  it("does not exist while models.fastCommand is off and follows the setting live", async () => {
    const { m, settings, done } = await setup();
    expect(m.actions.get(MODEL_FAST)).toBeUndefined();
    settings.set(fastCommand, true, "global");
    expect(m.actions.get(MODEL_FAST)).toBeDefined();
    settings.set(fastCommand, false, "global");
    expect(m.actions.get(MODEL_FAST)).toBeUndefined();
    await done();
  });

  it("flips the OpenAI tier between priority and unset, and obeys on/off", async () => {
    const { m, settings, done } = await setup();
    settings.set(fastCommand, true, "global");
    await m.actions.run(MODEL_FAST);
    expect(settings.get(tierOpenai)).toBe("priority");
    await m.actions.run(MODEL_FAST);
    expect(settings.get(tierOpenai)).toBe("unset");
    await m.actions.run(MODEL_FAST, "on");
    await m.actions.run(MODEL_FAST, "on");
    expect(settings.get(tierOpenai)).toBe("priority");
    await m.actions.run(MODEL_FAST, "off");
    expect(settings.get(tierOpenai)).toBe("unset");
    await done();
  });

  it("changes the tier of the provider of the model in use", async () => {
    const claude = await setup({}, listing("anthropic", "claude-opus-5-5"));
    claude.settings.set(fastCommand, true, "global");
    await claude.m.actions.run(MODEL_FAST, "on");
    expect(claude.settings.get(tierAnthropic)).toBe("fast");
    expect(claude.settings.get(tierOpenai)).toBe("unset");
    await claude.done();
    const gemini = await setup({}, listing("generate-content", "gemini-2.5-pro"));
    gemini.settings.set(fastCommand, true, "global");
    await gemini.m.actions.run(MODEL_FAST, "on");
    expect(gemini.settings.get(tierGoogle)).toBe("priority");
    await gemini.done();
  });

  it("says so, and saves nothing, when the provider or the model has no fast tier", async () => {
    const sonnet = await setup({}, listing("anthropic", "claude-sonnet-5"));
    sonnet.settings.set(fastCommand, true, "global");
    const refused = await sonnet.m.actions.run(MODEL_FAST, "on");
    expect(refused).toMatchObject({ ok: false });
    expect(!refused.ok && refused.reason).toContain("claude-sonnet-5 does not take the fast tier");
    expect(sonnet.settings.get(tierAnthropic)).toBe("unset");
    await sonnet.done();
    const other = await setup({}, listing("mistral", "large"));
    other.settings.set(fastCommand, true, "global");
    const none = await other.m.actions.run(MODEL_FAST, "on");
    expect(!none.ok && none.reason).toContain("mistral has no fast tier");
    await other.done();
  });

  it("/retry with nothing sent says so instead of sending", async () => {
    const { m, done } = await setup();
    const result = await m.actions.run(SESSION_RETRY);
    expect(result).toMatchObject({ ok: false });
    await done();
  });

  it("/pin pins the open session in the library", async () => {
    const update = vi.fn<(session: unknown, patch: unknown) => Promise<{ ok: true }>>(() =>
      Promise.resolve({ ok: true as const }),
    );
    const { m, done } = await setup({
      library: { list: () => Promise.resolve([{ id: "s1" }]), update } as never,
    });
    m.client.switchSession("s1");
    const result = await m.actions.run(SESSION_PIN);
    expect(result).toMatchObject({ ok: true });
    expect(update).toHaveBeenCalledWith({ id: "s1" }, { pinned: true });
    await done();
  });
});
