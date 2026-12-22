import { plural } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { sampleProblem, type Draft } from "./draft.ts";
import { DocsError } from "./host.ts";
import { draftContent, insertDocs, type Content } from "./render.ts";
import { locate, readSample, type Sample } from "./sample.ts";
import { languageOf, scan, type Sym } from "./scan.ts";
import { walk } from "./walk.ts";

interface Found {
  readonly sample: Sample;
  /** Every public symbol of the file. */
  readonly syms: readonly Sym[];
  /** The ones without a doc comment, up to the symbol limit. */
  readonly missing: readonly Sym[];
}

export interface Collected {
  readonly files: readonly Found[];
  /** Missing doc comments found in all (before the limits cut the list). */
  readonly total: number;
  /** A limit (files, symbols or the folder scan) left some undocumented symbols out. */
  readonly truncated: boolean;
  readonly notes: readonly string[];
}

/** The undocumented public symbols of a file, or of the source files under a folder. */
export function collect(workspace: string, target: string, config: Configuration): Collected {
  const { info } = locate(workspace, target === "" ? "." : target);
  const notes: string[] = [];
  let paths: string[];
  let truncated = false;
  if (info.isDirectory()) {
    const listed = walk(workspace, target === "" ? "." : target, config, config.explainFiles);
    paths = listed.files.filter((path) => languageOf(path) !== undefined);
    if (listed.truncated) {
      truncated = true;
      notes.push(
        `Only the first ${config.explainFiles} files were looked at (setting explainFiles).`,
      );
    }
  } else if (languageOf(target) === undefined) {
    throw new DocsError(
      `${target} is not a source file this plugin reads (TypeScript, JavaScript, Python, Go or Rust; tests and .d.ts are skipped).`,
    );
  } else paths = [target];
  const files: Found[] = [];
  let total = 0;
  let kept = 0;
  for (const path of paths) {
    let sample: Sample;
    try {
      sample = readSample(workspace, path, config.sampleBytes);
    } catch (error) {
      if (error instanceof DocsError) continue;
      throw error;
    }
    const language = languageOf(path);
    if (language === undefined) continue;
    const syms = scan(language, sample.text, config.includePrivate);
    const all = syms.filter((sym) => !sym.documented);
    if (all.length === 0) continue;
    total += all.length;
    if (files.length >= config.maxFiles || kept >= config.maxSymbols) {
      truncated = true;
      continue;
    }
    const missing = all.slice(0, config.maxSymbols - kept);
    if (missing.length < all.length) truncated = true;
    kept += missing.length;
    files.push({ sample, syms, missing });
  }
  if (files.length === 0) notes.push("Every public symbol read already has a doc comment.");
  return { files, total, truncated, notes };
}

/** A draft that adds the given contents to one file. */
function draftFile(
  found: Found,
  entries: readonly { sym: Sym; content: Content }[],
  config: Configuration,
): Draft {
  const { sample } = found;
  const after = insertDocs(sample.text, entries, config);
  const language = entries[0]?.sym.language;
  const style = language === undefined ? "" : ` (${config.styles[language]})`;
  return {
    label: sample.label,
    path: sample.path,
    digest: sample.digest,
    before: sample.text,
    after,
    note: `${sample.label}: ${plural(entries.length, "doc comment")}${style}.`,
    problem: sampleProblem(sample, after),
  };
}

/** Drafts, by the heuristics, a doc comment for every undocumented public symbol under `target`. */
export function draftApi(workspace: string, target: string, config: Configuration) {
  const collected = collect(workspace, target, config);
  const drafts = collected.files.map((found) =>
    draftFile(
      found,
      found.missing.map((sym) => ({ sym, content: draftContent(sym) })),
      config,
    ),
  );
  return { drafts, collected };
}

/** What a model proposes for one symbol. */
export interface Entry {
  readonly symbol: string;
  readonly line?: number;
  readonly summary: string;
  readonly params?: readonly { name: string; description: string }[];
  readonly returns?: string;
}

/** The draft for a model's entries on one file, and the entries that matched nothing. */
export function draftEntries(
  workspace: string,
  path: string,
  entries: readonly Entry[],
  config: Configuration,
): { draft: Draft; unmatched: string[]; applied: number } {
  const { files } = collect(workspace, path, { ...config, maxFiles: 1, maxSymbols: 1000 });
  const found = files[0];
  if (found === undefined) throw new DocsError(`${path} has no undocumented public symbols.`);
  const chosen: { sym: Sym; content: Content }[] = [];
  const unmatched: string[] = [];
  for (const entry of entries) {
    const sym = found.missing.find(
      (item) =>
        item.name === entry.symbol &&
        (entry.line === undefined || item.line === entry.line) &&
        !chosen.some((done) => done.sym === item),
    );
    if (sym === undefined) {
      unmatched.push(entry.symbol);
      continue;
    }
    const base = draftContent(sym);
    const params = { ...base.params };
    for (const param of entry.params ?? [])
      if (param.name in params) params[param.name] = param.description;
    chosen.push({
      sym,
      content: {
        summary: entry.summary,
        params,
        returns: entry.returns ?? base.returns,
      },
    });
  }
  if (chosen.length === 0)
    throw new DocsError(
      `None of the symbols are undocumented in ${path}: ${unmatched.join(", ")}.`,
    );
  return { draft: draftFile(found, chosen, config), unmatched, applied: chosen.length };
}
