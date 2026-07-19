/**
 * jardopi-mysql/explain — plan legibility. Pure: no I/O, no network, no fs.
 *
 * Two shapes of EXPLAIN output are parsed here, both purely so they are testable
 * against captured strings without a live database (T-248):
 *
 *  - The MySQL 8 TREE format (`EXPLAIN FORMAT=TREE` and `EXPLAIN ANALYZE`) is an
 *    indented tree of operators, each annotated `(cost=X rows=Y)` and — under
 *    ANALYZE — a second `(actual time=.. rows=Z loops=N)` group. {@link
 *    parseExplainTree} turns that text into flat {@link ExplainNode}s carrying
 *    the indentation depth, and {@link renderCostTree} renders them back as a
 *    legible tree that flags full scans and, for ANALYZE, estimate-vs-actual row
 *    skew (the optimizer guessing wrong, the usual reason a plan is slow).
 *
 *  - The classic tabular `EXPLAIN` output (one row per access step, with a
 *    numeric `rows` estimate and a `type` of `ALL` for a full scan) drives the
 *    cost-budget gate: {@link explainRowCeiling} reduces it to the worst-case
 *    single-step row estimate and the tables scanned in full, which the caller
 *    compares against a configured budget before running the real query.
 *
 * Nothing here is a security boundary — that is gate.ts. This is purely about
 * making cost visible so a full-table scan is caught before it runs, not after.
 */

/** Above this estimate/actual ratio (either direction) a plan node is flagged
 * as skewed: the optimizer's row guess was off by 10x, which is the signal that
 * a plan chose the wrong access path. */
const SKEW_FACTOR = 10;

/** One operator in a TREE-format plan, flattened with its indentation depth. */
export interface ExplainNode {
  /** Indentation level; 0 is the root operator. */
  readonly depth: number;
  /** The operator description, e.g. "Table scan on o" or "Nested loop inner join". */
  readonly label: string;
  /** Estimated rows produced, from the `(cost=.. rows=..)` group. */
  readonly estRows: number | undefined;
  /** Actual rows produced, from the `(actual .. rows=..)` group (ANALYZE only). */
  readonly actRows: number | undefined;
  /** Estimated cost, from `(cost=..)`. */
  readonly cost: number | undefined;
}

/** Worst-case row estimate and full-scan tables from a classic tabular EXPLAIN. */
export interface RowCeiling {
  /** The largest single-step `rows` estimate across the plan. */
  readonly maxRows: number;
  /** Tables whose access `type` is `ALL` (a full table scan). */
  readonly fullScans: readonly string[];
}

/** The contents of the first `(<prefix>...)` group in `body`, or undefined. */
function parenGroup(body: string, prefix: string): string | undefined {
  const open = body.indexOf(`(${prefix}`);
  if (open === -1) return undefined;
  const close = body.indexOf(")", open);
  if (close === -1) return undefined;
  return body.slice(open + 1, close);
}

/** A numeric `field=<number>` inside a plan annotation group, or undefined.
 * Accepts decimals and scientific notation (MySQL emits both for row counts). */
function numField(group: string | undefined, field: string): number | undefined {
  if (group === undefined) return undefined;
  const match = new RegExp(`\\b${field}=([0-9.]+(?:e[+-]?[0-9]+)?)`, "i").exec(group);
  if (match?.[1] === undefined) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Parse `EXPLAIN FORMAT=TREE` / `EXPLAIN ANALYZE` text into flat nodes.
 *
 * Each plan line begins with some indentation and the `-> ` marker; deeper
 * indentation is a deeper child. Depth is derived from a stack of seen indent
 * columns rather than dividing by a fixed width, so it is robust to MySQL's
 * variable indentation. Lines without a `-> ` marker (blank lines, wrapped
 * continuations) are skipped.
 */
export function parseExplainTree(planText: string): ExplainNode[] {
  const nodes: ExplainNode[] = [];
  const indentStack: number[] = [];
  for (const line of planText.split("\n")) {
    const arrow = line.indexOf("-> ");
    if (arrow === -1) continue;
    const indent = arrow;

    // Pop deeper-or-equal indents, so the remaining stack depth is this node's.
    while (indentStack.length > 0) {
      const top = indentStack[indentStack.length - 1];
      if (top === undefined || top < indent) break;
      indentStack.pop();
    }
    indentStack.push(indent);
    const depth = indentStack.length - 1;

    const body = line.slice(arrow + 3);
    // The label runs up to the first cost/actual annotation group. A label may
    // itself contain parentheses (`... using PRIMARY (id=o.id)`), so we cut at
    // `(cost=`/`(actual`, never at a bare `(`.
    let labelEnd = body.length;
    for (const marker of ["(cost=", "(actual"]) {
      const at = body.indexOf(marker);
      if (at !== -1 && at < labelEnd) labelEnd = at;
    }
    const label = body.slice(0, labelEnd).trim();

    const costGroup = parenGroup(body, "cost=");
    const actualGroup = parenGroup(body, "actual");
    nodes.push({
      depth,
      label,
      estRows: numField(costGroup, "rows"),
      actRows: numField(actualGroup, "rows"),
      cost: numField(costGroup, "cost"),
    });
  }
  return nodes;
}

/** Format a row count compactly: 1234 -> "1.2k", 3_400_000 -> "3.4M". */
function fmtRows(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** A skew note when estimate and actual diverge past {@link SKEW_FACTOR}, else
 * undefined. An estimate of 0 against real rows is always called out. */
function skewNote(est: number, act: number): string | undefined {
  if (est <= 0) return act > 0 ? `SKEW est=0 actual=${fmtRows(act)}` : undefined;
  const ratio = act / est;
  if (ratio >= SKEW_FACTOR) return `SKEW ${ratio.toFixed(1)}x under-estimate`;
  if (ratio <= 1 / SKEW_FACTOR) return `SKEW ${(1 / ratio).toFixed(1)}x over-estimate`;
  return undefined;
}

/**
 * Render parsed nodes as an indented cost tree. `analyze` adds the actual-row
 * column and est-vs-actual skew flags; without it only estimates are shown.
 * Full-table-scan operators are flagged in both modes. ASCII only — the result
 * is model-facing text, and the repo's glyph policy forbids the warning
 * dingbats one would otherwise reach for.
 */
export function renderCostTree(
  nodes: readonly ExplainNode[],
  opts: { readonly analyze: boolean; readonly conn?: string | undefined },
): string {
  const heading = opts.analyze ? "EXPLAIN ANALYZE" : "EXPLAIN (estimated)";
  const lines: string[] = [opts.conn === undefined ? heading : `${heading} — ${opts.conn}`];
  if (nodes.length === 0) {
    lines.push("  (no plan tree returned)");
    return lines.join("\n");
  }
  for (const node of nodes) {
    const metrics: string[] = [];
    if (node.estRows !== undefined) metrics.push(`est=${fmtRows(node.estRows)}`);
    if (opts.analyze && node.actRows !== undefined) metrics.push(`actual=${fmtRows(node.actRows)}`);
    if (node.cost !== undefined) metrics.push(`cost=${node.cost}`);

    const flags: string[] = [];
    if (/\bTable scan on\b/i.test(node.label)) flags.push("FULL SCAN");
    if (opts.analyze && node.estRows !== undefined && node.actRows !== undefined) {
      const skew = skewNote(node.estRows, node.actRows);
      if (skew !== undefined) flags.push(skew);
    }

    const indent = "  ".repeat(node.depth + 1);
    const metricStr = metrics.length > 0 ? `   ${metrics.join(" ")}` : "";
    const flagStr = flags.length > 0 ? `   [${flags.join("; ")}]` : "";
    lines.push(`${indent}${node.label}${metricStr}${flagStr}`);
  }
  return lines.join("\n");
}

/** Reduce classic tabular EXPLAIN rows (as mysql2 returns them — objects keyed
 * by column name) to the worst-case row estimate and the fully-scanned tables. */
export function explainRowCeiling(rows: readonly unknown[]): RowCeiling {
  let maxRows = 0;
  const fullScans: string[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const record = row as Record<string, unknown>;
    const estimate = Number(record["rows"]);
    if (Number.isFinite(estimate)) maxRows = Math.max(maxRows, estimate);
    const type = record["type"];
    if (typeof type === "string" && type.toLowerCase() === "all") {
      const table = record["table"];
      fullScans.push(typeof table === "string" ? table : "?");
    }
  }
  return { maxRows, fullScans };
}

/** The refusal shown when a query's EXPLAIN estimate exceeds the cost budget. */
export function costBudgetMessage(ceiling: RowCeiling, budget: number): string {
  const scan =
    ceiling.fullScans.length > 0 ? ` Full table scan on: ${ceiling.fullScans.join(", ")}.` : "";
  return (
    `Cost budget exceeded: EXPLAIN estimates up to ${fmtRows(ceiling.maxRows)} rows examined for ` +
    `this query, over the configured budget of ${fmtRows(budget)}.${scan} ` +
    `Narrow it with a WHERE clause or a smaller LIMIT, or re-run with acceptCost:true to run it anyway.`
  );
}

/** Pull the plan text out of a runner result. TREE-format EXPLAIN returns a
 * single row whose one column holds the whole tree; be liberal about the shape
 * (string rows, or objects keyed by an arbitrary column name). */
export function extractPlanText(rows: readonly unknown[]): string {
  const parts: string[] = [];
  for (const row of rows) {
    if (typeof row === "string") {
      parts.push(row);
      continue;
    }
    if (typeof row === "object" && row !== null) {
      const first = Object.values(row as Record<string, unknown>)[0];
      if (typeof first === "string") parts.push(first);
    }
  }
  return parts.join("\n");
}
