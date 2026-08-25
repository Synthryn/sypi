import { fuzzyFilter, type AutocompleteItem, type AutocompleteProvider } from "@synthryn/sypi-tui";

import type { ComposerShellCommand } from "./composer-project-commands.ts";

function replacePrefix(
  lines: string[],
  cursorLine: number,
  cursorCol: number,
  prefix: string,
  replacement: string,
): { lines: string[]; cursorLine: number; cursorCol: number } {
  const currentLine = lines[cursorLine] ?? "";
  const beforePrefix = currentLine.slice(0, cursorCol - prefix.length);
  const afterCursor = currentLine.slice(cursorCol);
  const next = [...lines];
  next[cursorLine] = `${beforePrefix}${replacement}${afterCursor}`;
  return { lines: next, cursorLine, cursorCol: beforePrefix.length + replacement.length };
}

function recentShellCommands(history: readonly string[]): ComposerShellCommand[] {
  return history.flatMap((entry) => {
    const trimmed = entry.trim();
    if (!trimmed.startsWith("!")) return [];
    const excluded = trimmed.startsWith("!!");
    const command = trimmed.slice(excluded ? 2 : 1).trim();
    return command === ""
      ? []
      : [{ command, label: command, description: excluded ? "recent · excluded" : "recent" }];
  });
}

export function createShellLauncherProvider(
  provider: AutocompleteProvider,
  getHistory: () => readonly string[],
  getCommands: () => readonly ComposerShellCommand[],
): AutocompleteProvider {
  return {
    triggerCharacters: [...new Set([...(provider.triggerCharacters ?? []), "!"])],
    getSuggestions: async (lines, cursorLine, cursorCol, requestOptions) => {
      const beforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);
      const match = /^\s*(!!?)([^\n]*)$/u.exec(beforeCursor);
      if (match === null) {
        return provider.getSuggestions(lines, cursorLine, cursorCol, requestOptions);
      }
      const marker = match[1] ?? "!";
      const shellText = match[2] ?? "";
      if (/\s/u.test(shellText)) return null;
      const query = shellText;
      const seen = new Set<string>();
      const commands = [...recentShellCommands(getHistory()), ...getCommands()].filter(
        (command) => {
          if (seen.has(command.command)) return false;
          seen.add(command.command);
          return true;
        },
      );
      const matches = fuzzyFilter(
        commands,
        query,
        (command) => `${command.command} ${command.label} ${command.description}`,
      );
      return {
        items: matches.map(
          (command): AutocompleteItem => ({
            value: command.command,
            label: command.label,
            description: command.description,
            candidate: {
              kind: "shell",
              id: "shell:" + marker + ":" + command.command,
              displayLabel: command.label,
              invocationText: marker + command.command,
              source: "shell",
            },
          }),
        ),
        prefix: `${marker}${match[2] ?? ""}`,
      };
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      if (prefix.startsWith("!")) {
        const marker = prefix.startsWith("!!") ? "!!" : "!";
        return replacePrefix(lines, cursorLine, cursorCol, prefix, `${marker}${item.value}`);
      }
      return provider.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
    shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) =>
      provider.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true,
  };
}
