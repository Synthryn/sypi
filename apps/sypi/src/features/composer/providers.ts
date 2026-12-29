import type { ActionMeta } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { actionIconId } from "../../actions/action-icons.ts";
import { fileIconKey } from "../../theme/icons/table.ts";
import type { ArgumentKind } from "./arguments.ts";
import { completions } from "./model.ts";
import { matchRank } from "./match-rank.ts";
import type { SkillInfo } from "./sources.ts";

type ComposerConfig = SypiConfig["composer"];

/** The prefix providers; each is switched, prefixed and capped by its own settings. */
export type ProviderKind = "slash" | "file" | "skill" | "argument" | "ref" | "model";

/** The word being completed: what follows its prefix, and the prefix is at `start` in the draft. */
export interface Trigger {
  readonly kind: ProviderKind;
  readonly query: string;
  readonly start: number;
  /** For `argument`: what the command takes. */
  readonly argument?: ArgumentKind;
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

/**
 * The word under completion at the end of `draft`, or `undefined` when no enabled provider owns it.
 * `argumentOf` says what a typed command name takes (nothing: its text is not completed).
 */
export function findTrigger(
  draft: string,
  config: ComposerConfig,
  argumentOf: (command: string) => ArgumentKind | undefined = () => undefined,
): Trigger | undefined {
  if (
    config.slashEnabled &&
    draft.startsWith(config.slashPrefix) &&
    !/\s/u.test(draft.slice(config.slashPrefix.length))
  ) {
    return { kind: "slash", query: draft.slice(config.slashPrefix.length), start: 0 };
  }
  if (config.slashEnabled && config.argEnabled && draft.startsWith(config.slashPrefix)) {
    const typed = /^(\S+)[ \t]+([^\n]*)$/u.exec(draft.slice(config.slashPrefix.length));
    const argument = typed?.[1] === undefined ? undefined : argumentOf(typed[1]);
    if (typed !== null && argument !== undefined) {
      const query = typed[2] ?? "";
      return { kind: "argument", query, start: draft.length - query.length, argument };
    }
  }
  // `@"two words` is one mention until its quote closes.
  const open = config.fileEnabled ? draft.lastIndexOf(`${config.filePrefix}"`) : -1;
  if (open === 0 || (open > 0 && /\s/u.test(draft.charAt(open - 1)))) {
    const query = draft.slice(open + config.filePrefix.length + 1);
    if (!/["\n]/u.test(query)) return { kind: "file", query, start: open };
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
  if (config.modelEnabled && lead === config.modelPrefix) {
    return { kind: "model", query: word.slice(1), start };
  }
  if (config.refEnabled && lead === config.refPrefix && /^\d+$/u.test(word.slice(1))) {
    return { kind: "ref", query: word.slice(1), start };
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
    readonly retitled?: boolean | undefined;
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

/** Whether a word begins at `at`: after a separator, or at a capital following a small letter. */
const wordStart = (path: string, at: number): boolean =>
  at === 0 ||
  /[/_\-. ]/u.test(path.charAt(at - 1)) ||
  (/\p{Lu}/u.test(path.charAt(at)) && /\p{Ll}/u.test(path.charAt(at - 1)));

/**
 * The rank of letters scattered through `path`, a jump to the start of a word costing 1 however far
 * it is. `word` must be a subsequence of the lower-cased path.
 */
function scatteredRank(path: string, word: string): number {
  const lower = path.toLowerCase();
  // The latest place each letter can sit with the letters after it still to come.
  const latest: number[] = [];
  for (let k = word.length - 1, from = lower.length; k >= 0; k -= 1) {
    from = lower.lastIndexOf(word.charAt(k), from - 1);
    latest[k] = from;
  }
  let cursor = -1;
  let cost = 0;
  for (let k = 0; k < word.length; k += 1) {
    const letter = word.charAt(k);
    let next = lower.indexOf(letter, cursor + 1);
    if (cursor < 0 || next !== cursor + 1) {
      let at = next;
      while (at >= 0 && at <= (latest[k] ?? -1) && !wordStart(path, at))
        at = lower.indexOf(letter, at + 1);
      const jumped = at >= 0 && at <= (latest[k] ?? -1);
      if (cursor >= 0) cost += jumped ? 1 : next - cursor - 1;
      if (jumped) next = at;
    }
    cursor = next;
  }
  return 100 + cost;
}

/** Lower is better: the whole path or its name, every word of the query matching somewhere. */
function pathRank(
  path: string,
  words: readonly string[],
  mode: ComposerConfig["completionMatch"],
): number | undefined {
  let total = 0;
  for (const word of words) {
    const whole = matchRank(path, word, mode);
    const name = word.includes("/") ? undefined : matchRank(basename(path), word, mode);
    let rank = Math.min(whole ?? Infinity, name ?? Infinity);
    if (rank === Infinity) return undefined;
    if (rank >= 100) rank = Math.min(rank, scatteredRank(path, word));
    total += rank;
  }
  // Each folder level counts a little, so a file near the root beats a deep one of a like match.
  return total + (path.split("/").length - (path.endsWith("/") ? 2 : 1)) / 4;
}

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
    const words = needle.split(" ").filter((word) => word !== "");
    for (const path of paths) {
      const rank = pathRank(path, words, config.fileMatch);
      if (rank !== undefined) ranked.push({ path, rank });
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
