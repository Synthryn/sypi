import {
  getBuiltinSlashCommandAliases,
  getBuiltinSlashCommandNames,
  getBuiltinSlashCommands,
} from "./command-manifest.ts";
import type { SourceInfo } from "./source-info.ts";

export type SlashCommandSource = "extension" | "prompt" | "skill";

export interface SlashCommandInfo {
  name: string;
  description?: string;
  source: SlashCommandSource;
  sourceInfo: SourceInfo;
}

export interface BuiltinSlashCommand {
  name: string;
  description: string;
  argumentHint?: string;
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = getBuiltinSlashCommands();
export const BUILTIN_SLASH_COMMAND_ALIASES = getBuiltinSlashCommandAliases();

export function getSlashCommandAliasNames(canonicalName: string): readonly string[] {
  return BUILTIN_SLASH_COMMAND_ALIASES.filter((alias) => alias.canonicalName === canonicalName).map(
    (alias) => alias.name,
  );
}

export function resolveBuiltinSlashCommandAlias(raw: string): string {
  const match = /^\/([a-z0-9_:-]+)([\s\S]*)$/.exec(raw);
  if (match === null) return raw;
  const name = match[1];
  const suffix = match[2] ?? "";
  const alias = BUILTIN_SLASH_COMMAND_ALIASES.find((candidate) => candidate.name === name);
  if (alias === undefined || (alias.bare === true && suffix.trim() !== "")) return raw;
  const route = alias.route === undefined ? "" : ` ${alias.route}`;
  return `/${alias.canonicalName}${route}${suffix}`;
}

export interface UnknownSlashCommand {
  name: string;
  suggestion?: string;
}

function parseSlashCommand(raw: string): string | undefined {
  if (!raw.startsWith("/") || /[\r\n]/.test(raw)) return undefined;
  const match = /^\/([a-z0-9_:-]+)(?:\s[\s\S]*)?$/.exec(raw.trim());
  return match?.[1];
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let previous: number[] = [];
  for (let j = 0; j <= n; j++) previous.push(j);
  for (let i = 1; i <= m; i++) {
    const current: number[] = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      current.push(
        Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost),
      );
    }
    previous = current;
  }
  return previous[n] ?? 0;
}

function suggestCommand(name: string, candidates: readonly string[]): string | undefined {
  let suggestion: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = levenshtein(name, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      suggestion = candidate;
    }
  }
  return bestDistance <= Math.max(2, Math.floor(name.length / 2)) ? suggestion : undefined;
}

export function findUnknownSlashCommand(
  raw: string,
  registeredCommandNames: readonly string[],
): UnknownSlashCommand | undefined {
  const name = parseSlashCommand(raw);
  if (name === undefined || name.startsWith("skill:")) return undefined;
  const builtinNames = getBuiltinSlashCommandNames();
  const builtinAliases = BUILTIN_SLASH_COMMAND_ALIASES.map((alias) => alias.name);
  const candidates = [...builtinNames, ...builtinAliases, ...registeredCommandNames];
  if (candidates.includes(name)) return undefined;
  const suggestion = suggestCommand(name, candidates);
  return suggestion === undefined ? { name } : { name, suggestion };
}
