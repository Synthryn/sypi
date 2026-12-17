import { describe, expect, it } from "vitest";
import { statuslineConfig } from "../../../../../apps/sypi/src/config/domains/statusline.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import type { SettingDefinition } from "../../../../../apps/sypi/src/config/registry.ts";

/** The status line config with `values` over every setting's default. */
const resolve = (values: Record<string, unknown>) =>
  statuslineConfig(
    <T>(definition: SettingDefinition<T>): T =>
      (values[definition.id] ??
        SETTINGS.definitions.find((d) => d.id === definition.id)?.default) as T,
  );

describe("statusline preset resolution", () => {
  it("custom keeps the user's lists, separator and gap", () => {
    const sc = resolve({ "statusline.left": "theme", "statusline.gap": "rule" });
    expect(sc.left).toEqual(["theme"]);
    expect(sc.gap).toBe("rule");
    expect(sc.separatorStyle).toBe("custom");
  });

  it("a preset replaces the lists, separator and chips, whatever the user set", () => {
    const sc = resolve({
      "statusline.preset": "chips",
      "statusline.left": "theme",
      "statusline.chips": false,
    });
    expect(sc.left).not.toEqual(["theme"]);
    expect(sc.chips).toBe(true);
  });

  it("omp joins profile, model, folder, git and context with thin chevrons and rules the gap", () => {
    const sc = resolve({ "statusline.preset": "omp", "statusline.segmentIcons": "git=*" });
    expect(sc.left).toEqual(["profile", "model", "workspace", "git", "context"]);
    expect(sc.right).toEqual(["cost"]);
    expect(sc.separatorStyle).toBe("powerline-thin");
    expect(sc.gap).toBe("rule");
    // The user's own icon wins over the preset's.
    expect(sc.segmentIcons["git"]).toBe("*");
    expect(sc.segmentIcons["model"]).toBeDefined();
  });
});
