import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import {
  FAMILIES,
  MAX_FILES,
  Matcher,
  SUPPORTED,
  globFilter,
  walk,
  withPattern,
} from "./ast-search.ts";
import { GRAMMAR_NAMES } from "./grammars.ts";
import { diffOf, type Edit } from "./edits.ts";
import { Source } from "./shape.ts";
import type { Limits } from "./limits.ts";
import { hasTypescript, syntaxProblems, withSource } from "./ts-client.ts";
import { TSC_MISSING } from "./tsc-binary.ts";

export interface RewriteInput {
  pattern?: string;
  replacement?: string;
  language?: string;
  paths?: string[];
  /** Several rewrites proposed as one; each may name its own language. */
  ops?: { pattern: string; replacement: string; language?: string }[];
}
export interface FileProposal {
  path: string;
  /** SHA-256 (hex) of the file as read; a write is refused when the file no longer has it. */
  digest: string;
  edits: Edit[];
  /** The panel's preview of this file, cut at a hunk boundary. */
  diff: string;
  cut: boolean;
}
export interface Proposal {
  id: string;
  language: string;
  pattern: string;
  replacement: string;
  files: FileProposal[];
  skipped: { path: string; reason: string }[];
  /** Why there is nothing to propose (an unsupported language). */
  message?: string;
  /** Files already written; they cannot be applied twice. */
  applied: Set<string>;
}

/** The host's limits on one file write: the text it replaces and the text it puts there. */
const MAX_OLD = 16_384;
const MAX_NEW = 24_576;
const FILE_DIFF_CHARS = 1500;
export const MAX_SKIPPED = 20;
export const NAME = /\$\$\$([A-Z_][A-Z0-9_]*)?|\$([A-Z_][A-Z0-9_]*)/gu;
const bytes = (text: string) => Buffer.byteLength(text);
export const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A file's text, or why it is not rewritten: only regular, small, UTF-8 text files. */
export function readText(full: string, maxBytes: number): { text: string } | { reason: string } {
  const info = lstatSync(full, { throwIfNoEntry: false });
  if (!info?.isFile()) return { reason: "not a regular file" };
  if (info.size > maxBytes) return { reason: `larger than ${maxBytes} bytes` };
  const raw = readFileSync(full);
  const text = raw.toString("utf8");
  if (raw.includes(0) || !Buffer.from(text).equals(raw)) return { reason: "binary or not UTF-8" };
  return { text };
}

/** Metavariable names a pattern or replacement mentions; `$_` and a bare `$$$` bind nothing. */
const namesOf = (text: string) => new Set([...text.matchAll(NAME)].map((m) => m[1] ?? m[2] ?? "_"));

/** Throws when the replacement uses a metavariable the pattern does not capture by name. */
export function assertBound(pattern: string, replacement: string): void {
  const bound = namesOf(pattern);
  for (const name of namesOf(replacement))
    if (name === "_" || !bound.has(name))
      throw new Error(
        `Replacement uses $${name === "_" ? "_ or a bare $$$" : name}, which the pattern does not capture by name.`,
      );
}

/**
 * The replacement with its metavariables filled in. An empty `$$$NAME` takes a neighbouring comma
 * with it so `f($A, $$$REST)` becomes `f(1)`; shortcut: only one comma per list item is dropped.
 */
export function fill(template: string, captures: Map<string, string>): string {
  return template.replace(
    /(,\s*)?\$\$\$([A-Z_][A-Z0-9_]*)?(,\s*)?|\$([A-Z_][A-Z0-9_]*)/gu,
    (_, lead = "", multi?: string, trail = "", single?: string) => {
      if (single !== undefined) return captures.get(single) ?? "";
      const text = captures.get(multi ?? "_") ?? "";
      return text === "" ? (lead && trail ? trail : "") : lead + text + trail;
    },
  );
}

/** `text` with `edits` applied; their offsets count from `origin` when `text` is a slice of the file. */
export const apply = (text: string, edits: readonly Edit[], origin = 0): string =>
  edits
    .toSorted((a, b) => b.start - a.start)
    .reduce(
      (out, e) =>
        out.slice(0, e.start - origin) + e.newText + out.slice(e.start - origin + e.length),
      text,
    );

const syntaxErrors = (path: string, text: string) => syntaxProblems(path, text).length;

/** Edits one file's matches; the outermost match wins, text nested inside it is left for a second pass. */
function editsOf(
  path: string,
  source: SourceFile,
  pattern: Node,
  template: string,
  matcher: Matcher,
): Edit[] {
  const edits: Edit[] = [];
  const visit = (node: Node): void => {
    matcher.captures = new Map();
    if (matcher.node(pattern, node, source)) {
      const start = node.getStart(source);
      const oldText = node.getText(source);
      const newText = fill(template, matcher.captures);
      if (newText !== oldText)
        edits.push({ path, start, length: oldText.length, oldText, newText });
      return;
    }
    node.forEachChild(visit);
  };
  visit(source);
  return edits;
}

/** Finds every match under the workspace and stages the rewrite; nothing is written. */
export async function propose(
  workspace: string,
  input: RewriteInput,
  limits: Limits,
  signal: AbortSignal,
): Promise<Proposal> {
  const requested = input.language ?? "typescript";
  const family = FAMILIES[requested.toLowerCase()];
  const base = {
    id: randomBytes(6).toString("hex"),
    pattern: input.pattern ?? "",
    replacement: input.replacement ?? "",
    files: [],
    skipped: [],
    applied: new Set<string>(),
  };
  if (!family)
    return {
      ...base,
      language: requested,
      message: `Unsupported language: ${requested}. Structural rewrite supports ${[...SUPPORTED, ...GRAMMAR_NAMES].join(", ")}.`,
    };
  if (!limits.languages.includes(family.name))
    return {
      ...base,
      language: requested,
      message: `${family.name} is not enabled for structural rewrite: add it to the languages setting (enabled: ${limits.languages.join(", ")}).`,
    };
  if (!input.pattern) throw new Error("Pattern required");
  if (input.replacement === undefined) throw new Error("Replacement required");
  assertBound(input.pattern, input.replacement);
  if (!hasTypescript()) return { ...base, language: family.name, message: TSC_MISSING };
  return withPattern(input.pattern, (pattern) =>
    rewriteFiles(workspace, input, family, pattern, limits, signal, base),
  );
}

function rewriteFiles(
  workspace: string,
  input: RewriteInput,
  family: { name: string; extensions: string[] },
  pattern: Node,
  limits: Limits,
  signal: AbortSignal,
  base: Pick<Proposal, "id" | "pattern" | "replacement" | "applied">,
): Proposal {
  const selected = globFilter(input.paths);
  const matcher = new Matcher();
  const files: FileProposal[] = [];
  const skipped: Proposal["skipped"] = [];
  const budget = { files: MAX_FILES };
  let matches = 0;
  for (const full of walk(workspace, budget)) {
    if (signal.aborted) throw new Error("Cancelled");
    const path = relative(workspace, full).split("\\").join("/");
    if (!family.extensions.some((extension) => path.endsWith(extension)) || !selected(path))
      continue;
    const read = readText(full, limits.maxFileBytes);
    if ("reason" in read) {
      if (skipped.length < MAX_SKIPPED) skipped.push({ path, reason: read.reason });
      continue;
    }
    const edits = withSource(path, read.text, (source) =>
      editsOf(path, source, pattern, input.replacement as string, matcher),
    );
    if (edits.length === 0) continue;
    const broken = syntaxErrors(path, apply(read.text, edits));
    if (broken > 0 && broken > syntaxErrors(path, read.text)) {
      if (skipped.length < MAX_SKIPPED)
        skipped.push({ path, reason: "the rewrite would not parse" });
      continue;
    }
    matches += edits.length;
    if (matches > limits.maxMatches)
      throw new Error(
        `More than ${limits.maxMatches} matches (setting maxMatches); narrow the pattern or paths.`,
      );
    if (files.length >= limits.maxFiles)
      throw new Error(
        `More than ${limits.maxFiles} files match (setting maxFiles); narrow the pattern or paths.`,
      );
    const text = new Source(read.text);
    const diff = diffOf(edits, () => text, FILE_DIFF_CHARS);
    files.push({ path, digest: digest(read.text), edits, diff: diff.text, cut: diff.cut });
  }
  return { ...base, language: family.name, files, skipped };
}

/**
 * One proposal from several that ran against the same files. A file two rewrites both touch keeps
 * both sets of edits (their offsets all count from the file as read) unless they overlap, in which
 * case the file is left out and listed, so no edit ever lands on text another one changed.
 */
export function mergeProposals(
  workspace: string,
  parts: readonly Proposal[],
  limits: Limits,
): Proposal {
  const files = new Map<string, FileProposal>();
  const skipped: Proposal["skipped"] = parts.flatMap((part) => part.skipped);
  const dropped = new Set<string>();
  for (const part of parts) {
    if (part.message)
      skipped.push({ path: `${part.language} rewrite`, reason: part.message.slice(0, 128) });
    for (const file of part.files) {
      const before = files.get(file.path);
      if (!before) {
        files.set(file.path, file);
        continue;
      }
      const edits = [...before.edits, ...file.edits].toSorted((a, b) => a.start - b.start);
      if (
        edits.some(
          (edit, at) =>
            at > 0 && (edits[at - 1] as Edit).start + (edits[at - 1] as Edit).length > edit.start,
        )
      ) {
        dropped.add(file.path);
        continue;
      }
      const read = readText(join(workspace, file.path), Infinity);
      if ("reason" in read) {
        dropped.add(file.path);
        continue;
      }
      const source = new Source(read.text);
      const diff = diffOf(edits, () => source, FILE_DIFF_CHARS);
      files.set(file.path, { ...before, edits, diff: diff.text, cut: diff.cut });
    }
  }
  for (const path of dropped) {
    files.delete(path);
    if (skipped.length < MAX_SKIPPED) skipped.push({ path, reason: "the rewrites overlap" });
  }
  const merged = [...files.values()];
  const count = merged.reduce((sum, file) => sum + file.edits.length, 0);
  if (count > limits.maxMatches)
    throw new Error(
      `More than ${limits.maxMatches} matches (setting maxMatches); narrow the patterns or paths.`,
    );
  if (merged.length > limits.maxFiles)
    throw new Error(
      `More than ${limits.maxFiles} files match (setting maxFiles); narrow the patterns or paths.`,
    );
  return {
    id: randomBytes(6).toString("hex"),
    language: [...new Set(parts.map((part) => part.language))].join(", "),
    pattern: parts.map((part) => part.pattern).join(" ; "),
    replacement: parts.map((part) => part.replacement).join(" ; "),
    files: merged,
    skipped: skipped.slice(0, MAX_SKIPPED),
    applied: new Set(),
  };
}

/** One host write: `oldText` (when given) occurs once in the file and `newText` replaces it. */
export interface Write {
  path: string;
  expectedDigest: string;
  oldText?: string;
  newText: string;
}

/**
 * The writes that bring `text` to its rewritten form. A file within the host's size limit is one
 * whole-file write; a larger one is written in windows from the end, each guarded by the digest the
 * previous write leaves.
 */
export function planWrites(path: string, text: string, edits: readonly Edit[]): Write[] {
  const after = apply(text, edits);
  if (bytes(text) <= MAX_NEW && bytes(after) <= MAX_NEW)
    return [{ path, expectedDigest: digest(text), newText: after }];
  // Windows stay within half the host limit so a window can still grow until its text is unique.
  const fits = (group: readonly Edit[]) => {
    const [first, last] = [group[0] as Edit, group.at(-1) as Edit];
    const old = text.slice(first.start, last.start + last.length);
    return bytes(old) <= MAX_OLD / 2 && bytes(apply(old, group, first.start)) <= MAX_NEW / 2;
  };
  const groups: Edit[][] = [];
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    const group = groups.at(-1);
    if (group && fits([...group, edit])) group.push(edit);
    else groups.push([edit]);
  }
  const writes: Write[] = [];
  let running = text;
  for (const group of groups.toReversed()) {
    const last = group.at(-1) as Edit;
    let from = (group[0] as Edit).start;
    let to = last.start + last.length;
    const unique = () => {
      const old = running.slice(from, to);
      return running.indexOf(old) === running.lastIndexOf(old);
    };
    while (!unique() && (from > 0 || to < running.length)) {
      from = Math.max(0, from - 32);
      to = Math.min(running.length, to + 32);
    }
    const oldText = running.slice(from, to);
    const newText = apply(oldText, group, from);
    if (!unique() || bytes(oldText) > MAX_OLD || bytes(newText) > MAX_NEW)
      throw new Error(`${path}: a change cannot be placed in one host write; rewrite fewer files.`);
    writes.push({ path, expectedDigest: digest(running), oldText, newText });
    running = running.slice(0, from) + newText + running.slice(to);
  }
  return writes;
}

/** Re-reads each selected file and writes it only if it still is what the proposal saw. */
export async function applyProposal(
  workspace: string,
  proposal: Proposal,
  only: readonly string[] | undefined,
  write: (write: Write) => Promise<void>,
): Promise<{ applied: string[]; refused: { path: string; reason: string }[] }> {
  const applied: string[] = [];
  const refused: { path: string; reason: string }[] = [];
  const chosen = new Set(only ?? proposal.files.map((file) => file.path));
  for (const path of chosen)
    if (!proposal.files.some((file) => file.path === path))
      refused.push({ path, reason: "not in the proposal" });
  for (const file of proposal.files) {
    if (!chosen.has(file.path) || proposal.applied.has(file.path)) continue;
    // The digest below already pins the content, so no size limit applies.
    const read = readText(join(workspace, file.path), Infinity);
    if ("reason" in read) {
      refused.push({ path: file.path, reason: read.reason });
      continue;
    }
    if (digest(read.text) !== file.digest) {
      refused.push({ path: file.path, reason: "changed since the proposal; propose again" });
      continue;
    }
    let done = 0;
    try {
      const writes = planWrites(file.path, read.text, file.edits);
      for (const item of writes) {
        await write(item);
        done++;
      }
      proposal.applied.add(file.path);
      applied.push(file.path);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      refused.push({ path: file.path, reason: done > 0 ? `partly written: ${why}` : why });
    }
  }
  return { applied, refused };
}
