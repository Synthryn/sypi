import type { CommandDefinition } from "./command-manifest.ts";

export interface BuiltinCommandAlias {
  name: string;
  canonicalName: string;
  bare?: boolean;
  route?: string;
}

export function getBuiltinSlashCommandAliases(
  manifest: readonly CommandDefinition[],
): readonly BuiltinCommandAlias[] {
  const canonicalNames = new Set<string>();
  for (const command of manifest) {
    if (command.slash === undefined) continue;
    if (canonicalNames.has(command.slash.name)) {
      throw new Error(`Duplicate built-in slash command: /${command.slash.name}`);
    }
    canonicalNames.add(command.slash.name);
  }

  const aliasNames = new Set<string>();
  const aliases: BuiltinCommandAlias[] = [];
  for (const command of manifest) {
    if (command.slash === undefined) continue;
    for (const entry of command.slash.aliases ?? []) {
      const alias = typeof entry === "string" ? { name: entry } : entry;
      if (canonicalNames.has(alias.name)) {
        throw new Error(`Built-in slash alias /${alias.name} conflicts with a canonical command`);
      }
      if (aliasNames.has(alias.name)) {
        throw new Error(`Duplicate built-in slash alias: /${alias.name}`);
      }
      aliasNames.add(alias.name);
      aliases.push({
        name: alias.name,
        canonicalName: command.slash.name,
        ...(alias.bare === true ? { bare: true } : {}),
        ...(alias.route === undefined ? {} : { route: alias.route }),
      });
    }
  }
  return aliases;
}
