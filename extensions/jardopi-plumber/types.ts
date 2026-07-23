/**
 * jardopi-plumber/types — the shared vocabulary of the mini query engine.
 *
 * A loaded blob is normalized to a rectangular `Table`: every cell is a scalar
 * (`Cell`), nested objects are flattened to dotted columns, and arrays / deep
 * objects are JSON-encoded into a string cell so a row never fans out. That
 * keeps the query surface tiny and deterministic (L7), so only queried rows —
 * never the whole source — enter context.
 */

export type Cell = string | number | boolean | null;

export type Row = Record<string, Cell>;

export type ColumnType = "string" | "number" | "boolean" | "null" | "mixed";

export interface Column {
  name: string;
  type: ColumnType;
}

export interface Table {
  /** Display name (from `name`, the file basename, or "table"). */
  name: string;
  /** Where it came from (a file path or "<inline>"), for the schema view. */
  source: string;
  /** The dotted path that was tabularized, or "" for a top-level array/object. */
  rootPath: string;
  columns: Column[];
  rows: Row[];
}

/**
 * Every failure the tool raises is a `PlumberError` — a bad path, an oversized
 * blob, a malformed query. `index.ts` catches it and returns a clean tool error
 * (never a throw-through), so the model sees a readable message, not a stack.
 */
export class PlumberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlumberError";
  }
}

/**
 * Bounds sized for the 8GB Mac Mini ceiling. These cap memory before a giant
 * source can blow it: the raw input is size-checked before it is read, the row
 * and column counts are checked as the table is built, and a query result is
 * capped so a bare `SELECT *` can never dump the whole table back into context.
 */
export const LIMITS = {
  /** Reject a source larger than this before reading it into memory (64 MiB). */
  maxInputBytes: 64 * 1024 * 1024,
  /** Reject tabularizing more than this many rows. */
  maxRows: 200_000,
  /** Reject a table wider than this many columns. */
  maxColumns: 512,
  /** How deep object nesting is flattened before a subtree is JSON-encoded. */
  maxFlattenDepth: 8,
  /** Default row cap for a query with no explicit LIMIT. */
  defaultResultRows: 1_000,
  /** Hard ceiling on returned rows, even with an explicit larger LIMIT. */
  maxResultRows: 10_000,
} as const;
