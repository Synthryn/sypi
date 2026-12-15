import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { tierOpenai } from "../../../../../apps/sypi/src/config/domains/model-tuning.ts";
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
        models: [{ key: "m1", provider, name }],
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

describe("hidden session slash commands", () => {
  it("/fast flips the OpenAI tier between priority and unset, and obeys on/off", async () => {
    const { m, settings, done } = await setup();
    await m.actions.run(MODEL_FAST);
    expect(settings.get(tierOpenai)).toBe("priority");
    await m.actions.run(MODEL_FAST);
    expect(settings.get(tierOpenai)).toBe("unset");
    await m.actions.run(MODEL_FAST, "on");
    await m.actions.run(MODEL_FAST, "on");
    expect(settings.get(tierOpenai)).toBe("priority");
    await done();
  });

  it("/fast says when the model in use is not an OpenAI one and so ignores the tier", async () => {
    const { m, done } = await setup({}, listing("anthropic", "claude-sonnet-5"));
    const result = await m.actions.run(MODEL_FAST);
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.message).toContain("claude-sonnet-5 does not use it");
    await done();
    const openai = await setup();
    const on = await openai.m.actions.run(MODEL_FAST);
    expect(on.ok && on.message).not.toContain("does not use it");
    await openai.done();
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
