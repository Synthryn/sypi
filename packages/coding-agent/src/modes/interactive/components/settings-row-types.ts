import type { SettingItem } from "@synthryn/sypi-tui";
import type {
  SettingsContribution,
  SettingsTabContribution,
} from "../../../core/tui/settings-contributions.ts";
import type { DefaultProjectTrust } from "../../../core/settings-manager.ts";
import type { SettingsCategory } from "./settings-catalog.ts";

export const DEFAULT_PROJECT_TRUST_LABELS: Record<DefaultProjectTrust, string> = {
  ask: "ask",
  always: "always trust",
  never: "never trust",
};

export const DEFAULT_PROJECT_TRUST_BY_LABEL = new Map(
  Object.entries(DEFAULT_PROJECT_TRUST_LABELS).map(([value, label]) => [
    label,
    value as DefaultProjectTrust,
  ]),
);

export interface SettingsRowCatalog {
  readonly tabs: readonly SettingsTabContribution[];
  readonly categoryById: Map<string, SettingsCategory>;
  readonly contentByCategory: ReadonlyMap<SettingsCategory, SettingsContribution>;
  readonly contributions: ReadonlyMap<string, SettingsContribution>;
  build(onChanged: () => void): SettingItem[];
}
