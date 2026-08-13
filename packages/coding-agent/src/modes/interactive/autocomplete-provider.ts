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
import {
  COMPOSER_CONTEXT_REFERENCES,
  type ComposerContextReferenceItem,
} from "./composer-context.ts";
import type { ComposerShellCommand } from "./composer-project-commands.ts";
import { SETTINGS_CATEGORY_ORDER, settingsRouteCandidates } from "./components/settings-catalog.ts";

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
  readonly commandPalette?: "inherited";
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

type RoutedExtensionCommand = PaletteSlashCommand & {
  readonly commandPalette?: "inherited";
  readonly hiddenFromInheritedPalette?: boolean;
};

export interface InteractiveAutocompleteProviderOptions {
  readonly getModels: () => Promise<readonly AutocompleteModel[]>;
  readonly getLoginProviderOptions: () => readonly AuthSelectorProvider[];
  readonly getProfileNames: () => readonly string[];
  readonly promptTemplates: readonly AutocompletePromptCommand[];
  readonly extensionCommands: readonly AutocompleteExtensionCommand[];
  readonly skills: readonly AutocompleteSkillCommand[];
  readonly enableSkillCommands: boolean;
  readonly skillCommands: Map<string, string>;
  readonly getComposerHistory: () => readonly string[];
  readonly getShellCommands: () => readonly ComposerShellCommand[];
  readonly getSettingValue: (id: string) => string | undefined;
  readonly cwd: string;
  readonly fdPath: string | undefined;
}

const SETTINGS_CANDIDATE_PREFIX = "settings:";
const SETTINGS_PREFIX = ":";
const SETTINGS_ROUTE_PATTERN = /^\s*:([^\s]*)$/u;
const INHERITED_PREFIX = ">";
const INHERITED_ROUTE_PATTERN = /^\s*>([^\s]*)$/u;
const CONTEXT_CANDIDATE_PREFIX = "context:";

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

function settingAutocompleteItems(
  prefix: string,
  getValue: (id: string) => string | undefined,
): AutocompleteItem[] {
  const includeDebug = getValue("debug-mode") === "true";
  const candidates = [
    ...SETTINGS_CATEGORY_ORDER.filter((category) => includeDebug || category !== "debug").map(
      (category) => ({
        id: `category:${category}`,
        route: category,
        label: category.replaceAll("-", " "),
        description: "settings category",
        searchText: category,
      }),
    ),
    ...settingsRouteCandidates(includeDebug)
      .filter((route) => route.id !== route.category)
      .map((route) => {
        const current = getValue(route.id);
        return {
          id: route.id,
          route: route.route,
          label: route.label,
          description: `${route.group}${current === undefined ? "" : ` · current ${current}`}`,
          searchText: `${route.id} ${route.label} ${route.category} ${route.group}`,
        };
      }),
  ];
  return fuzzyFilter(candidates, prefix, (candidate) => candidate.searchText).map((candidate) => ({
    value: candidate.route,
    label: candidate.label,
    description: candidate.description,
    candidate: {
      kind: "argument",
      id: `${SETTINGS_CANDIDATE_PREFIX}${candidate.id}`,
      displayLabel: candidate.label,
      invocationText: candidate.route,
      source: "settings",
      inlineHint: candidate.description,
    },
  }));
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

  const settingsCommand = slashCommands.find(
    (command) => command.candidate.invocationText === "settings",
  );
  if (settingsCommand) {
    settingsCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
      const items = settingAutocompleteItems(prefix, options.getSettingValue);
      return items.length === 0 ? null : items;
    };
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
  const extensionCommands: RoutedExtensionCommand[] = options.extensionCommands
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
      ...(command.commandPalette === "inherited" || command.hidden === true
        ? { hiddenFromCommandPalette: true }
        : {}),
      ...(command.commandPalette === "inherited" ? { commandPalette: "inherited" } : {}),
      ...(command.hidden === true ? { hiddenFromInheritedPalette: true } : {}),
      ...(command.getArgumentCompletions === undefined
        ? {}
        : { getArgumentCompletions: command.getArgumentCompletions }),
    }));
  const inheritedPaletteCommands: PaletteSlashCommand[] = extensionCommands.filter(
    (command) =>
      command.commandPalette === "inherited" && command.hiddenFromInheritedPalette !== true,
  );

  options.skillCommands.clear();
  const launcherSkills: AutocompleteSkillCommand[] = [];
  if (options.enableSkillCommands) {
    for (const skill of options.skills) {
      const commandName = `skill:${skill.name}`;
      options.skillCommands.set(commandName, skill.filePath);
      launcherSkills.push(skill);
    }
  }

  let provider: AutocompleteProvider = new CombinedAutocompleteProvider(
    [...slashCommands, profileRoute, ...templateCommands, ...extensionCommands],
    options.cwd,
    options.fdPath,
  );

  provider = createContextReferenceProvider(provider);
  provider = createSkillLauncherProvider(provider, launcherSkills);
  provider = createSettingsRouteProvider(provider, options.getSettingValue);
  provider = createInheritedLauncherProvider(provider, inheritedPaletteCommands);
  return createShellLauncherProvider(
    provider,
    options.getComposerHistory,
    options.getShellCommands,
  );
}

function createSettingsRouteProvider(
  provider: AutocompleteProvider,
  getValue: (id: string) => string | undefined,
): AutocompleteProvider {
  return {
    triggerCharacters: [...new Set([...(provider.triggerCharacters ?? []), SETTINGS_PREFIX])],
    getSuggestions: async (lines, cursorLine, cursorCol, requestOptions) => {
      const currentLine = lines[cursorLine] ?? "";
      const beforeCursor = currentLine.slice(0, cursorCol);
      const match = SETTINGS_ROUTE_PATTERN.exec(beforeCursor);
      if (match !== null) {
        const query = match[1] ?? "";
        const settings = settingAutocompleteItems(query, getValue);
        return settings.length === 0
          ? null
          : { items: settings, prefix: `${SETTINGS_PREFIX}${query}` };
      }
      const base = await provider.getSuggestions(lines, cursorLine, cursorCol, requestOptions);
      return base;
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      if (item.candidate?.id.startsWith(SETTINGS_CANDIDATE_PREFIX) === true) {
        return replacePrefix(lines, cursorLine, cursorCol, prefix, `/settings ${item.value}`);
      }
      return provider.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
    shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) =>
      provider.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true,
  };
}

function createContextReferenceProvider(provider: AutocompleteProvider): AutocompleteProvider {
  return {
    triggerCharacters: [...new Set([...(provider.triggerCharacters ?? []), "@"])],
    getSuggestions: async (lines, cursorLine, cursorCol, requestOptions) => {
      const beforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);
      const match = /(?:^|\s)(@[^\s]*)$/u.exec(beforeCursor);
      if (match === null) {
        return provider.getSuggestions(lines, cursorLine, cursorCol, requestOptions);
      }
      const prefix = match[1] ?? "@";
      const query = prefix.slice(1);
      const base = await provider.getSuggestions(lines, cursorLine, cursorCol, requestOptions);
      const symbolTemplate = COMPOSER_CONTEXT_REFERENCES.find((item) => item.value === "@symbol:");
      const references: readonly ComposerContextReferenceItem[] =
        query.startsWith("symbol:") && symbolTemplate !== undefined
          ? [{ ...symbolTemplate, value: `@${query}`, label: query }]
          : fuzzyFilter(
              [...COMPOSER_CONTEXT_REFERENCES],
              query,
              (item) => `${item.value.slice(1)} ${item.label} ${item.description}`,
            );
      const referenceItems: AutocompleteItem[] = references.map((item) => ({
        value: item.value,
        label: item.label,
        description: item.description,
        candidate: {
          kind: "reference",
          id: `${CONTEXT_CANDIDATE_PREFIX}${item.value}`,
          displayLabel: item.label,
          invocationText: item.value,
          source: "session",
          inlineHint: item.description,
        },
      }));
      const fileItems = base?.prefix === prefix ? base.items : [];
      return { items: [...referenceItems, ...fileItems], prefix };
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      if (item.candidate?.id.startsWith(CONTEXT_CANDIDATE_PREFIX) === true) {
        const continues = item.value.endsWith(":");
        return replacePrefix(
          lines,
          cursorLine,
          cursorCol,
          prefix,
          `${item.value}${continues ? "" : " "}`,
        );
      }
      return provider.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
    shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) =>
      provider.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true,
  };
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

function createInheritedLauncherProvider(
  provider: AutocompleteProvider,
  commands: readonly PaletteSlashCommand[],
): AutocompleteProvider {
  return {
    triggerCharacters: [
      ...new Set([
        ...(provider.triggerCharacters ?? []),
        ...(commands.length === 0 ? [] : [INHERITED_PREFIX]),
      ]),
    ],
    getSuggestions: async (lines, cursorLine, cursorCol, requestOptions) => {
      const beforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);
      const launcherMatch = INHERITED_ROUTE_PATTERN.exec(beforeCursor);
      if (launcherMatch === null) {
        return provider.getSuggestions(lines, cursorLine, cursorCol, requestOptions);
      }

      const query = launcherMatch[1] ?? "";
      const matches = fuzzyFilter(
        [...commands],
        query,
        (command) => command.candidate.invocationText + " " + (command.candidate.inlineHint ?? ""),
      );
      if (matches.length === 0) return null;

      return {
        items: matches.map((command) => {
          const disabledHint = command.candidate.disabled
            ? "disabled" +
              (command.candidate.disabledRemedy === undefined
                ? ""
                : ": " + command.candidate.disabledRemedy)
            : undefined;
          const description = [command.candidate.inlineHint, disabledHint]
            .filter((hint): hint is string => hint !== undefined)
            .join(" ");
          return {
            value: command.candidate.invocationText,
            label: command.candidate.disabled
              ? command.candidate.displayLabel + " [disabled]"
              : command.candidate.displayLabel,
            ...(description ? { description } : {}),
            candidate: command.candidate,
          };
        }),
        prefix: INHERITED_PREFIX + query,
      };
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      if (!prefix.startsWith(INHERITED_PREFIX)) {
        return provider.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
      }
      return replacePrefix(lines, cursorLine, cursorCol, prefix, "/" + item.value);
    },
    shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) =>
      provider.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true,
  };
}

function createShellLauncherProvider(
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
        items: matches.map((command) => ({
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
        })),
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
    triggerCharacters: [
      ...new Set([...(provider.triggerCharacters ?? []), ...(commands.length === 0 ? [] : ["$"])]),
    ],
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
