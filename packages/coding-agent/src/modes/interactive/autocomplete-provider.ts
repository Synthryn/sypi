import {
  fuzzyFilter,
  type AutocompleteItem,
  type AutocompleteProvider,
  type PaletteSlashCommand,
  CombinedAutocompleteProvider,
} from "@synthryn/sypi-tui";
import { effortArgumentCompletions } from "../../core/effort-command.ts";
import {
  BUILTIN_SLASH_COMMAND_ALIASES,
  BUILTIN_SLASH_COMMANDS,
  getSlashCommandAliasNames,
} from "../../core/slash-commands.ts";
import type { SourceInfo } from "../../core/source-info.ts";
import { parseGitUrl } from "../../utils/git.ts";
import type { AuthSelectorProvider } from "./components/oauth-selector.ts";
import {
  createFuzzyAutocompleteItems,
  formatLoginProviderCompletionDescription,
  getLoginProviderCompletionOptions,
  getLoginProviderSearchText,
} from "./login-provider-completions.ts";
import { getModelSearchText } from "./model-search.ts";

export interface AutocompleteModel {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
}

export interface AutocompletePromptCommand {
  readonly name: string;
  readonly description?: string;
  readonly argumentHint?: string;
  readonly sourceInfo: SourceInfo;
}

export interface AutocompleteExtensionCommand {
  readonly name: string;
  readonly invocationName: string;
  readonly sourceInfo: SourceInfo;
  readonly description?: string;
  readonly hidden?: boolean;
  readonly disabled?: boolean;
  readonly disabledRemedy?: string;
  readonly getArgumentCompletions?: (
    argumentPrefix: string,
  ) => AutocompleteItem[] | null | Promise<AutocompleteItem[] | null>;
}

export interface AutocompleteSkillCommand {
  readonly name: string;
  readonly description?: string;
  readonly filePath: string;
  readonly sourceInfo: SourceInfo;
}

export interface InteractiveAutocompleteProviderOptions {
  readonly getModels: () => Promise<readonly AutocompleteModel[]>;
  readonly getLoginProviderOptions: () => readonly AuthSelectorProvider[];
  readonly getProfileNames: () => readonly string[];
  readonly promptTemplates: readonly AutocompletePromptCommand[];
  readonly extensionCommands: readonly AutocompleteExtensionCommand[];
  readonly skills: readonly AutocompleteSkillCommand[];
  readonly enableSkillCommands: boolean;
  readonly skillCommands: Map<string, string>;
  readonly cwd: string;
  readonly fdPath: string | undefined;
}

export function formatAutocompleteSourceTag(sourceInfo?: SourceInfo): string | undefined {
  if (!sourceInfo) return undefined;

  const scopePrefix =
    sourceInfo.scope === "user" ? "u" : sourceInfo.scope === "project" ? "p" : "t";
  const source = sourceInfo.source.trim();

  if (source === "auto" || source === "local" || source === "cli") {
    return scopePrefix;
  }

  if (source.startsWith("npm:")) {
    return `${scopePrefix}:${source}`;
  }

  const gitSource = parseGitUrl(source);
  if (gitSource) {
    const ref = gitSource.ref ? `@${gitSource.ref}` : "";
    return `${scopePrefix}:git:${gitSource.host}/${gitSource.path}${ref}`;
  }

  return scopePrefix;
}

export function createInteractiveAutocompleteProvider(
  options: InteractiveAutocompleteProviderOptions,
): AutocompleteProvider {
  const slashCommands: PaletteSlashCommand[] = BUILTIN_SLASH_COMMANDS.map((command) => {
    const aliases = getSlashCommandAliasNames(command.name);
    return {
      candidate: {
        kind: "command",
        id: `core:${command.name}`,
        displayLabel: command.name,
        invocationText: command.name,
        source: "core",
        ...(aliases.length === 0 ? {} : { aliases }),
        ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
        ...(command.description ? { inlineHint: command.description } : {}),
      },
    };
  });

  const modelCommand = slashCommands.find(
    (command) => command.candidate.invocationText === "model",
  );
  if (modelCommand) {
    modelCommand.getArgumentCompletions = async (
      prefix: string,
    ): Promise<AutocompleteItem[] | null> => {
      const models = await options.getModels();
      if (models.length === 0) return null;

      const items = models.map((model) => ({
        id: model.id,
        provider: model.provider,
        name: model.name,
        label: `${model.provider}/${model.id}`,
      }));
      return createFuzzyAutocompleteItems(items, prefix, getModelSearchText, (item) => ({
        value: item.label,
        label: item.id,
        description: item.provider,
      }));
    };
  }

  const loginCommand = slashCommands.find(
    (command) => command.candidate.invocationText === "login",
  );
  if (loginCommand) {
    loginCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
      const providers = getLoginProviderCompletionOptions(options.getLoginProviderOptions());
      return createFuzzyAutocompleteItems(
        providers,
        prefix,
        getLoginProviderSearchText,
        (provider) => ({
          value: provider.id,
          label: provider.id,
          description: formatLoginProviderCompletionDescription(provider),
        }),
      );
    };
  }

  const effortCommand = slashCommands.find(
    (command) => command.candidate.invocationText === "effort",
  );
  if (effortCommand) {
    effortCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null =>
      effortArgumentCompletions(prefix);
  }

  const profileRoute: PaletteSlashCommand = {
    candidate: {
      kind: "command",
      id: "core:profile-route",
      displayLabel: "profile",
      invocationText: "profile",
      source: "core",
      argumentHint: "<name>",
    },
    hiddenFromCommandPalette: true,
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const names = options
        .getProfileNames()
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({
          value: name,
          label: name,
          description: "switch profile and reload",
        }));
      return names.length === 0 ? null : names;
    },
  };

  const templateCommands: PaletteSlashCommand[] = options.promptTemplates.map((command) => ({
    candidate: {
      kind: "command",
      id: `template:${command.name}`,
      displayLabel: command.name,
      invocationText: command.name,
      source: formatAutocompleteSourceTag(command.sourceInfo) ?? "template",
      ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
      ...(command.description ? { inlineHint: command.description } : {}),
    },
  }));

  const builtinCommandNames = new Set([
    ...slashCommands.map((command) => command.candidate.invocationText),
    profileRoute.candidate.invocationText,
    ...BUILTIN_SLASH_COMMAND_ALIASES.map((command) => command.name),
  ]);
  const extensionCommands: PaletteSlashCommand[] = options.extensionCommands
    .filter((command) => !builtinCommandNames.has(command.name) && command.name !== "provider")
    .map((command) => ({
      candidate: {
        kind: "extension",
        id: `extension:${command.sourceInfo.path}:${command.invocationName}`,
        displayLabel: command.invocationName,
        invocationText: command.invocationName,
        source: formatAutocompleteSourceTag(command.sourceInfo) ?? "extension",
        ...(command.disabled ? { disabled: true } : {}),
        ...(command.disabledRemedy ? { disabledRemedy: command.disabledRemedy } : {}),
        ...(command.description ? { inlineHint: command.description } : {}),
      },
      ...(command.hidden === true ? { hiddenFromCommandPalette: true } : {}),
      ...(command.getArgumentCompletions === undefined
        ? {}
        : { getArgumentCompletions: command.getArgumentCompletions }),
    }));

  options.skillCommands.clear();
  const launcherSkills: AutocompleteSkillCommand[] = [];
  if (options.enableSkillCommands) {
    for (const skill of options.skills) {
      const commandName = `skill:${skill.name}`;
      options.skillCommands.set(commandName, skill.filePath);
      launcherSkills.push(skill);
    }
  }

  const provider = new CombinedAutocompleteProvider(
    [...slashCommands, profileRoute, ...templateCommands, ...extensionCommands],
    options.cwd,
    options.fdPath,
  );

  return createSkillLauncherProvider(provider, launcherSkills);
}

function createSkillLauncherProvider(
  provider: AutocompleteProvider,
  skills: readonly AutocompleteSkillCommand[],
): AutocompleteProvider {
  const commands: PaletteSlashCommand[] = skills.map((skill) => ({
    candidate: {
      kind: "extension",
      id: `skill:${skill.filePath}`,
      displayLabel: skill.name,
      invocationText: skill.name,
      source: formatAutocompleteSourceTag(skill.sourceInfo) ?? "skill",
      ...(skill.description ? { inlineHint: skill.description } : {}),
    },
  }));

  return {
    ...(commands.length === 0 ? {} : { triggerCharacters: ["$"] }),
    getSuggestions: async (lines, cursorLine, cursorCol, requestOptions) => {
      if ((lines[0] ?? "").trimStart().startsWith("/")) {
        return provider.getSuggestions(lines, cursorLine, cursorCol, requestOptions);
      }

      const textBeforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);
      const launcherMatch = /(?:^|\s)\$([^\s]*)$/u.exec(textBeforeCursor);
      if (launcherMatch !== null) {
        const query = launcherMatch[1] ?? "";
        const matches = fuzzyFilter(commands, query, (command) => command.candidate.invocationText);
        if (matches.length === 0) return null;

        return {
          items: matches.map((command) => ({
            value: command.candidate.invocationText,
            label: command.candidate.displayLabel,
            ...(command.candidate.inlineHint ? { description: command.candidate.inlineHint } : {}),
            candidate: command.candidate,
          })),
          prefix: `$${query}`,
        };
      }

      return provider.getSuggestions(lines, cursorLine, cursorCol, requestOptions);
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      if (!prefix.startsWith("$")) {
        return provider.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
      }

      const currentLine = lines[cursorLine] ?? "";
      const beforePrefix = currentLine.slice(0, cursorCol - prefix.length);
      const afterCursor = currentLine.slice(cursorCol);
      const newLines = [...lines];
      newLines[cursorLine] = `${beforePrefix}$${item.value}${afterCursor}`;
      return {
        lines: newLines,
        cursorLine,
        cursorCol: beforePrefix.length + item.value.length + 1,
      };
    },
    shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) =>
      provider.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true,
  };
}
