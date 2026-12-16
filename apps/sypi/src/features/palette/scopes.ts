import type { SypiConfig } from "../../config/schema.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { Entities } from "../../state/entities.ts";

export const SCOPE_IDS = ["commands", "sessions", "settings", "profiles", "messages"] as const;
export type ScopeId = (typeof SCOPE_IDS)[number];

/** The scope words, as settings spell them. */
export const scopeWords = (config: SypiConfig): Readonly<Record<ScopeId, string>> => ({
  commands: config.palette.scopeCommands,
  sessions: config.palette.scopeSessions,
  settings: config.palette.scopeSettings,
  profiles: config.palette.scopeProfiles,
  messages: config.palette.scopeMessages,
});

/** A query's scope (its first word, when that is a scope word) and the text left to search for. */
export function parseQuery(
  query: string,
  config: SypiConfig,
): { readonly scope: ScopeId | undefined; readonly text: string } {
  const word = /^\S+/u.exec(query.trimStart())?.[0]?.toLowerCase();
  const words = scopeWords(config);
  const scope = SCOPE_IDS.find((id) => words[id] !== "" && words[id].toLowerCase() === word);
  return scope === undefined
    ? { scope, text: query.trim() }
    : {
        scope,
        text: query
          .trimStart()
          .slice(word?.length ?? 0)
          .trim(),
      };
}

const MID_WORD = 500;

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const wordChar = (code: number): boolean =>
  code < 128
    ? (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57)
    : LETTER_OR_DIGIT.test(String.fromCodePoint(code));

/** Whether a word (a letter or digit not preceded by one) starts at `index`. */
function wordStart(haystack: string, index: number): boolean {
  if (!wordChar(haystack.codePointAt(index) ?? 0)) return false;
  if (index === 0) return true;
  const before = haystack.charCodeAt(index - 1);
  const low = before >= 0xdc00 && before <= 0xdfff && index >= 2;
  return !wordChar(low ? (haystack.codePointAt(index - 2) ?? before) : before);
}

/** Lower is better; `undefined` when `needle` is neither inside `haystack` nor spread over it in order. */
function score(haystack: string, needle: string): number | undefined {
  const at = haystack.indexOf(needle);
  if (at >= 0) {
    // A word that begins with the text beats the text inside a word, which beats a spread match.
    for (let i = at; i >= 0; i = haystack.indexOf(needle, i + 1))
      if (wordStart(haystack, i)) return i;
    return MID_WORD + at;
  }
  let found = 0;
  for (const letter of haystack) {
    if (letter === needle[found]) found++;
    if (found === needle.length) return 1000;
  }
  return undefined;
}

/** `items` that match `text`, best first; all of them, in order, for empty text. */
export function rank<T extends { readonly label: string; readonly keywords?: string }>(
  items: readonly T[],
  text: string,
): readonly T[] {
  const needle = text.toLowerCase();
  if (needle === "") return items;
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const own = score(item.label.toLowerCase(), needle);
    const extra =
      item.keywords === undefined ? undefined : score(item.keywords.toLowerCase(), needle);
    const best = own ?? (extra === undefined ? undefined : extra + 2000);
    if (best !== undefined) scored.push({ item, score: best });
  }
  return scored.toSorted((a, b) => a.score - b.score).map((entry) => entry.item);
}

/** The text of an assistant message: its text blocks, in order, thinking left out. */
function textOf(state: ClientState, messageId: string): string {
  const message = state.entities.messages[messageId];
  if (message === undefined) return "";
  return message.blockIds
    .map((id) => state.entities.blocks[id])
    .filter((block) => block?.kind === "text")
    .map((block) => block?.text ?? "")
    .join("\n");
}

export interface Captured {
  readonly id: string;
  readonly text: string;
  /** `text` lowercased once, so each keystroke's filter does not redo it for every message. */
  readonly lower: string;
}

const captured = new WeakMap<
  Entities,
  { sessionId: string | undefined; found: readonly Captured[] }
>();

/** The assistant messages the open session holds, newest first. */
export function capturedMessages(state: ClientState): readonly Captured[] {
  const known = captured.get(state.entities);
  if (known !== undefined && known.sessionId === state.activeSessionId) return known.found;
  const sessionId = state.activeSessionId;
  const ids = sessionId === undefined ? [] : (state.entities.sessions[sessionId]?.messageIds ?? []);
  const found = ids
    .filter((id) => state.entities.messages[id]?.role === "assistant")
    .map((id) => ({ id, text: textOf(state, id) }))
    .filter((message) => message.text !== "")
    .map((message) => ({ ...message, lower: message.text.toLowerCase() }))
    .toReversed();
  captured.set(state.entities, { sessionId: state.activeSessionId, found });
  return found;
}

/** About `size` characters of `text` around the first `needle` in it, on one line. */
export function excerpt(text: string, needle: string, size: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  const at = needle === "" ? 0 : Math.max(0, line.toLowerCase().indexOf(needle.toLowerCase()));
  const start = Math.max(0, at - Math.floor(size / 4));
  return line.slice(start, start + size);
}

/** `label` cut to `size` characters (ellipsis included) without splitting a surrogate pair. */
export function clampLabel(label: string, size: number): string {
  const line = label.replace(/\s+/gu, " ").trim();
  if (line.length <= size) return line;
  const head = line.slice(0, size - 1);
  return `${/[\ud800-\udbff]$/u.test(head) ? head.slice(0, -1) : head}…`;
}

/** Leading scope token of `query` (case-insensitive) when it matches one of `words`, plus the remaining text. */
export function splitScopeQuery(
  query: string,
  words: readonly string[],
): { readonly active: string | undefined; readonly rest: string } {
  const trimmed = query.trimStart();
  const token = /^\S+/u.exec(trimmed)?.[0];
  if (token === undefined) return { active: undefined, rest: "" };
  const lower = token.toLowerCase();
  const match = words.find((word) => word !== "" && word.toLowerCase() === lower);
  if (match === undefined) return { active: undefined, rest: trimmed };
  return { active: match.toLowerCase(), rest: trimmed.slice(token.length).trimStart() };
}

/** Toggles or switches the leading `@scope ` prefix in `query`, preserving any search terms after it. */
export function toggleScopeQuery(query: string, word: string, allWords: readonly string[]): string {
  const { active, rest } = splitScopeQuery(query, allWords);
  if (active === word.toLowerCase()) return rest;
  return rest === "" ? `${word} ` : `${word} ${rest}`;
}
