/**
 * Authority and usage bindings for extension registrations.
 */

import type { TelemetryRecorder } from "../telemetry-projection.ts";
import { runWithToolAuthority } from "../tool-authority.ts";
import type {
  ExtensionRuntime,
  ExtensionShortcut,
  RegisteredCommand,
  RegisteredTool,
} from "./types.ts";

export class ExtensionRegistrationBindings {
  private readonly runtime: ExtensionRuntime;
  private readonly getTelemetryRecorder: () => TelemetryRecorder | undefined;
  private readonly authorityCallbacks = new WeakMap<object, object>();
  private readonly usageCallbacks = new WeakMap<object, Map<string, object>>();
  private readonly authorityTools = new WeakMap<RegisteredTool, RegisteredTool>();
  private readonly authorityShortcuts = new WeakMap<ExtensionShortcut, ExtensionShortcut>();

  constructor(
    runtime: ExtensionRuntime,
    getTelemetryRecorder: () => TelemetryRecorder | undefined,
  ) {
    this.runtime = runtime;
    this.getTelemetryRecorder = getTelemetryRecorder;
  }

  bindAuthority<TArgs extends unknown[], TResult>(
    callback: (...args: TArgs) => TResult,
  ): (...args: TArgs) => TResult {
    const cached = this.authorityCallbacks.get(callback);
    if (cached !== undefined) return cached as (...args: TArgs) => TResult;
    const wrapped = (...args: TArgs): TResult =>
      runWithToolAuthority(this.runtime.toolAuthority, () => callback(...args));
    this.authorityCallbacks.set(callback, wrapped);
    return wrapped;
  }

  bindRegisteredTool(tool: RegisteredTool): RegisteredTool {
    const cached = this.authorityTools.get(tool);
    if (cached !== undefined) return cached;
    const definition = tool.definition;
    const prepareArguments = definition.prepareArguments;
    const prepareExecutionArguments = definition.prepareExecutionArguments?.bind(definition);
    const renderCall = definition.renderCall;
    const renderResult = definition.renderResult;
    const wrapped: RegisteredTool = {
      ...tool,
      definition: {
        ...definition,
        execute: this.bindUsage("tool", definition.name, definition.execute.bind(definition)),
        ...(prepareArguments === undefined
          ? {}
          : { prepareArguments: this.bindAuthority(prepareArguments) }),
        ...(prepareExecutionArguments === undefined
          ? {}
          : { prepareExecutionArguments: this.bindAuthority(prepareExecutionArguments) }),
        ...(renderCall === undefined ? {} : { renderCall: this.bindAuthority(renderCall) }),
        ...(renderResult === undefined ? {} : { renderResult: this.bindAuthority(renderResult) }),
      },
    };
    this.authorityTools.set(tool, wrapped);
    return wrapped;
  }

  bindShortcut(shortcut: ExtensionShortcut): ExtensionShortcut {
    const cached = this.authorityShortcuts.get(shortcut);
    if (cached !== undefined) return cached;
    const wrapped = { ...shortcut, handler: this.bindAuthority(shortcut.handler) };
    this.authorityShortcuts.set(shortcut, wrapped);
    return wrapped;
  }

  bindCommand<TCommand extends RegisteredCommand>(command: TCommand): TCommand {
    const getArgumentCompletions = command.getArgumentCompletions;
    return {
      ...command,
      handler: this.bindUsage("command", command.name, command.handler),
      ...(getArgumentCompletions === undefined
        ? {}
        : { getArgumentCompletions: this.bindAuthority(getArgumentCompletions) }),
    };
  }

  private bindUsage<TArgs extends unknown[], TResult>(
    kind: "tool" | "command",
    name: string,
    callback: (...args: TArgs) => TResult,
  ): (...args: TArgs) => TResult {
    const key = `${kind}\0${name}`;
    const cached = this.usageCallbacks.get(callback)?.get(key);
    if (cached !== undefined) return cached as (...args: TArgs) => TResult;
    const authorized = this.bindAuthority(callback);
    const wrapped = (...args: TArgs): TResult => {
      this.getTelemetryRecorder()?.record({ kind, name, count: 1 });
      return authorized(...args);
    };
    const callbacks = this.usageCallbacks.get(callback) ?? new Map<string, object>();
    callbacks.set(key, wrapped);
    this.usageCallbacks.set(callback, callbacks);
    return wrapped;
  }
}
