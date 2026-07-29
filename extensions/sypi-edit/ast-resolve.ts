/**
 * The `ast` kind: structural rewrite through the ast-grep binary, ported from
 * sypi-ast-edit's two-phase design and its injected process runner. One thing
 * had to change. That extension applies rewrites with `--update-all`, which
 * writes to disk itself and would bypass staging entirely; here the rewrite runs
 * in preview mode, per-file replacements come back as JSON, and they are applied
 * in memory so the same transaction commits them. There is no text fallback at
 * any point: a pattern that does not parse, a parser that fails, or a target
 * that holds syntax errors all refuse and name `kind:range` instead.
 */
import {
  AST_PARSER_BINARY,
  AST_PARSER_LEGACY_BINARY,
  meetsMinVersion,
  missingParserMessage,
  parseFailureMessage,
  parseProbeRule,
  patternFailureMessage,
  versionMessage,
} from "./ast-scope.ts";
import { refuse, type ResolvedChange, type Resolution } from "./resolvers.ts";
import { route } from "./routing.ts";
import type { Edit } from "./schema.ts";

export type AstEdit = Extract<Edit, { kind: "ast" }>;

/** One parser invocation, normalized away from the host's exec result shape. */
export interface AstRunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** The single test seam: tests drive canned parser output with no binary installed. */
export type AstRunner = (
  binary: string,
  args: readonly string[],
  signal: AbortSignal | undefined,
) => Promise<AstRunResult>;

export interface AstDeps {
  run: AstRunner;
  /** Reads a path the parser reported, so replacements apply to the same bytes. */
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
  signal?: AbortSignal | undefined;
}

/** A match from `--json=stream`. Byte offsets are what the rewrite splices on. */
export interface AstMatch {
  file: string;
  line: number;
  text: string;
  replacement: string | undefined;
  byteStart: number;
  byteEnd: number;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function numberAt(source: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = source?.[key];
  return typeof value === "number" ? value : undefined;
}

function toMatch(value: unknown): AstMatch | undefined {
  const entry = record(value);
  if (entry === undefined) return undefined;
  const file = entry["file"];
  const text = entry["text"];
  if (typeof file !== "string" || typeof text !== "string") return undefined;
  const range = record(entry["range"]);
  const byteOffset = record(range?.["byteOffset"]);
  const byteStart = numberAt(byteOffset, "start");
  const byteEnd = numberAt(byteOffset, "end");
  if (byteStart === undefined || byteEnd === undefined) return undefined;
  const replacement = entry["replacement"];
  return {
    file,
    line: (numberAt(record(range?.["start"]), "line") ?? 0) + 1,
    text: text.split("\n")[0] ?? text,
    replacement: typeof replacement === "string" ? replacement : undefined,
    byteStart,
    byteEnd,
  };
}

/** Split parser output into objects, tolerating both the array and stream forms. */
function parseJsonObjects(stdout: string): unknown[] {
  const trimmed = stdout.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through to line-by-line parsing.
    }
  }
  const objects: unknown[] = [];
  for (const line of trimmed.split("\n")) {
    const entry = line.trim();
    if (entry === "") continue;
    try {
      objects.push(JSON.parse(entry) as unknown);
    } catch {
      // Skip progress lines and other non-JSON noise.
    }
  }
  return objects;
}

export function parseAstMatches(stdout: string): AstMatch[] {
  const matches: AstMatch[] = [];
  for (const object of parseJsonObjects(stdout)) {
    const match = toMatch(object);
    if (match !== undefined) matches.push(match);
  }
  return matches;
}

/** `--update-all` is never passed: the transaction owns every write. */
export function buildRewriteArgs(edit: AstEdit): string[] {
  const args = [
    "run",
    "--pattern",
    edit.pattern,
    "--rewrite",
    edit.rewrite,
    "--lang",
    edit.lang,
    "--json=stream",
    "--color",
    "never",
  ];
  for (const glob of edit.globs ?? []) args.push("--globs", glob);
  args.push(edit.path);
  return args;
}

export function buildProbeArgs(edit: AstEdit): string[] {
  const args = ["scan", "--inline-rules", parseProbeRule(edit.lang), "--json=stream"];
  for (const glob of edit.globs ?? []) args.push("--globs", glob);
  args.push(edit.path);
  return args;
}

function missingBinary(result: AstRunResult): boolean {
  if (result.code === 0) return false;
  if (result.code === 127) return true;
  const text = result.stderr.toLowerCase();
  return (
    text.includes("command not found") ||
    text.includes("not found") ||
    text.includes("no such file") ||
    text.includes("enoent")
  );
}

interface ParserChoice {
  binary: string;
  notes: string[];
}

/**
 * Prefer `ast-grep`; fall back to the `sg` alias, which still resolves but is
 * deprecated, and say so. A version below the pin is refused rather than assumed
 * compatible - pattern semantics and the JSON shape have both moved between minors.
 */
async function chooseParser(deps: AstDeps): Promise<ParserChoice | { error: string }> {
  const notes: string[] = [];
  let probe = await deps.run(AST_PARSER_BINARY, ["--version"], deps.signal);
  let binary = AST_PARSER_BINARY;
  if (missingBinary(probe)) {
    probe = await deps.run(AST_PARSER_LEGACY_BINARY, ["--version"], deps.signal);
    if (missingBinary(probe)) return { error: missingParserMessage() };
    binary = AST_PARSER_LEGACY_BINARY;
    notes.push(
      `used the deprecated \`${AST_PARSER_LEGACY_BINARY}\` alias - install \`${AST_PARSER_BINARY}\``,
    );
  }
  if (probe.code !== 0) {
    return { error: `edit: ${binary} --version failed - ${probe.stderr.trim() || "no output"}` };
  }
  if (!meetsMinVersion(probe.stdout)) return { error: versionMessage(probe.stdout) };
  return { binary, notes };
}

/**
 * A tree-sitter parser always returns a tree, so a syntax error surfaces as
 * ERROR nodes rather than a failed parse. One unparseable target aborts the
 * call; the message names the file, the line, and the kind that can still edit
 * it as text.
 */
async function probeParseErrors(
  binary: string,
  edit: AstEdit,
  deps: AstDeps,
): Promise<string | undefined> {
  const result = await deps.run(binary, buildProbeArgs(edit), deps.signal);
  const broken = parseAstMatches(result.stdout)[0];
  if (broken !== undefined) return parseFailureMessage(broken.file, broken.line);
  if (result.code !== 0) {
    return (
      `edit ${edit.path}: ${binary} could not check the target for syntax errors ` +
      `(${result.stderr.trim() || `exit ${result.code}`}) - fix the path, or use kind:range for a text edit`
    );
  }
  return undefined;
}

/** A pattern the parser could not read, told apart from any other failure. */
const PATTERN_ERROR = /pattern|parse|syntax|metavar/i;

function runFailureMessage(edit: AstEdit, binary: string, result: AstRunResult): string {
  const stderr = result.stderr.trim();
  if (PATTERN_ERROR.test(stderr)) return patternFailureMessage(edit.pattern, stderr);
  return (
    `edit ${edit.path}: ${binary} exited ${result.code} (${stderr || "no stderr"}) ` +
    "- fix the reported problem, or use kind:range for a text edit"
  );
}

/**
 * Splice replacements into the file's bytes, last match first so earlier offsets
 * stay valid. Overlapping rewrites would corrupt the file rather than half-apply,
 * so they refuse instead.
 */
function applyReplacements(text: string, matches: readonly AstMatch[]): string | { error: string } {
  const buffer = Buffer.from(text, "utf8");
  const ordered = matches.toSorted((a, b) => b.byteStart - a.byteStart);
  let out = buffer;
  let lowest = buffer.length;
  for (const match of ordered) {
    if (match.replacement === undefined) continue;
    if (match.byteEnd > lowest) {
      return { error: `overlapping rewrites at L${match.line} - narrow the pattern` };
    }
    out = Buffer.concat([
      out.subarray(0, match.byteStart),
      Buffer.from(match.replacement, "utf8"),
      out.subarray(match.byteEnd),
    ]);
    lowest = match.byteStart;
  }
  return out.toString("utf8");
}

function groupByFile(matches: readonly AstMatch[]): Map<string, AstMatch[]> {
  const byFile = new Map<string, AstMatch[]>();
  for (const match of matches) {
    if (match.replacement === undefined) continue;
    const list = byFile.get(match.file) ?? [];
    list.push(match);
    byFile.set(match.file, list);
  }
  return byFile;
}

/**
 * Resolve one structural edit into per-file content. Nothing is written: the
 * rewrite is previewed, the replacements come back as JSON, and they are applied
 * to the bytes in memory for the transaction to stage and commit.
 */
export async function resolveAstEdit(edit: AstEdit, deps: AstDeps): Promise<Resolution> {
  if (!deps.exists(edit.path)) {
    const decision = route("ast", edit.path, false);
    return refuse(decision.action === "reject" ? decision.message : `edit ${edit.path}: not found`);
  }

  const parser = await chooseParser(deps);
  if ("error" in parser) return refuse(parser.error);

  const unparseable = await probeParseErrors(parser.binary, edit, deps);
  if (unparseable !== undefined) return refuse(unparseable);

  const result = await deps.run(parser.binary, buildRewriteArgs(edit), deps.signal);
  if (missingBinary(result)) return refuse(missingParserMessage());
  if (result.code !== 0) return refuse(runFailureMessage(edit, parser.binary, result));

  const byFile = groupByFile(parseAstMatches(result.stdout));
  if (byFile.size === 0) {
    return refuse(
      `edit ${edit.path}: the pattern \`${edit.pattern}\` matched nothing - check the pattern, ` +
        "or use kind:range for a text edit",
    );
  }

  const changes: ResolvedChange[] = [];
  for (const [file, matches] of byFile) {
    let current: string;
    try {
      current = deps.readFile(file);
    } catch {
      return refuse(`edit ${file}: cannot read the file the pattern matched - check permissions`);
    }
    const next = applyReplacements(current, matches);
    if (typeof next !== "string") return refuse(`edit ${file}: ${next.error}`);
    changes.push({
      path: file,
      next,
      summary: `rewrote ${matches.length} match(es) in ${file}`,
      notes: [...parser.notes],
      warnings: [],
    });
  }
  return { ok: true, changes };
}
