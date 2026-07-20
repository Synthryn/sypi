/**
 * jardopi-playbook/triggers — the one reusable trigger to inject mechanism.
 *
 * Pure, deterministic, zero-embedding, zero-LLM: a playbook's trigger is
 * compiled once (globs to anchored RegExps, keywords lowercased) and then
 * matched against a tool call's input. This is the substrate the extension uses
 * today for path/keyword injection and that future trigger-recall / path-glob
 * recall can reuse unchanged — matching is separated from what fires on a match.
 *
 * FAIL-CLOSED: a trigger with no globs and no keywords never matches, and an
 * input that matches nothing yields the empty list. Nothing is injected unless a
 * concrete pattern actually fires.
 */
import type { Playbook } from "./playbooks.ts";

/** Fields in a tool input that carry a path we glob-match against. */
const PATH_KEYS = ["path", "file_path", "filePath", "file", "paths", "files"] as const;

/** Max recursion depth when harvesting string values for keyword matching. */
const MAX_DEPTH = 4;

/** A playbook with its trigger pre-compiled for cheap repeated matching. */
export interface CompiledPlaybook {
  readonly playbook: Playbook;
  readonly globRes: readonly RegExp[];
  readonly keywords: readonly string[];
}

/** Escape a single character for literal use inside a RegExp source string. */
function escapeRegExpChar(ch: string): string {
  return /[.+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/**
 * Compile a constrained glob to an anchored, case-insensitive RegExp:
 *   `**` / `**` followed by `/` -> any leading path segments (including none),
 *   `*`  -> any run of non-slash chars,
 * everything else literal. Case-insensitive so `.ENV` still matches `.env`.
 */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i] ?? "";
    if (ch === "*") {
      const next = glob[i + 1] ?? "";
      if (next === "*") {
        if ((glob[i + 2] ?? "") === "/") {
          re += "(?:.*/)?"; // `**/` — zero or more leading directory segments
          i += 3;
        } else {
          re += ".*"; // trailing `**` — anything, slashes included
          i += 2;
        }
      } else {
        re += "[^/]*"; // `*` — within a single path segment
        i += 1;
      }
    } else {
      re += escapeRegExpChar(ch);
      i += 1;
    }
  }
  return new RegExp(`^${re}$`, "i");
}

/** Pre-compile a playbook's trigger. */
export function compilePlaybook(playbook: Playbook): CompiledPlaybook {
  const globRes = (playbook.trigger.pathGlobs ?? []).map(globToRegExp);
  const keywords = (playbook.trigger.keywords ?? [])
    .map((k) => k.toLowerCase())
    .filter((k) => k !== "");
  return { playbook, globRes, keywords };
}

/** Path-like string values pulled from a tool input's known path keys. */
export function collectPaths(input: unknown): string[] {
  if (typeof input !== "object" || input === null) return [];
  const record = input as Record<string, unknown>;
  const paths: string[] = [];
  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value === "string") {
      paths.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "string") paths.push(item);
    }
  }
  return paths;
}

/** Every string value reachable in a tool input (bounded depth), for keyword
 *  matching. Only VALUES are collected, never object keys, so a keyword can't
 *  accidentally match a field name. */
export function collectStrings(value: unknown, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) out.push(...collectStrings(item, depth + 1));
    return out;
  }
  if (typeof value === "object" && value !== null) {
    const out: string[] = [];
    for (const item of Object.values(value as Record<string, unknown>)) {
      out.push(...collectStrings(item, depth + 1));
    }
    return out;
  }
  return [];
}

/** Does this compiled trigger fire for the given paths / lowercased haystack? */
function triggerFires(
  compiled: CompiledPlaybook,
  paths: readonly string[],
  haystack: string,
): boolean {
  for (const re of compiled.globRes) {
    for (const path of paths) if (re.test(path)) return true;
  }
  for (const keyword of compiled.keywords) {
    if (haystack.includes(keyword)) return true;
  }
  return false; // no glob and no keyword hit — fail-closed
}

/** Every compiled playbook whose trigger fires for this tool input, in order. */
export function matchInput(compiled: readonly CompiledPlaybook[], input: unknown): Playbook[] {
  const paths = collectPaths(input);
  const haystack = collectStrings(input).join("\n").toLowerCase();
  const matches: Playbook[] = [];
  for (const entry of compiled) {
    if (triggerFires(entry, paths, haystack)) matches.push(entry.playbook);
  }
  return matches;
}

/** Render a playbook as the text block appended into context on a match. The
 *  fences label it as injected guidance so the model does not mistake it for
 *  tool output. */
export function renderPlaybook(playbook: Playbook): string {
  return (
    `--- playbook: ${playbook.title} ---\n` +
    `${playbook.body.trim()}\n` +
    "--- end playbook (injected once this session because this action matched its trigger) ---"
  );
}
