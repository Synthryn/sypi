/**
 * What an extension contributes to the host's own surfaces: renderers for the
 * custom messages and entries it writes, slash commands, and Settings routes.
 */

import type { AutocompleteItem, Component } from "@synthryn/sypi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { CustomMessage } from "../messages.ts";
import type { CustomEntry } from "../session-manager.ts";
import type { SourceInfo } from "../source-info.ts";
import type {
  SettingsContributionCategory,
  SettingsTabContribution,
  SettingsTabId,
} from "../tui/settings-contributions.ts";
import type { ExtensionCommandContext } from "./context-types.ts";

export interface MessageRenderOptions {
  expanded: boolean;
  /** Horizontal padding configured by the outputPad setting. */
  outputPad: number;
}

export interface EntryRenderOptions {
  expanded: boolean;
}

export type MessageRenderer<T = unknown> = (
  message: CustomMessage<T>,
  options: MessageRenderOptions,
  theme: Theme,
) => Component | undefined;

export type EntryRenderer<T = unknown> = (
  entry: CustomEntry<T>,
  options: EntryRenderOptions,
  theme: Theme,
) => Component | undefined;

export interface RegisteredCommand {
  name: string;
  sourceInfo: SourceInfo;
  description?: string;
  /** Dispatches normally, but never gets its own row in the slash palette — for a compatibility name that duplicates a canonical command. */
  hidden?: boolean;
  getArgumentCompletions?: (
    argumentPrefix: string,
  ) => AutocompleteItem[] | null | Promise<AutocompleteItem[] | null>;
  handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
}

/** Extension-owned Settings route registration. */
export interface SettingsRouteRegistration {
  readonly id: `extension-${string}`;
  readonly category: SettingsContributionCategory | SettingsTabId;
  readonly label: string;
  readonly description: string;
  currentValue(): string;
  open(ctx: ExtensionCommandContext): Promise<void>;
}

/** Extension-owned tab in the host Settings workspace. */
export type SettingsTabRegistration = SettingsTabContribution;

/** Declarative extension-owned row in a built-in or extension-owned tab. */
export interface SettingsRowRegistration {
  readonly id: `extension-${string}`;
  readonly tab: SettingsTabId;
  readonly group?: string;
  readonly label: string;
  readonly description: string;
  currentValue(): string;
  readonly values?: readonly string[];
  change?(value: string, ctx: ExtensionCommandContext): Promise<void> | void;
  open?(ctx: ExtensionCommandContext): Promise<void> | void;
}

export interface ResolvedCommand extends RegisteredCommand {
  invocationName: string;
  disabled?: boolean;
  disabledRemedy?: string;
}
