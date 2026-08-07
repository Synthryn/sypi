import { homedir } from "node:os";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { ExtensionRunner } from "../../../core/extensions/index.ts";
import type { ResourceDiagnostic } from "../../../core/resource-loader.ts";
import {
  BUILTIN_SLASH_COMMAND_ALIASES,
  BUILTIN_SLASH_COMMANDS,
} from "../../../core/slash-commands.ts";
import type { StartupDiagnostic } from "./startup-diagnostics-inbox.ts";

/** Extension commands that collide with built-in slash commands; skipped in autocomplete. */
function builtInCommandConflictDiagnostics(extensionRunner: ExtensionRunner): ResourceDiagnostic[] {
  const builtinNames = new Set([
    ...BUILTIN_SLASH_COMMANDS.map((command) => command.name),
    ...BUILTIN_SLASH_COMMAND_ALIASES.map((alias) => alias.name),
  ]);
  return extensionRunner
    .getRegisteredCommands()
    .filter((command) => builtinNames.has(command.name))
    .map((command) => ({
      type: "warning" as const,
      message:
        command.invocationName === command.name
          ? `Extension command '/${command.name}' conflicts with built-in interactive command. Skipping in autocomplete.`
          : `Extension command '/${command.name}' conflicts with built-in interactive command. Available as '/${command.invocationName}'.`,
      path: command.sourceInfo.path,
    }));
}

function formatDisplayPath(p: string): string {
  const home = homedir();
  let result = p;

  // Replace home directory with ~
  if (result.startsWith(home)) {
    result = `~${result.slice(home.length)}`;
  }

  return result;
}

/** Collect startup diagnostics from loaded resources and extension conflicts. */
export function collectResourceDiagnostics(session: AgentSession): StartupDiagnostic[] {
  const resourceDiagnostics: ResourceDiagnostic[] = [
    ...session.resourceLoader.getSkills().diagnostics,
    ...session.resourceLoader.getPrompts().diagnostics,
    ...session.resourceLoader.getThemes().diagnostics,
    ...session.resourceLoader.getExtensions().errors.map((error) => ({
      type: "error" as const,
      message: error.error,
      path: error.path,
    })),
    ...builtInCommandConflictDiagnostics(session.extensionRunner),
    ...session.extensionRunner.getShortcutDiagnostics(),
  ];
  return resourceDiagnostics.map((diagnostic, index) => ({
    id: `resource:${index}:${diagnostic.path ?? "global"}:${diagnostic.message}`,
    severity: diagnostic.type === "error" ? ("error" as const) : ("warning" as const),
    summary: diagnostic.path ? "resource needs review" : "startup resource needs review",
    detail: diagnostic.path
      ? `${diagnostic.message} (${formatDisplayPath(diagnostic.path)})`
      : diagnostic.message,
    action: { id: "command:/doctor", label: "run doctor" },
  }));
}

/** Replace only resource-prefixed diagnostics in the target map. */
export function replaceResourceDiagnostics(
  diagnostics: readonly StartupDiagnostic[],
  target: Map<string, StartupDiagnostic>,
): void {
  for (const id of target.keys()) {
    if (id.startsWith("resource:")) target.delete(id);
  }
  for (const diagnostic of diagnostics) {
    target.set(diagnostic.id, diagnostic);
  }
}
