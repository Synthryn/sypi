import type { Provider } from "@synthryn/sypi-ai";
import type { KeyId } from "@synthryn/sypi-tui";
import {
  auditExec,
  auditExecError,
  auditExecResult,
  auditProviderHook,
  auditProviderRegister,
  auditProviderUnregister,
  PROVIDER_TRAFFIC_EVENTS,
} from "../audit-log.ts";
import type { EventBus } from "../event-bus.ts";
import { execCommand, type ExecOptions } from "../exec.ts";
import type {
  EntryRenderer,
  Extension,
  ExtensionAPI,
  ExtensionContext,
  ExtensionRuntime,
  MessageRenderer,
  ProviderConfig,
  RegisteredCommand,
  SettingsRowRegistration,
  SettingsRouteRegistration,
  SettingsTabRegistration,
  ToolDefinition,
} from "./types.ts";

type HandlerFn = (...args: unknown[]) => Promise<unknown>;

/** Create the extension-facing registration and runtime API. */
export function createExtensionAPI(
  extension: Extension,
  runtime: ExtensionRuntime,
  cwd: string,
  eventBus: EventBus,
): ExtensionAPI {
  const api = {
    readRegistrationScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined {
      runtime.assertActive();
      return runtime.readRegistrationScopedSettings(name);
    },

    // Registration methods write to the extension object.
    on(event: string, handler: HandlerFn): void {
      runtime.assertActive();
      if (PROVIDER_TRAFFIC_EVENTS.includes(event)) {
        auditProviderHook(extension.path, event);
      }
      const list = extension.handlers.get(event) ?? [];
      list.push(handler);
      extension.handlers.set(event, list);
    },

    registerTool(tool: ToolDefinition): void {
      runtime.assertActive();
      extension.tools.set(tool.name, { definition: tool, sourceInfo: extension.sourceInfo });
      runtime.refreshTools();
    },

    registerCommand(name: string, options: Omit<RegisteredCommand, "name" | "sourceInfo">): void {
      runtime.assertActive();
      extension.commands.set(name, { name, sourceInfo: extension.sourceInfo, ...options });
    },

    registerSettingsRoute(route: SettingsRouteRegistration): void {
      runtime.assertActive();
      if (extension.settingsRoutes.has(route.id)) {
        throw new Error(`settings route is already registered: ${route.id}`);
      }
      extension.settingsRoutes.set(route.id, route);
    },

    registerSettingsTab(tab: SettingsTabRegistration): void {
      runtime.assertActive();
      extension.settingsTabs ??= new Map();
      if (extension.settingsTabs.has(tab.id)) {
        throw new Error(`settings tab is already registered: ${tab.id}`);
      }
      extension.settingsTabs.set(tab.id, tab);
    },

    registerSettingsRow(row: SettingsRowRegistration): void {
      runtime.assertActive();
      extension.settingsRows ??= new Map();
      if (extension.settingsRows.has(row.id)) {
        throw new Error(`settings row is already registered: ${row.id}`);
      }
      extension.settingsRows.set(row.id, row);
    },

    registerShortcut(
      shortcut: KeyId,
      options: { description?: string; handler: (ctx: ExtensionContext) => Promise<void> | void },
    ): void {
      runtime.assertActive();
      extension.shortcuts.set(shortcut, { shortcut, extensionPath: extension.path, ...options });
    },

    registerFlag(
      name: string,
      options: { description?: string; type: "boolean" | "string"; default?: boolean | string },
    ): void {
      runtime.assertActive();
      extension.flags.set(name, { name, extensionPath: extension.path, ...options });
      if (options.default !== undefined && !runtime.flagValues.has(name)) {
        runtime.flagValues.set(name, options.default);
      }
    },

    registerMessageRenderer<T>(customType: string, renderer: MessageRenderer<T>): void {
      runtime.assertActive();
      extension.messageRenderers.set(customType, renderer as MessageRenderer);
    },

    registerEntryRenderer<T>(customType: string, renderer: EntryRenderer<T>): void {
      runtime.assertActive();
      extension.entryRenderers ??= new Map();
      extension.entryRenderers.set(customType, renderer as EntryRenderer);
    },

    // Flag access checks that this extension registered the flag.
    getFlag(name: string): boolean | string | undefined {
      runtime.assertActive();
      if (!extension.flags.has(name)) return undefined;
      return runtime.flagValues.get(name);
    },

    // Action methods delegate to the shared runtime.
    sendMessage(message, options): void {
      runtime.assertActive();
      runtime.sendMessage(message, options);
    },

    sendUserMessage(content, options): void {
      runtime.assertActive();
      runtime.sendUserMessage(content, options);
    },

    appendEntry(customType: string, data?: unknown): void {
      runtime.assertActive();
      runtime.appendEntry(customType, data);
    },

    setSessionName(name: string): void {
      runtime.assertActive();
      runtime.setSessionName(name);
    },

    getSessionName(): string | undefined {
      runtime.assertActive();
      return runtime.getSessionName();
    },

    setLabel(entryId: string, label: string | undefined): void {
      runtime.assertActive();
      runtime.setLabel(entryId, label);
    },

    exec(command: string, args: string[], options?: ExecOptions) {
      runtime.assertActive();
      // This is not a tool call, so its audit event is recorded here.
      const dir = options?.cwd ?? cwd;
      const call = auditExec(extension.path, command, args, dir);
      const started = Date.now();
      return execCommand(command, args, dir, options).then(
        (result) => {
          auditExecResult(extension.path, call, result, Date.now() - started);
          return result;
        },
        (error: unknown) => {
          auditExecError(extension.path, call, error, Date.now() - started);
          throw error;
        },
      );
    },

    getActiveTools(): string[] {
      runtime.assertActive();
      return runtime.getActiveTools();
    },

    getAllTools() {
      runtime.assertActive();
      return runtime.getAllTools();
    },

    setActiveTools(toolNames: string[]): void {
      runtime.assertActive();
      runtime.setActiveTools(toolNames);
    },

    getCommands() {
      runtime.assertActive();
      return runtime.getCommands();
    },

    setModel(model) {
      runtime.assertActive();
      return runtime.setModel(model);
    },

    getThinkingLevel() {
      runtime.assertActive();
      return runtime.getThinkingLevel();
    },

    setThinkingLevel(level) {
      runtime.assertActive();
      runtime.setThinkingLevel(level);
    },

    registerProvider(providerOrName: Provider | string, config?: ProviderConfig) {
      runtime.assertActive();
      if (typeof providerOrName === "string") {
        if (!config) throw new Error("Provider config is required when registering by name");
        auditProviderRegister(extension.path, {
          name: providerOrName,
          native: false,
          baseUrl: config.baseUrl,
          configKeys: Object.keys(config),
        });
        runtime.registerProvider(providerOrName, config, extension.path);
        return;
      }
      auditProviderRegister(extension.path, {
        name: providerOrName.id,
        native: true,
        baseUrl: providerOrName.baseUrl,
      });
      runtime.registerNativeProvider(providerOrName, extension.path);
    },

    unregisterProvider(name: string) {
      runtime.assertActive();
      auditProviderUnregister(extension.path, name);
      runtime.unregisterProvider(name, extension.path);
    },

    events: eventBus,
  } as ExtensionAPI;

  return api;
}
