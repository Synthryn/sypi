import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginHostEffectSpec } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { MAX_WRITE, patchOf, type Patch } from "./patch.ts";

export interface Replacement {
  readonly text: string;
  /** Plain text search: the replacement is taken as typed, `$1` and all. */
  readonly literal: boolean;
}
export interface Change {
  readonly line: number;
  readonly before: string;
  readonly after: string;
}
export interface Edited {
  readonly changes: readonly Change[];
  readonly matches: number;
  /** The file's lines with their `\r`, before and after: the same count. */
  readonly rawBefore: readonly string[];
  readonly rawAfter: readonly string[];
}
export interface Step {
  /** SHA-256 of the file as this step finds it. */
  readonly expectedDigest: string;
  readonly patch: Patch;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** `$$ $& $\` $' $1 $<name>` as in a regular expression replacement. */
function expand(template: string, args: readonly unknown[]): string {
  const last = args.at(-1);
  const named =
    typeof last === "object" && last !== null ? (last as Record<string, string>) : undefined;
  const at = args.length - (named ? 3 : 2);
  const match = args[0] as string;
  const offset = args[at] as number;
  const whole = args[at + 1] as string;
  const groups = args.slice(1, at) as (string | undefined)[];
  return template.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/gu, (token, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return match;
    if (key === "`") return whole.slice(0, offset);
    if (key === "'") return whole.slice(offset + match.length);
    if (key.startsWith("<")) return named ? (named[key.slice(1, -1)] ?? "") : token;
    const two = Number(key);
    const [n, tail] =
      key.length === 2 && two > groups.length ? [Number(key[0]), key[1] ?? ""] : [two, ""];
    return n >= 1 && n <= groups.length ? (groups[n - 1] ?? "") + tail : token;
  });
}

/** Replaces every match, line by line (as the search finds them); an empty match is left alone. */
export function replaceText(
  re: RegExp,
  text: string,
  replacement: Replacement,
  maxLineChars: number,
): Edited {
  const rawBefore = text.split("\n");
  const changes: Change[] = [];
  let matches = 0;
  const rawAfter = rawBefore.map((raw, i) => {
    const cr = raw.endsWith("\r");
    const body = cr ? raw.slice(0, -1) : raw;
    if (body.length > maxLineChars) return raw;
    let count = 0;
    const after = body.replace(re, (...args: unknown[]) => {
      if (args[0] === "") return "";
      count++;
      return replacement.literal ? replacement.text : expand(replacement.text, args);
    });
    if (count === 0 || after === body) return raw;
    matches += count;
    changes.push({ line: i + 1, before: body, after });
    return cr ? `${after}\r` : after;
  });
  return { changes, matches, rawBefore, rawAfter };
}

/**
 * A unified diff with one line of context; lines never move, so both sides count the same. It
 * stops once `budget` bytes are used and says how many changed lines it left out.
 */
export function diffText(edited: Edited, budget: number): string {
  const { changes, rawBefore } = edited;
  const total = rawBefore.at(-1) === "" ? rawBefore.length - 1 : rawBefore.length;
  const plain = (line: number) => (rawBefore[line - 1] ?? "").replace(/\r$/u, "");
  const byLine = new Map(changes.map((change) => [change.line, change]));
  const out: string[] = [];
  let bytes = 0;
  let shown = 0;
  for (let i = 0; i < changes.length && bytes <= budget;) {
    let j = i;
    while (
      j + 1 < changes.length &&
      (changes[j + 1] as Change).line - (changes[j] as Change).line <= 3
    )
      j++;
    const from = Math.max(1, (changes[i] as Change).line - 1);
    const to = Math.min(total, (changes[j] as Change).line + 1);
    const head = `@@ -${from},${to - from + 1} +${from},${to - from + 1} @@`;
    out.push(head);
    bytes += head.length + 1;
    for (let line = from; line <= to && bytes <= budget; line++) {
      const change = byLine.get(line);
      const rows = change ? [`-${change.before}`, `+${change.after}`] : [` ${plain(line)}`];
      out.push(...rows);
      bytes += rows.reduce((n, row) => n + Buffer.byteLength(row) + 1, 0);
      if (change) shown++;
    }
    i = j + 1;
  }
  const left = changes.length - shown;
  if (left > 0) out.push(`… ${left} more changed line${left === 1 ? "" : "s"}`);
  return out.join("\n");
}

/** What a group of changed lines may span so that its write stays far under the write limit. */
const GROUP = MAX_WRITE / 2;

/**
 * The writes that turn the file into its edited text, last lines first so that the offsets of the
 * lines still to do hold. Undefined when a change cannot be written (too large for the host's write).
 */
export function steps(before: string, edited: Edited): Step[] | undefined {
  const { rawBefore: lines, rawAfter: next, changes } = edited;
  const start: number[] = [];
  let at = 0;
  for (const line of lines) {
    start.push(at);
    at += line.length + 1;
  }
  const idx = changes.map((change) => change.line - 1);
  const out: Step[] = [];
  let current = before;
  for (let hi = idx.length - 1; hi >= 0;) {
    let lo = hi;
    const end = (i: number) => (start[i] as number) + (lines[i] as string).length;
    while (lo > 0 && end(idx[hi] as number) - (start[idx[lo - 1] as number] as number) <= GROUP)
      lo--;
    const a = idx[lo] as number;
    const b = idx[hi] as number;
    const region = next.slice(a, b + 1).join("\n");
    const after = current.slice(0, start[a]) + region + current.slice(end(b));
    const patch = patchOf(current, after);
    if (
      !patch ||
      Buffer.byteLength(patch.newText) > MAX_WRITE ||
      Buffer.byteLength(patch.oldText ?? "") > MAX_WRITE
    )
      return undefined;
    out.push({ expectedDigest: digest(current), patch });
    current = after;
    hi = lo - 1;
  }
  return out;
}

export interface Planned {
  readonly path: string;
  readonly matches: number;
  readonly steps: readonly Step[];
}

/** Reads a file and plans its replacement; the reason when it cannot be done. */
export async function plan(
  workspace: string,
  path: string,
  re: RegExp,
  replacement: Replacement,
  config: Configuration,
): Promise<Planned | string> {
  let text: string;
  try {
    const absolute = join(workspace, path);
    const info = await lstat(absolute);
    if (!info.isFile() || info.size > config.maxFileKiB * 1024)
      return "is not a plain file of a size to edit";
    text = (await readFile(absolute)).toString("utf8");
  } catch {
    return "could not be read";
  }
  const edited = replaceText(re, text, replacement, config.maxLineChars);
  if (edited.matches === 0) return "no longer has a match: search again";
  const found = steps(text, edited);
  return found
    ? { path, matches: edited.matches, steps: found }
    : "is too large to replace in one write";
}

export interface Applied {
  readonly files: number;
  readonly matches: number;
  readonly notes: string[];
}

/**
 * Writes each file through the host, which shows the diff and asks to approve every write. With
 * `file` approvals a refusal stops the rest; with `batch` every file is planned first and a refusal
 * skips only the file it was for.
 */
export async function apply(
  workspace: string,
  paths: readonly string[],
  re: RegExp,
  replacement: Replacement,
  config: Configuration,
  effect: (spec: PluginHostEffectSpec) => Promise<unknown>,
): Promise<Applied> {
  let files = 0;
  let matches = 0;
  const notes: string[] = [];
  const batch = config.approvals === "batch";
  const planned = new Map<string, Planned | string>();
  if (batch)
    for (const path of paths)
      planned.set(path, await plan(workspace, path, re, replacement, config));
  for (const path of paths) {
    const one = planned.get(path) ?? (await plan(workspace, path, re, replacement, config));
    if (typeof one === "string") {
      notes.push(`${path} ${one}.`);
      continue;
    }
    try {
      for (const step of one.steps)
        await effect({
          kind: "workspace.write",
          path: join(workspace, path),
          expectedDigest: step.expectedDigest,
          ...(step.patch.oldText === undefined ? {} : { oldText: step.patch.oldText }),
          newText: step.patch.newText,
        });
      files++;
      matches += one.matches;
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 160);
      notes.push(`${path} was not written (${why}).`);
      if (!batch) break;
    }
  }
  return { files, matches, notes };
}
