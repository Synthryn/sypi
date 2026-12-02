import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { configFrom, type SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";

/** Settings with only built-in defaults plus `values` (`{ labels: { title: "x" } }`) in the live layer. */
export function testSettings(values: Record<string, Record<string, unknown>> = {}): Settings {
  const settings = new Settings({ registry: SETTINGS, home: "/nonexistent-sypi-home" });
  for (const [group, table] of Object.entries(values)) {
    for (const [key, value] of Object.entries(table)) {
      const definition = SETTINGS.get(`${group}.${key}`);
      if (definition === undefined) throw new Error(`unknown setting ${group}.${key}`);
      const result = settings.set(definition, value);
      if (!result.ok) throw new Error(result.message);
    }
  }
  return settings;
}

export function testConfig(values: Record<string, Record<string, unknown>> = {}): SypiConfig {
  return configFrom(testSettings(values), "/nonexistent-sypi-home");
}
