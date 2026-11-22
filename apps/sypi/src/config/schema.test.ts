import { describe, expect, it } from "vitest";
import { defaultConfig, resolveConfig } from "./schema.ts";

const defaults = defaultConfig("/home/sypi");

describe("config", () => {
  it("lays valid settings over the defaults", () => {
    const { config, problems } = resolveConfig(defaults, {
      theme: { id: "paper", overrides: { typography: { body: "text-lg" } } },
      density: "compact",
      gem: { rows: 3, glyph: "G" },
      labels: { title: "Work" },
      keys: { themeNext: "ctrl+y" },
    });
    expect(problems).toEqual([]);
    expect(config.theme.id).toBe("paper");
    expect(config.theme.directory).toBe("/home/sypi/themes");
    expect(config.theme.overrides.typography?.body).toBe("text-lg");
    expect(config.density).toBe("compact");
    expect(config.gem).toMatchObject({ enabled: true, rows: 3, glyph: "G" });
    expect(config.labels.title).toBe("Work");
    expect(config.labels.composerPlaceholder).toBe(defaults.labels.composerPlaceholder);
    expect(config.keys.themeNext).toBe("ctrl+y");
    expect(config.keys.quit).toBe("ctrl+q");
  });

  it("reports each invalid value, ignores it and still applies the rest", () => {
    const { config, problems } = resolveConfig(defaults, {
      density: "huge",
      gem: { rows: 99, seam: "red", enabled: false },
      labels: { title: 4, unknown: "x" },
      colour: "blue",
    });
    expect(problems).toHaveLength(6);
    expect(config.density).toBe("comfortable");
    expect(config.gem.rows).toBe(5);
    expect(config.gem.enabled).toBe(false);
    expect(config.labels.title).toBe("SyPi");
  });
});
