/**
 * jardopi-verify/diagnostics — render a diagnostic with the context an agent
 * actually needs to act on it: the enclosing function (found heuristically) with
 * the offending line marked, not a bare `file:23:36`. Plus new-vs-known triage
 * so an edit only ever appends errors it just introduced.
 */
import type { Finding } from "../../core/index.ts";

/** A line that plausibly opens an enclosing scope (function/class/block/test). */
const DECL =
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|namespace|module|const|let|var|public|private|protected|static|readonly|get|set|it|test|describe|beforeEach|afterEach|def|fn|func|impl|struct|trait)\b|=>\s*\{?\s*$/;

/** Width of a line's leading whitespace. */
function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Scan upward from `idx` for the enclosing scope opener: the nearest decl line
 * indented LESS than the offending line (so a local `const` at the same depth is
 * not mistaken for the enclosing function). Bounded lookback; falls back to a few
 * lines of leading context.
 */
function findDeclStart(lines: string[], idx: number, lookback: number): number {
  const target = indentOf(lines[idx] ?? "");
  const floor = Math.max(0, idx - lookback);
  for (let i = idx - 1; i >= floor; i -= 1) {
    const line = lines[i];
    if (line !== undefined && line.trim() !== "" && indentOf(line) < target && DECL.test(line)) {
      return i;
    }
  }
  return Math.max(0, idx - 3);
}

/** Scan downward from `idx` for a column-0 `}` (block close); bounded lookahead. */
function findBlockEnd(lines: string[], idx: number, lookahead: number): number {
  const ceil = Math.min(lines.length - 1, idx + lookahead);
  for (let i = idx + 1; i <= ceil; i += 1) {
    const line = lines[i];
    if (line !== undefined && /^\s*[})]/.test(line) && !/^\s{2,}/.test(line)) return i;
  }
  return Math.min(lines.length - 1, idx + 3);
}

function severityTag(finding: Finding): string {
  const rule = finding.ruleId === undefined ? "" : ` ${finding.ruleId}`;
  return `${finding.severity}${rule}`;
}

/**
 * Render a single finding as a compact code snippet: a header line
 * (`file  severity RULE  message`) followed by the enclosing scope with the
 * offending line prefixed `>` and a caret under the column. The window never
 * exceeds `maxLines`, always includes the offending line, and degrades to just
 * the header when the source or line number is unavailable.
 */
export function renderFinding(source: string, finding: Finding, maxLines = 24): string {
  const where = finding.file ?? "<unknown>";
  const header = `${where}  ${severityTag(finding)}  ${finding.message}`;
  if (finding.line === undefined || source === "") return header;

  const lines = source.split("\n");
  const idx = finding.line - 1;
  if (idx < 0 || idx >= lines.length) return header;

  let start = findDeclStart(lines, idx, 40);
  let end = findBlockEnd(lines, idx, maxLines);
  // Keep the window within budget while always covering the offending line.
  if (end - start + 1 > maxLines) {
    start = Math.max(start, idx - Math.floor(maxLines / 2));
    end = Math.min(end, start + maxLines - 1);
  }

  const gutterWidth = String(end + 1).length;
  const out: string[] = [header];
  for (let i = start; i <= end; i += 1) {
    const text = lines[i] ?? "";
    const num = String(i + 1).padStart(gutterWidth, " ");
    const mark = i === idx ? ">" : " ";
    out.push(`${mark} ${num} | ${text}`);
    if (i === idx && finding.column !== undefined && finding.column > 0) {
      const pad = " ".repeat(gutterWidth + 3 + (finding.column - 1));
      out.push(`  ${pad}^`);
    }
  }
  return out.join("\n");
}

/**
 * Of `current`, the findings whose fingerprint is not already in `known`.
 * `known` is mutated to the current fingerprint set so a finding that is fixed
 * and later reintroduced fires again, and a persistent one is not re-reported.
 */
export function pickNewFindings(current: Finding[], known: Set<string>): Finding[] {
  const fresh = current.filter((f) => !known.has(f.fingerprint));
  known.clear();
  for (const f of current) known.add(f.fingerprint);
  return fresh;
}
