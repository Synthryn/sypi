/**
 * jardopi-plumber/engine — run a parsed `SelectQuery` over normalized rows.
 *
 * Deterministic, pure, no LLM (the whole point: only the queried rows come
 * back). Pipeline: WHERE filter -> (GROUP BY + aggregate | projection) ->
 * ORDER BY -> OFFSET/LIMIT, with a hard result cap so a bare `SELECT *` can
 * never dump the whole table into context. Comparisons follow a small SQL-ish
 * rule set (any comparison against NULL except `IS NULL` is false; numbers
 * compare numerically, everything else by string form).
 */
import type { AggFn, Expr, OrderKey, SelectItem, SelectQuery } from "./sql.ts";
import type { Cell, Row, Table } from "./types.ts";
import { LIMITS, PlumberError } from "./types.ts";

export interface QueryResult {
  /** Rows after the whole pipeline, capped at the result ceiling. */
  rows: Row[];
  /** Total rows that matched WHERE, before OFFSET/LIMIT (so counts are honest). */
  matched: number;
  /** True when the result ceiling clipped the returned rows. */
  truncated: boolean;
}

export function runQuery(table: Table, query: SelectQuery): QueryResult {
  const columnSet = new Set(table.columns.map((c) => c.name));
  validateColumns(query, columnSet);

  const where = query.where;
  const filtered =
    where === undefined ? table.rows : table.rows.filter((row) => evalExpr(row, where));

  const matched = filtered.length;
  const offset = Math.max(0, query.offset ?? 0);
  const cap = Math.max(0, Math.min(query.limit ?? LIMITS.defaultResultRows, LIMITS.maxResultRows));

  let produced: Row[];
  let total: number;
  if (query.items.some((item) => item.kind === "agg") || query.groupBy.length > 0) {
    // Aggregate: ORDER BY references the aggregated output (group keys/aliases).
    const aggregated = aggregate(filtered, query);
    const ordered = query.orderBy.length > 0 ? sortRows(aggregated, query.orderBy) : aggregated;
    total = ordered.length;
    produced = ordered.slice(offset, offset + cap);
  } else {
    // Plain SELECT: ORDER BY may name a column that is not projected, so sort the
    // full rows first, then window, then project only the rows that survive.
    const ordered = query.orderBy.length > 0 ? sortRows(filtered, query.orderBy) : filtered;
    total = ordered.length;
    produced = project(ordered.slice(offset, offset + cap), query, table);
  }
  return { rows: produced, matched, truncated: total - offset > cap };
}

/** Fail fast on a column the table does not have — a clearer error than empty. */
function validateColumns(query: SelectQuery, columns: Set<string>): void {
  const check = (name: string, where: string): void => {
    if (!columns.has(name)) {
      throw new PlumberError(
        `unknown column "${name}" in ${where} — run op:'schema' to list columns`,
      );
    }
  };
  for (const item of query.items) {
    if (item.kind === "column") check(item.name, "SELECT");
    else if (item.arg !== "*") check(item.arg, `${item.fn.toUpperCase()}(...)`);
  }
  for (const name of query.groupBy) check(name, "GROUP BY");
  for (const key of query.orderBy) {
    // An ORDER BY on an aggregate alias is validated against output later; only
    // guard plain column keys here.
    if (columns.has(key.column) || isAlias(query, key.column)) continue;
    throw new PlumberError(`unknown column "${key.column}" in ORDER BY`);
  }
  if (query.where !== undefined) validateExprColumns(query.where, columns);
}

function isAlias(query: SelectQuery, name: string): boolean {
  return query.items.some((item) => item.alias === name || outputName(item) === name);
}

function validateExprColumns(expr: Expr, columns: Set<string>): void {
  switch (expr.kind) {
    case "and":
    case "or":
      validateExprColumns(expr.left, columns);
      validateExprColumns(expr.right, columns);
      return;
    case "not":
      validateExprColumns(expr.expr, columns);
      return;
    default:
      if (!columns.has(expr.column)) {
        throw new PlumberError(
          `unknown column "${expr.column}" in WHERE — run op:'schema' to list columns`,
        );
      }
  }
}

// ── projection ────────────────────────────────────────────────────────────

function project(rows: Row[], query: SelectQuery, table: Table): Row[] {
  if (query.star) return rows.map((row) => selectAll(row, table));
  return rows.map((row) => {
    const out: Row = {};
    for (const item of query.items) {
      if (item.kind !== "column") continue;
      out[item.alias ?? item.name] = row[item.name] ?? null;
    }
    return out;
  });
}

/** `SELECT *` returns every declared column (so absent keys read as null). */
function selectAll(row: Row, table: Table): Row {
  const out: Row = {};
  for (const column of table.columns) out[column.name] = row[column.name] ?? null;
  return out;
}

// ── aggregation ───────────────────────────────────────────────────────────

function aggregate(rows: Row[], query: SelectQuery): Row[] {
  // A plain column in the SELECT list is only legal when it is grouped on.
  const groupSet = new Set(query.groupBy);
  for (const item of query.items) {
    if (item.kind === "column" && !groupSet.has(item.name)) {
      throw new PlumberError(
        `column "${item.name}" must appear in GROUP BY or inside an aggregate`,
      );
    }
  }
  const groups = groupRows(rows, query.groupBy);
  return groups.map(({ key, members }) => {
    const out: Row = {};
    query.groupBy.forEach((name, i) => {
      out[name] = key[i] ?? null;
    });
    for (const item of query.items) {
      if (item.kind === "agg") out[outputName(item)] = computeAgg(item.fn, item.arg, members);
    }
    return out;
  });
}

function groupRows(rows: Row[], groupBy: string[]): Array<{ key: Cell[]; members: Row[] }> {
  if (groupBy.length === 0) return [{ key: [], members: rows }];
  const map = new Map<string, { key: Cell[]; members: Row[] }>();
  for (const row of rows) {
    const key = groupBy.map((name) => row[name] ?? null);
    const hash = JSON.stringify(key);
    const bucket = map.get(hash);
    if (bucket === undefined) map.set(hash, { key, members: [row] });
    else bucket.members.push(row);
  }
  return [...map.values()];
}

function computeAgg(fn: AggFn, arg: string | "*", rows: Row[]): Cell {
  if (fn === "count") {
    if (arg === "*") return rows.length;
    return rows.filter((row) => row[arg] !== undefined && row[arg] !== null).length;
  }
  const numbers: number[] = [];
  for (const row of rows) {
    const value = arg === "*" ? undefined : row[arg];
    if (typeof value === "number") numbers.push(value);
  }
  if (fn === "sum") return numbers.reduce((a, b) => a + b, 0);
  if (numbers.length === 0) return null;
  if (fn === "avg") return numbers.reduce((a, b) => a + b, 0) / numbers.length;
  // reduce, not Math.min(...numbers): the spread overflows the call stack past
  // ~125k args (RangeError), and this runs on exactly the large-column workload.
  if (fn === "min") return numbers.reduce((a, b) => (b < a ? b : a));
  return numbers.reduce((a, b) => (b > a ? b : a));
}

/** The output key an aggregate/column produces (its alias, else a synthesized name). */
function outputName(item: SelectItem): string {
  if (item.alias !== undefined) return item.alias;
  if (item.kind === "column") return item.name;
  return item.arg === "*" ? `${item.fn}` : `${item.fn}_${item.arg}`;
}

// ── ordering ──────────────────────────────────────────────────────────────

function sortRows(rows: Row[], keys: OrderKey[]): Row[] {
  return rows.toSorted((a, b) => {
    for (const key of keys) {
      const cmp = compareCells(a[key.column] ?? null, b[key.column] ?? null);
      if (cmp !== 0) return key.dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
}

/** Order: nulls last; two numbers numeric; otherwise by string form. */
function compareCells(a: Cell, b: Cell): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

// ── predicate evaluation ──────────────────────────────────────────────────

function evalExpr(row: Row, expr: Expr): boolean {
  switch (expr.kind) {
    case "and":
      return evalExpr(row, expr.left) && evalExpr(row, expr.right);
    case "or":
      return evalExpr(row, expr.left) || evalExpr(row, expr.right);
    case "not":
      return !evalExpr(row, expr.expr);
    case "null": {
      const isNull = (row[expr.column] ?? null) === null;
      return expr.negate ? !isNull : isNull;
    }
    case "in": {
      const value = row[expr.column] ?? null;
      const present = expr.values.some((candidate) => cellsEqual(value, candidate));
      return expr.negate ? !present : present;
    }
    case "like": {
      const value = row[expr.column] ?? null;
      if (value === null) return false;
      const matched = likeRegex(expr.pattern).test(String(value));
      return expr.negate ? !matched : matched;
    }
    case "cmp":
      return compareOp(row[expr.column] ?? null, expr.op, expr.value);
  }
}

// evalExpr's switch is exhaustive over Expr.kind; no default needed.

function compareOp(left: Cell, op: string, right: Cell): boolean {
  // SQL-ish: any comparison touching NULL (other than IS NULL) is false.
  if (left === null || right === null) return false;
  if (op === "=") return cellsEqual(left, right);
  if (op === "!=") return !cellsEqual(left, right);
  const cmp = compareCells(left, right);
  if (op === "<") return cmp < 0;
  if (op === "<=") return cmp <= 0;
  if (op === ">") return cmp > 0;
  return cmp >= 0;
}

function cellsEqual(a: Cell, b: Cell): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (a === null || b === null) return a === b;
  return String(a) === String(b);
}

/** Case-insensitive SQL LIKE: `%` -> `.*`, `_` -> `.`, other chars escaped.
 *  Consecutive `%` collapse to one first, so `%%%…` can't compile to a chain of
 *  `.*` that backtracks polynomially and hangs the (synchronous) host. */
function likeRegex(pattern: string): RegExp {
  let out = "";
  for (const ch of pattern.replace(/%+/g, "%")) {
    if (ch === "%") out += ".*";
    else if (ch === "_") out += ".";
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "is");
}
