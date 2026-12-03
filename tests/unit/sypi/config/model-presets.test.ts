import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { modelPresets } from "../../../../apps/sypi/src/config/domains/model-presets.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { freshRoot } from "../features/onboarding/harness.tsx";

const good = { credential: "c1", model: "m1", label: "Model One", effort: "high" };

describe("model.presets", () => {
  it("keeps named presets in the settings file and reads them back", () => {
    const home = join(freshRoot(), "home");
    const settings = new Settings({ registry: SETTINGS, home });
    expect(
      settings.set(modelPresets, { fast: good, deep: { ...good, effort: "" } }, "global").ok,
    ).toBe(true);
    settings.close();
    const again = new Settings({ registry: SETTINGS, home });
    expect(configFrom(again, home).modelPresets.presets).toEqual({
      fast: good,
      deep: { ...good, effort: "" },
    });
    again.close();
  });

  it("accepts good presets and refuses a bad name, a missing model or a stray field", () => {
    expect(modelPresets.parse({ "fast-1": good })).toEqual({ value: { "fast-1": good } });
    expect(modelPresets.parse({ "two words": good })).toHaveProperty("error");
    expect(modelPresets.parse({ fast: { ...good, model: "" } })).toHaveProperty("error");
    expect(modelPresets.parse({ fast: { ...good, extra: "x" } })).toHaveProperty("error");
    expect(modelPresets.parse({ fast: { ...good, effort: "very high!" } })).toHaveProperty("error");
  });
});
