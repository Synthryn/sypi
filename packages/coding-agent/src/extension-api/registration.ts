/**
 * Registration surface: the ExtensionAPI handed to an extension factory, the
 * factory and tool-definition contracts, provider registration types, and the
 * runtime records the loader builds while an extension registers behavior.
 */

/** The API object passed to extension factory functions. */
export type { ExtensionAPI } from "../core/extensions/types.ts";
/** Extension factory function type; supports sync and async initialization. */
export type { ExtensionFactory, InlineExtension } from "../core/extensions/types.ts";
/** Handler function type for events; returns a result, or nothing. */
export type { ExtensionHandler } from "../core/extensions/types.ts";
/** Current host run mode: "tui" | "rpc" | "json" | "print". */
export type { ExtensionMode } from "../core/extensions/types.ts";
/** Reusable TUI presentation for a tool definition, separate from execution. */
export type {
  ToolRenderer,
  ToolRenderContext,
  ToolRenderResultOptions,
} from "../core/extensions/types.ts";
/** Tool definition for registerTool(), and its read-only registration summary. */
export type { ToolDefinition, ToolInfo } from "../core/extensions/types.ts";
/** Options accepted by the ExtensionAPI exec() seam. */
export type { ExecOptions } from "../core/extensions/types.ts";
/** Result of an ExtensionAPI exec() call. */
export type { ExecResult } from "../core/extensions/types.ts";
/** Type-checked identity helper that widens a definition to the registered shape. */
export { defineTool } from "../core/extensions/types.ts";

// ── commands and settings routes ──

/** A slash command an extension registers. */
export type { RegisteredCommand, ResolvedCommand } from "../core/extensions/types.ts";
/** Extension-owned Settings workspace registrations. */
export type {
  SettingsRowRegistration,
  SettingsRouteRegistration,
  SettingsTabRegistration,
} from "../core/extensions/types.ts";
export type {
  SettingsBuiltinTab,
  SettingsExtensionTabId,
  SettingsTabId,
} from "../core/tui/settings-contributions.ts";
export type { StatuslineIconName } from "../core/tui/statusline/hud-types.ts";
/** Configuration for registering a provider via registerProvider(). */
export type { ProviderConfig, ProviderModelConfig } from "../core/extensions/types.ts";

// ── loader and runtime records ──

/** Full runtime = shared state + action implementations. */
export type { ExtensionRuntime, ExtensionRuntimeState } from "../core/extensions/types.ts";
/** Action implementations for the api.* API methods. */
export type { ExtensionActions } from "../core/extensions/types.ts";
/** Action implementations for ctx.* on event and command contexts. */
export type {
  ExtensionContextActions,
  ExtensionCommandContextActions,
} from "../core/extensions/types.ts";
/** Loaded extension with all registered items. */
export type {
  Extension,
  RegisteredTool,
  ExtensionFlag,
  ExtensionShortcut,
} from "../core/extensions/types.ts";
/** Result of loading a set of extensions. */
export type { LoadExtensionsResult } from "../core/extensions/types.ts";
/** Failure record produced when an extension handler throws. */
export type { ExtensionError } from "../core/extensions/types.ts";

// ── action handler contracts backing the api.* API ──

/** Action-handler contracts backing the api.* API methods. */
export type {
  SendMessageHandler,
  SendUserMessageHandler,
  AppendEntryHandler,
  SetSessionNameHandler,
  GetSessionNameHandler,
  SetLabelHandler,
  GetActiveToolsHandler,
  GetAllToolsHandler,
  GetCommandsHandler,
  SetActiveToolsHandler,
  RefreshToolsHandler,
  SetModelHandler,
  GetThinkingLevelHandler,
  SetThinkingLevelHandler,
} from "../core/extensions/types.ts";
