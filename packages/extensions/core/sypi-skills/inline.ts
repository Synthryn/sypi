import type { AutocompleteItem, AutocompleteProvider } from "@synthryn/sypi-tui";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

const SKILL_ALIAS_RE = /\$([A-Za-z0-9][A-Za-z0-9._-]*)(?![A-Za-z0-9._-])/gu;
const SKILL_AUTOCOMPLETE_RE = /(?:^|[ \t])(\$[A-Za-z0-9._-]*)$/u;
const SKILL_AUTOCOMPLETE_STOP_RE = /(?:^|[ \t])\$[A-Za-z0-9._-]*[ \t]$/u;
const MAX_AUTOCOMPLETE_ITEMS = 20;

function skillName(command: ReturnType<ExtensionAPI["getCommands"]>[number]): string | undefined {
  if (command.source !== "skill") return undefined;
  const name = command.name.startsWith("skill:")
    ? command.name.slice("skill:".length)
    : command.name;
  return name === "" ? undefined : name;
}

/** Return distinct skill names from the host's current command registry. */
export function getInlineSkillNames(api: ExtensionAPI): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const command of api.getCommands()) {
    const name = skillName(command);
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/** Return known skill aliases referenced as complete `$name` tokens. */
export function referencedInlineSkills(
  text: string,
  knownSkillNames: ReadonlySet<string>,
): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(SKILL_ALIAS_RE)) {
    const name = match[1];
    if (name !== undefined && knownSkillNames.has(name) && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

function skillAutocompleteItems(api: ExtensionAPI, query: string): AutocompleteItem[] {
  const items: AutocompleteItem[] = [];
  for (const command of api.getCommands()) {
    const name = skillName(command);
    if (
      name === undefined ||
      !name.startsWith(query) ||
      items.some((item) => item.value === `$${name}`)
    ) {
      continue;
    }
    items.push({
      value: `$${name}`,
      label: `$${name}`,
      ...(command.description === undefined ? {} : { description: command.description }),
    });
    if (items.length === MAX_AUTOCOMPLETE_ITEMS) break;
  }
  return items;
}

/** Wrap the host provider with `$skill` completion without replacing it. */
export function createInlineSkillAutocompleteProvider(
  api: ExtensionAPI,
  current: AutocompleteProvider,
): AutocompleteProvider {
  return {
    triggerCharacters: ["$"],
    async getSuggestions(lines, cursorLine, cursorCol, options) {
      const beforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);
      if ((lines[0] ?? "").trimStart().startsWith("/")) {
        return current.getSuggestions(lines, cursorLine, cursorCol, options);
      }
      if (!options.force && SKILL_AUTOCOMPLETE_STOP_RE.test(beforeCursor)) return null;
      const prefix = beforeCursor.match(SKILL_AUTOCOMPLETE_RE)?.[1];
      if (prefix === undefined) {
        return current.getSuggestions(lines, cursorLine, cursorCol, options);
      }
      const items = skillAutocompleteItems(api, prefix.slice(1));
      return items.length === 0
        ? current.getSuggestions(lines, cursorLine, cursorCol, options)
        : { prefix, items };
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
    shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
      return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
    },
  };
}

/** Register the inline alias input transform and TUI-only autocomplete. */
export function registerInlineSkillIdentifier(api: ExtensionAPI): void {
  api.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.addAutocompleteProvider((current) =>
      createInlineSkillAutocompleteProvider(api, current),
    );
  });

  api.on("input", (event) => {
    if (event.source === "extension" || !event.text.includes("$")) {
      return { action: "continue" };
    }
    if (event.text.trimStart().startsWith("/")) return { action: "continue" };
    const names = referencedInlineSkills(event.text, new Set(getInlineSkillNames(api)));
    if (names.length !== 1) return { action: "continue" };
    return { action: "transform", text: `/skill:${names[0]} ${event.text}` };
  });
}
