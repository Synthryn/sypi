import type { Component } from "@synthryn/sypi-tui";
import type { StatuslineIconName } from "./statusline/hud-types.ts";
import type { Foreground } from "./span.ts";

export type SettingsBuiltinTab =
  | "profiles"
  | "appearance"
  | "interaction"
  | "context"
  | "tools"
  | "files"
  | "shell"
  | "models"
  | "integrations"
  | "extensions"
  | "permissions"
  | "diagnostics"
  | "debug"
  | "advanced"
  | "agent";

export type SettingsExtensionTabId = `extension-${string}`;
export type SettingsTabId = SettingsBuiltinTab | SettingsExtensionTabId;

/** Legacy host categories accepted by registerSettingsRoute(). */
export type SettingsContributionCategory = "models" | "diagnostics" | "integrations";

export interface SettingsTabContribution {
  readonly id: SettingsExtensionTabId;
  readonly label: string;
  readonly description: string;
  /** A key from the statusline icon vocabulary; the host resolves its glyph. */
  readonly icon?: StatuslineIconName;
  /** Optional stable ordering among extension tabs. */
  readonly order?: number;
}

/** Host services available to extension-owned content mounted inside Settings. */
export interface SettingsContentHost {
  readonly foreground: Foreground;
  requestRender(): void;
  /** Return focus to the Settings category rail. */
  close(): void;
}

/** A Settings tab component that can accept the pane's current row budget. */
export interface SettingsContentComponent extends Component {
  setViewportRows?(rows: number): void;
}

export interface SettingsContribution {
  /** Stable, host-reserved row id. Prefix prevents collisions with core rows. */
  readonly id: `extension-${string}`;
  /** New tab target. Legacy routes use category instead. */
  readonly tab?: SettingsTabId;
  /** Legacy route target retained for compatibility. */
  readonly category: SettingsTabId;
  readonly group?: string;
  readonly label: string;
  readonly description: string;
  readonly currentValue: string;
  readonly values?: readonly string[];
  /** Mount extension-owned content directly in the target tab. */
  readonly content?: (host: SettingsContentHost) => SettingsContentComponent;
  /** Opens the owning extension route; row input is handled by Settings. */
  readonly open?: () => void;
  /** Changes a declarative row value; the host supplies the selected value. */
  readonly change?: (value: string) => void;
}

const CONTRIBUTION_ID = /^extension-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const BUILTIN_TABS: ReadonlySet<string> = new Set<SettingsBuiltinTab>([
  "profiles",
  "appearance",
  "interaction",
  "context",
  "tools",
  "files",
  "shell",
  "models",
  "integrations",
  "extensions",
  "permissions",
  "diagnostics",
  "debug",
  "advanced",
  "agent",
]);

export function settingsContributionTab(contribution: SettingsContribution): SettingsTabId {
  const tab = contribution.tab ?? contribution.category;
  if (tab === undefined) {
    throw new Error(`settings contribution must declare a tab: ${contribution.id}`);
  }
  return tab;
}

export function validateSettingsTabs(
  tabs: readonly SettingsTabContribution[],
  reservedIds: ReadonlySet<string>,
): ReadonlyMap<string, SettingsTabContribution> {
  const registered = new Map<string, SettingsTabContribution>();
  for (const tab of tabs) {
    if (!CONTRIBUTION_ID.test(tab.id)) {
      throw new Error(`settings tab id must use extension-<kebab-case>: ${tab.id}`);
    }
    if (reservedIds.has(tab.id) || registered.has(tab.id)) {
      throw new Error(`settings tab id is already registered: ${tab.id}`);
    }
    if (tab.label.trim() === "" || tab.description.trim() === "") {
      throw new Error(`settings tab must have a label and description: ${tab.id}`);
    }
    if (tab.order !== undefined && (!Number.isInteger(tab.order) || tab.order < 0)) {
      throw new Error(`settings tab order must be a non-negative integer: ${tab.id}`);
    }
    registered.set(tab.id, tab);
  }
  return registered;
}

/** Reject malformed or colliding registrations before Settings renders. */
export function validateSettingsContributions(
  contributions: readonly SettingsContribution[],
  reservedIds: ReadonlySet<string>,
  knownTabs: ReadonlySet<string> = BUILTIN_TABS,
): ReadonlyMap<string, SettingsContribution> {
  const registered = new Map<string, SettingsContribution>();
  for (const contribution of contributions) {
    if (!CONTRIBUTION_ID.test(contribution.id)) {
      throw new Error(
        `settings contribution id must use extension-<kebab-case>: ${contribution.id}`,
      );
    }
    if (reservedIds.has(contribution.id) || registered.has(contribution.id)) {
      throw new Error(`settings contribution id is already registered: ${contribution.id}`);
    }
    const tab = settingsContributionTab(contribution);
    if (!BUILTIN_TABS.has(tab) && !CONTRIBUTION_ID.test(tab)) {
      throw new Error(`settings contribution has unknown category or tab: ${tab}`);
    }
    if (!knownTabs.has(tab)) {
      throw new Error(`settings contribution targets an unregistered tab: ${tab}`);
    }
    if (contribution.label.trim() === "" || contribution.description.trim() === "") {
      throw new Error(
        `settings contribution must have a label and description: ${contribution.id}`,
      );
    }
    if (contribution.open === undefined && contribution.change === undefined) {
      throw new Error(`settings contribution must provide open or change: ${contribution.id}`);
    }
    if (
      contribution.change !== undefined &&
      (contribution.values === undefined || contribution.values.length === 0)
    ) {
      throw new Error(`settings contribution change requires values: ${contribution.id}`);
    }
    registered.set(contribution.id, contribution);
  }
  return registered;
}
