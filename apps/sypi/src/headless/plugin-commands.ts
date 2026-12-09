import type { RuntimeSession } from "../runtime/connect-shared.ts";

/** One command an installed package offers the session. */
export interface PluginCommand {
  readonly name: string;
  readonly description: string;
  /** The package that provides it; `run_plugin_command` and a `/name` prompt run it there. */
  readonly package: string;
}

/** The commands of the eligible packages, in registry order. */
export function pluginCommands(session: RuntimeSession): PluginCommand[] {
  const found: PluginCommand[] = [];
  for (const record of session.pluginViews?.records() ?? []) {
    if (record.state !== "eligible" || record.descriptor.kind !== "command") continue;
    const { name, description } = record.descriptor;
    found.push({ name, description, package: record.package.id });
  }
  return found;
}

/** Runs `/name argument` as the package command it names; `undefined` when `line` names none. */
export function runSlash(session: RuntimeSession, line: string) {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/u.exec(line.trim());
  const command = pluginCommands(session).find((entry) => entry.name === match?.[1]);
  if (match === null || command === undefined) return undefined;
  const argument = match[2]?.trim();
  return session.pluginViews?.run(
    command.package,
    command.name,
    argument === "" ? undefined : argument,
  );
}
