import {
  createTerminalApp as createCoreTerminalApp,
  runTerminalApp as runCoreTerminalApp,
  type TerminalApp,
  type TerminalAppOptions,
  type TerminalAppRunReceipt,
} from "./app.ts";
import { createApp, runApp, type TerminalAppFacade } from "./facade.ts";
import {
  assembleNodeTerminalApp,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type TerminalAppFactoryOptions,
} from "./terminal-assembly.ts";
import { isFacadeOptions, validateFactoryOptions } from "./terminal-assembly-validation.ts";

export type {
  NodeTerminalApp,
  NodeTerminalAppAdvancedAssembly,
  NodeTerminalAppFactoryOptions,
  NodeTerminalEnvironment,
  TerminalAppFactoryOptions,
} from "./terminal-assembly.ts";

/**
 * Create a source-backed terminal app. Low-level TerminalApp options remain
 * accepted for compatibility; new application code should provide `source`,
 * `renderRoot`, and the explicit session witness.
 */
export function createTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): TerminalAppFacade<State, Root>;
export function createTerminalApp(options: TerminalAppOptions): TerminalApp;
export function createTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): TerminalApp | TerminalAppFacade<unknown, unknown> {
  if (isFacadeOptions(options)) {
    return createApp(validateFactoryOptions(options));
  }
  return createCoreTerminalApp(options);
}

/** Run a source-backed terminal app to its bounded terminal receipt. */
export function runTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(options: TerminalAppOptions): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): Promise<TerminalAppRunReceipt> {
  if (isFacadeOptions(options)) {
    return runApp(validateFactoryOptions(options));
  }
  return runCoreTerminalApp(options);
}

/** Assemble and mount a source-backed app on the standard Node terminal path. */
export function createNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): NodeTerminalApp<State, Root> {
  return assembleNodeTerminalApp(options, createTerminalApp);
}

/** Mount and run a standard Node terminal app until EOF or unavailability. */
export async function runNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt> {
  return createNodeTerminalApp(options).app.run();
}
