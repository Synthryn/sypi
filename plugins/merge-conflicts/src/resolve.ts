import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { CHOICES, hasMarkers, parse, pick, type Choice, type Parsed } from "./markers.ts";

/** The host's limits on one file write: the text it replaces, the text it puts there, a file it rewrites. */
export const MAX_OLD = 16_384;
export const MAX_NEW = 24_576;
export const MAX_FILE = 1_048_576;

export const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A file of the workspace, read for a resolution; refused when it is not plain UTF-8 text. */
export interface Loaded {
  readonly path: string;
  readonly text: string;
  readonly digest: string;
}

/** The file's text, or the reason it cannot be used: only plain, small, text files inside the workspace. */
export function load(workspace: string, file: string): Loaded {
  const full = resolve(workspace, file);
  const rel = relative(workspace, full);
  if (file === "" || rel === "" || rel.startsWith("..") || isAbsolute(rel) || file.includes("\0"))
    throw new Error(`${file}: outside the workspace.`);
  const info = lstatSync(full, { throwIfNoEntry: false });
  if (!info) throw new Error(`${file}: the file no longer exists.`);
  if (!info.isFile()) throw new Error(`${file}: not a regular file.`);
  if (info.size > MAX_FILE) throw new Error(`${file}: too large to rewrite here.`);
  const bytes = readFileSync(full);
  const text = bytes.toString("utf8");
  if (bytes.includes(0) || !Buffer.from(text).equals(bytes))
    throw new Error(
      `${file}: binary or not UTF-8 text. Pick a side with git checkout --ours/--theirs, then git add.`,
    );
  return { path: rel, text, digest: digest(text) };
}

/** The conflict blocks of a loaded file; a file whose markers are broken is refused. */
export function parsed(file: Loaded): Parsed {
  try {
    return parse(file.text);
  } catch (error) {
    throw new Error(`${file.path}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

/** One decision: take a side, both, or the typed text, for conflict `hunk` (1-based). */
export interface Resolution {
  readonly hunk: number;
  readonly choice: Choice;
  readonly text?: string;
}
/** The one write that applies resolutions: `oldText` occurs once in the file and `newText` replaces it. */
export interface Plan {
  readonly oldText: string;
  readonly newText: string;
  /** Conflicts still in the file after the write. */
  readonly remaining: number;
  readonly applied: number;
}

/** Counts the conflict blocks left in `text`; markers that do not parse count as one. */
function left(text: string): number {
  try {
    return parse(text).hunks.length;
  } catch {
    return 1;
  }
}

/**
 * Replaces the chosen conflicts, keeping every other line byte for byte. The write covers the lines
 * from the first chosen conflict to the last, plus as many neighbouring lines as it takes for the text it
 * replaces to occur once and for a removed conflict to leave no blank line behind.
 * A result that still has markers is refused unless `allowMarkers`.
 */
export function plan(file: Loaded, picks: readonly Resolution[], allowMarkers: boolean): Plan {
  const { lines, hunks, crlf } = parsed(file);
  if (hunks.length === 0) throw new Error(`${file.path}: no conflict markers; nothing to resolve.`);
  if (picks.length === 0) throw new Error("Name at least one conflict to resolve.");
  const chosen = new Map<number, string[]>();
  for (const { hunk, choice, text } of picks) {
    const found = hunks[hunk - 1];
    if (!found)
      throw new Error(`${file.path} has ${hunks.length} conflict(s); there is no ${hunk}.`);
    if (chosen.has(found.from)) throw new Error(`Conflict ${hunk} is named twice.`);
    if (!CHOICES.includes(choice)) throw new Error(`Unknown choice ${choice}.`);
    if ((choice === "text") !== (text !== undefined))
      throw new Error(`Conflict ${hunk}: give text exactly when the choice is "text".`);
    chosen.set(found.from, [...pick(found, choice, text, crlf)]);
  }
  const ends = new Map(hunks.map((entry) => [entry.from, entry.to]));
  const first = Math.min(...chosen.keys());
  const last = Math.max(...[...chosen.keys()].map((from) => ends.get(from) ?? from));
  const slice = (from: number, to: number) => {
    const old: string[] = [];
    const fresh: string[] = [];
    for (let at = from; at <= to; at++) {
      old.push(lines[at] ?? "");
      const put = chosen.get(at);
      const end = ends.get(at) ?? at;
      if (put) {
        fresh.push(...put);
        while (at < end) old.push(lines[++at] ?? "");
      } else fresh.push(lines[at] ?? "");
    }
    return { oldText: old.join("\n"), newText: fresh.join("\n") };
  };
  let [from, to] = [first, last];
  let span = slice(from, to);
  const once = () => file.text.indexOf(span.oldText) === file.text.lastIndexOf(span.oldText);
  // One neighbouring line always goes along: a removed conflict must take its line break with it.
  for (let before = from > 0, extra = 0; ; extra++) {
    if ((extra > 0 && once()) || span.oldText.length > MAX_OLD) break;
    const [canBefore, canAfter] = [from > 0, to < lines.length - 1];
    if (!canBefore && !canAfter) break;
    if (canBefore && (before || !canAfter)) from--;
    else to++;
    before = !before;
    span = slice(from, to);
  }
  if (span.oldText.length > MAX_OLD)
    throw new Error(
      `${file.path}: the lines to replace are over ${MAX_OLD} characters; resolve fewer conflicts in one call or edit the file.`,
    );
  if (span.newText.length > MAX_NEW)
    throw new Error(
      `${file.path}: the result is over ${MAX_NEW} characters; resolve fewer conflicts at once.`,
    );
  if (file.text.indexOf(span.oldText) !== file.text.lastIndexOf(span.oldText))
    throw new Error(
      `${file.path}: those lines repeat in the file; resolve a conflict with its neighbours.`,
    );
  const result = [...lines.slice(0, from), span.newText, ...lines.slice(to + 1)].join("\n");
  const remaining = left(result);
  if (!allowMarkers && (remaining > 0 || hasMarkers(result)))
    throw new Error(
      `${file.path}: the result would still have conflict markers (${remaining} conflict(s) unresolved or markers in the text). Resolve every conflict, or pass allowMarkers: true if a partial result is wanted.`,
    );
  return { ...span, remaining, applied: chosen.size };
}
