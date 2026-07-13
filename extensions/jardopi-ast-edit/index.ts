/**
 * jardopi-ast-edit — structural search & edit over `sg` (PLAN ext #19, D2).
 *
 * One tool `ast_edit` with `op: search|preview|apply`, a deliberate two-phase
 * rewrite: search/preview never touch disk, apply is the explicit write step.
 * All ops shell the user's installed ast-grep binary (`sg`) — nothing is
 * bundled. The process runner is a dependency-injected seam (`buildAstEdit`)
 * so tests drive canned `sg` output without the binary present; the default
 * export wires the real runner through `pi.exec`.
 *
 * sg flags (see README): every op runs `sg run --pattern <p> [--lang <l>]`.
 *   search  → + --json=stream            (matches as JSON, no rewrite/write)
 *   preview → + --rewrite <r>            (dry-run diff to stdout, no write)
 *   apply   → + --rewrite <r> --update-all --json=stream  (writes, JSON summary)
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Default per-run timeout for `sg` (ms). ast-grep is fast; this is a safety cap. */
const SG_TIMEOUT_MS = 120_000;

export type AstEditOp = "search" | "preview" | "apply";

/** Result of one `sg` invocation, normalized away from Pi's ExecResult shape. */
export interface SgRunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Injected process runner: runs `sg` with the given args. The one test seam. */
export type SgRunner = (
  args: readonly string[],
  signal: AbortSignal | undefined,
) => Promise<SgRunResult>;

/** The subset of tool params that shape the `sg` argument list. */
export interface SgArgsParams {
  pattern: string;
  rewrite?: string;
  lang?: string;
  paths?: readonly string[];
  globs?: readonly string[];
}

/** One parsed match from `sg`'s JSON output. Lines/columns are 1-based here. */
export interface SgMatch {
  file: string;
  line: number;
  column: number;
  text: string;
  replacement?: string;
}

/**
 * Build the `sg` argument list for an op. Pure — no I/O, unit-tested directly.
 *   search  : no --rewrite, no --update-all (+ --json=stream)
 *   preview : --rewrite, no --update-all (dry-run diff, no --json)
 *   apply   : --rewrite AND --update-all (+ --json=stream for the summary)
 */
export function buildSgArgs(op: AstEditOp, params: SgArgsParams): string[] {
  const args: string[] = ["run", "--pattern", params.pattern];
  if (params.lang !== undefined) args.push("--lang", params.lang);
  if ((op === "preview" || op === "apply") && params.rewrite !== undefined) {
    args.push("--rewrite", params.rewrite);
  }
  if (op === "apply") args.push("--update-all");
  if (op === "search" || op === "apply") args.push("--json=stream");
  args.push("--color", "never");
  for (const glob of params.globs ?? []) args.push("--globs", glob);
  for (const path of params.paths ?? []) args.push(path);
  return args;
}

function readStart(range: unknown): { line: number; column: number } {
  if (typeof range === "object" && range !== null) {
    const start = (range as Record<string, unknown>)["start"];
    if (typeof start === "object" && start !== null) {
      const record = start as Record<string, unknown>;
      const lineVal = record["line"];
      const columnVal = record["column"];
      const line = typeof lineVal === "number" ? lineVal : 0;
      const column = typeof columnVal === "number" ? columnVal : 0;
      return { line: line + 1, column: column + 1 };
    }
  }
  return { line: 1, column: 1 };
}

function toMatch(value: unknown): SgMatch | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const file = record["file"];
  const text = record["text"];
  if (typeof file !== "string" || typeof text !== "string") return undefined;
  const { line, column } = readStart(record["range"]);
  const match: SgMatch = { file, line, column, text: text.split("\n")[0] ?? text };
  const replacement = record["replacement"];
  if (typeof replacement === "string") match.replacement = replacement;
  return match;
}

/** Split `sg` JSON output into raw objects, tolerating both array and stream forms. */
function parseJsonObjects(trimmed: string): unknown[] {
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall through to line-by-line parsing
    }
  }
  const objects: unknown[] = [];
  for (const line of trimmed.split("\n")) {
    const entry = line.trim();
    if (entry === "") continue;
    try {
      objects.push(JSON.parse(entry) as unknown);
    } catch {
      // skip non-JSON noise (e.g. progress lines)
    }
  }
  return objects;
}

/**
 * Parse `sg --json` output (pretty array or `--json=stream` NDJSON) into
 * matches. Pure — unit-tested against a canned payload, no binary required.
 */
export function parseSgMatches(stdout: string): SgMatch[] {
  const trimmed = stdout.trim();
  if (trimmed === "") return [];
  const matches: SgMatch[] = [];
  for (const object of parseJsonObjects(trimmed)) {
    const match = toMatch(object);
    if (match !== undefined) matches.push(match);
  }
  return matches;
}

/** True when a non-zero `sg` run looks like the binary is absent from PATH. */
function isMissingBinary(result: SgRunResult): boolean {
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

interface AstEditDetails {
  op: AstEditOp;
  matches?: number;
  files?: number;
}

interface ToolText {
  content: Array<{ type: "text"; text: string }>;
  details: AstEditDetails | undefined;
  isError?: boolean;
}

function fail(message: string): ToolText {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function ok(text: string, details: AstEditDetails): ToolText {
  return { content: [{ type: "text", text }], details };
}

function renderSearch(matches: readonly SgMatch[]): ToolText {
  if (matches.length === 0) return ok("no matches", { op: "search", matches: 0 });
  const listing = matches.map((m) => `${m.file}:${m.line}:${m.column}  ${m.text}`).join("\n");
  return ok(`${matches.length} match(es):\n${listing}`, { op: "search", matches: matches.length });
}

function renderPreview(stdout: string): ToolText {
  const diff = stdout.trimEnd();
  if (diff === "") {
    return ok("no changes — the pattern did not match, nothing to rewrite", {
      op: "preview",
      matches: 0,
    });
  }
  return ok(
    `${diff}\n\n(preview only — nothing was written. Run op:apply to write these changes.)`,
    {
      op: "preview",
    },
  );
}

function renderApply(matches: readonly SgMatch[]): ToolText {
  if (matches.length === 0) {
    return ok("sg applied with no reported rewrites — nothing changed. Verify with op:search.", {
      op: "apply",
      files: 0,
      matches: 0,
    });
  }
  const files = [...new Set(matches.map((m) => m.file))];
  const listing = files.map((file) => `  ${file}`).join("\n");
  return ok(`applied ${matches.length} rewrite(s) across ${files.length} file(s):\n${listing}`, {
    op: "apply",
    files: files.length,
    matches: matches.length,
  });
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("search"), Type.Literal("preview"), Type.Literal("apply")], {
    description:
      "search: list matches (no write) · preview: dry-run rewrite diff (no write) · " +
      "apply: write the rewrite to disk (do this only after preview)",
  }),
  pattern: Type.String({ description: "ast-grep structural pattern, e.g. `console.log($A)`" }),
  rewrite: Type.Optional(
    Type.String({
      description: "Replacement pattern (required for preview/apply), e.g. `log($A)`",
    }),
  ),
  lang: Type.Optional(
    Type.String({ description: "Language for the pattern, e.g. ts, tsx, js, python, rust, go" }),
  ),
  paths: Type.Optional(
    Type.Array(Type.String(), { description: "Files/dirs to search (default: cwd)" }),
  ),
  globs: Type.Optional(
    Type.Array(Type.String(), {
      description: "Include/exclude glob filters (ast-grep --globs, e.g. `!**/*.test.ts`)",
    }),
  ),
});

/**
 * Build the extension factory bound to a process runner. The default export
 * injects a real `pi.exec`-backed runner; tests inject a fake that returns
 * canned `sg` output and records the args it was called with.
 */
export function buildAstEdit(deps: { run: SgRunner }): (pi: ExtensionAPI) => void {
  const { run } = deps;
  return function registerAstEdit(pi: ExtensionAPI): void {
    pi.registerTool({
      name: "ast_edit",
      label: "AST Edit",
      description:
        "Structural search & rewrite via ast-grep (`sg`). op:search lists matches for a pattern; " +
        "op:preview shows the dry-run diff a rewrite would make (nothing written); op:apply writes " +
        "that rewrite to disk. Two-phase by design — preview, then apply. Requires ast-grep installed.",
      parameters,
      async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
        if ((params.op === "preview" || params.op === "apply") && params.rewrite === undefined) {
          return fail(`op:${params.op} requires a rewrite`);
        }
        const result = await run(buildSgArgs(params.op, params), signal);
        if (isMissingBinary(result)) {
          return fail(
            "ast-grep (`sg`) is not installed or not on PATH. Install it " +
              "(`brew install ast-grep` or `npm i -g @ast-grep/cli`), then retry.",
          );
        }
        if (result.code !== 0) {
          return fail(`sg exited ${result.code}: ${result.stderr.trim() || "(no stderr)"}`);
        }
        if (params.op === "search") return renderSearch(parseSgMatches(result.stdout));
        if (params.op === "preview") return renderPreview(result.stdout);
        return renderApply(parseSgMatches(result.stdout));
      },
    });
  };
}

/** Default export: the real extension, wiring `sg` through `pi.exec`. */
export default function jardopiAstEdit(pi: ExtensionAPI): void {
  const run: SgRunner = async (args, signal) => {
    const options: { signal?: AbortSignal; timeout?: number } = { timeout: SG_TIMEOUT_MS };
    if (signal !== undefined) options.signal = signal;
    try {
      const result = await pi.exec("sg", [...args], options);
      return { stdout: result.stdout, stderr: result.stderr, code: result.code };
    } catch (error) {
      // pi.exec rejects when the binary can't be spawned (ENOENT); surface it
      // as a 127 so the missing-binary path renders a clean install hint.
      return {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        code: 127,
      };
    }
  };
  buildAstEdit({ run })(pi);
}
