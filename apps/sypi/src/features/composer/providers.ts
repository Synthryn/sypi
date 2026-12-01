import type { ActionMeta } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { actionIconId } from "../../actions/action-icons.ts";
import { fileIconKey } from "../../theme/icons/table.ts";
import { completions, matchRank } from "./model.ts";
import { META_KINDS, META_KIND_NAMES } from "../../../../../packages/protocol/src/meta-address.ts";
import type { AddressListing, SkillInfo } from "./sources.ts";

type ComposerConfig = SypiConfig["composer"];

/** The prefix providers; each is switched, prefixed and capped by its own settings. */
export type ProviderKind = "slash" | "file" | "skill";

/** The word being completed: what follows its prefix, and the prefix is at `start` in the draft. */
export interface Trigger {
  readonly kind: ProviderKind;
  readonly query: string;
  readonly start: number;
}

/** One popover row; accepting it replaces the trigger word with `replacement`. */
export interface Candidate {
  readonly key: string;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly detail: string;
  readonly replacement: string;
  /** The text already is the replacement without its trailing space: Enter sends instead of accepting. */
  readonly exact: boolean;
  /** A folder: accepting keeps the popover open to browse inside it. */
  readonly folder: boolean;
  /** The `config.icons` key of the glyph drawn before the label (a command's semantic icon id); empty for none. */
  readonly icon: string;
}

/** The word under completion at the end of `draft`, or `undefined` when no enabled provider owns it. */
export function findTrigger(draft: string, config: ComposerConfig): Trigger | undefined {
  if (
    config.slashEnabled &&
    draft.startsWith(config.slashPrefix) &&
    !/\s/u.test(draft.slice(config.slashPrefix.length))
  ) {
    return { kind: "slash", query: draft.slice(config.slashPrefix.length), start: 0 };
  }
  const word = /\S*$/u.exec(draft)?.[0] ?? "";
  const start = draft.length - word.length;
  if (start > 0 && !/\s/u.test(draft.charAt(start - 1))) return undefined;
  const lead = word.slice(0, 1);
  if (config.fileEnabled && lead === config.filePrefix) {
    return { kind: "file", query: word.slice(1), start };
  }
  if (config.skillEnabled && lead === config.skillPrefix) {
    return { kind: "skill", query: word.slice(1), start };
  }
  return undefined;
}

/** A prompt that is a shell line: the command and whether its output goes to the model. */
export interface ShellLine {
  readonly command: string;
  readonly addToContext: boolean;
}

/**
 * The command after the shell prefix when the whole prompt is a shell line. A doubled prefix
 * flips `shellAddToContext` for that one command.
 */
export function shellCommand(text: string, config: ComposerConfig): ShellLine | undefined {
  if (!config.shellEnabled || !text.startsWith(config.shellPrefix)) return undefined;
  const rest = text.slice(config.shellPrefix.length);
  const doubled = rest.startsWith(config.shellPrefix);
  const command = (doubled ? rest.slice(config.shellPrefix.length) : rest).trim();
  return command === ""
    ? undefined
    : { command, addToContext: config.shellAddToContext !== doubled };
}

export function slashCandidates(
  actions: readonly (Pick<ActionMeta, "id" | "title" | "slash"> & {
    readonly icon?: string | undefined;
  })[],
  query: string,
  config: ComposerConfig,
): Candidate[] {
  const prefix = config.slashPrefix;
  return completions(actions, query, config.completionMatch)
    .slice(0, config.slashMaxResults)
    .map((item) => ({
      key: item.actionId,
      label: `${prefix}${item.name}`,
      aliases: item.aliases.map((alias) => `${prefix}${alias}`),
      detail: item.title,
      replacement: `${prefix}${item.name} `,
      exact: item.name === query,
      folder: false,
      icon: actionIconId(item.icon),
    }));
}

const basename = (path: string): string => /[^/]*\/?$/u.exec(path)?.[0] ?? path;

/**
 * Workspace paths for the typed text: a query ending in `/` (or empty) lists that folder's own
 * entries, anything else is matched against whole paths and, without a `/`, against names too.
 */
export function pathCandidates(
  paths: readonly string[],
  query: string,
  config: ComposerConfig,
): Candidate[] {
  const needle = query.toLowerCase();
  let hits: string[];
  if (query === "" || query.endsWith("/")) {
    hits = paths
      .filter((path) => path.length > query.length && path.startsWith(query))
      .filter((path) => !path.slice(query.length, -1).includes("/"))
      .toSorted((a, b) => Number(b.endsWith("/")) - Number(a.endsWith("/")) || a.localeCompare(b));
  } else {
    const ranked: { path: string; rank: number }[] = [];
    for (const path of paths) {
      const whole = matchRank(path, needle, config.fileMatch);
      const name = needle.includes("/")
        ? undefined
        : matchRank(basename(path), needle, config.fileMatch);
      const rank = Math.min(whole ?? Infinity, name ?? Infinity);
      if (rank !== Infinity) ranked.push({ path, rank });
    }
    hits = ranked
      .toSorted(
        (a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path),
      )
      .map((r) => r.path);
  }
  const prefix = config.filePrefix;
  return hits.slice(0, config.fileMaxResults).map((path) => {
    const folder = path.endsWith("/");
    const shown = /\s/u.test(path) ? `"${path}"` : path;
    return {
      key: path,
      label: `${prefix}${path}`,
      aliases: [],
      detail: "",
      replacement: `${prefix}${shown}${folder ? "" : " "}`,
      exact: path === query,
      folder,
      icon: fileIconKey(path),
    };
  });
}

export function skillCandidates(
  skills: readonly SkillInfo[],
  query: string,
  config: ComposerConfig,
): Candidate[] {
  const needle = query.toLowerCase();
  const prefix = config.skillPrefix;
  const ranked: { skill: SkillInfo; rank: number }[] = [];
  for (const skill of skills) {
    const rank = matchRank(skill.name, needle, config.skillMatch);
    if (rank !== undefined) ranked.push({ skill, rank });
  }
  return ranked
    .toSorted((a, b) => a.rank - b.rank || a.skill.name.localeCompare(b.skill.name))
    .slice(0, config.skillMaxResults)
    .map(({ skill }) => ({
      key: skill.name,
      label: `${prefix}${skill.name}`,
      aliases: [],
      detail: skill.description,
      replacement: `${prefix}${skill.name} `,
      exact: skill.name === query,
      folder: false,
      icon: "skill",
    }));
}

/**
 * Meta address completions for the word after the file prefix: `@ag` offers `@agents/`, `@agents/`
 * offers the runtime's ids. Only kind names that start with the typed text count; ids match like paths.
 */
export function addressCandidates(
  typed: string,
  listing: AddressListing | undefined,
  config: ComposerConfig,
): Candidate[] {
  const prefix = config.filePrefix;
  const slash = typed.indexOf("/");
  if (slash < 0) {
    const needle = typed.toLowerCase();
    const names = new Set<string>([...META_KIND_NAMES, ...(listing?.kinds ?? [])]);
    return [...names]
      .filter((name) => name.startsWith(needle))
      .map((name) => ({
        key: `address:${name}`,
        label: `${prefix}${name}/`,
        aliases: [],
        detail: (META_KINDS as Readonly<Record<string, string>>)[name] ?? "a package's own kind",
        replacement: `${prefix}${name}/`,
        exact: false,
        folder: true,
        icon: fileIconKey("x/"),
      }));
  }
  const kind = typed.slice(0, slash);
  const needle = typed.slice(slash + 1).toLowerCase();
  return (listing?.entries ?? [])
    .filter((entry) => matchRank(entry.path, needle, config.fileMatch) !== undefined)
    .slice(0, config.fileMaxResults)
    .map((entry) => {
      const text = `${kind}/${entry.path}`;
      return {
        key: `address:${text}`,
        label: `${prefix}${text}`,
        aliases: [],
        detail: entry.detail,
        replacement: /\s/u.test(text) ? `${prefix}"${text}" ` : `${prefix}${text} `,
        exact: text === typed,
        folder: false,
        icon: fileIconKey(entry.path),
      };
    });
}

/** Paths and addresses in one list: kinds the typed text starts lead, unless a workspace folder has the same name. */
export function withAddresses(
  paths: readonly Candidate[],
  addresses: readonly Candidate[],
  typed: string,
): Candidate[] {
  if (typed === "" || typed.includes("/")) return [...paths, ...addresses];
  const free = addresses.filter((item) => !paths.some((path) => path.label === item.label));
  return [...free, ...paths];
}
