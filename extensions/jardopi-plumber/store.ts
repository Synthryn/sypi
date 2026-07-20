/**
 * jardopi-plumber/store — the loaded table, cached out of context (L3).
 *
 * op:'load' normalizes a blob once and persists it to
 * `~/.pi/agent/jardopi/plumber/current.json` (never the repo); op:'query' and
 * op:'schema' read it back. One current table at a time — this tool exists to
 * dissect a single huge response, not to run a warehouse — so a fresh load
 * simply replaces it. A corrupt/absent file is "nothing loaded", not a crash.
 */
import { join } from "node:path";
import { Type } from "typebox";
import { readJsonState, stateDir, writeJsonState } from "../../core/index.ts";
import type { Table } from "./types.ts";

const CELL_SCHEMA = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]);

const TABLE_SCHEMA = Type.Object({
  name: Type.String(),
  source: Type.String(),
  rootPath: Type.String(),
  columns: Type.Array(
    Type.Object({
      name: Type.String(),
      type: Type.Union([
        Type.Literal("string"),
        Type.Literal("number"),
        Type.Literal("boolean"),
        Type.Literal("null"),
        Type.Literal("mixed"),
      ]),
    }),
  ),
  rows: Type.Array(Type.Record(Type.String(), CELL_SCHEMA)),
});

// The schema is structurally the `Table` type. `readCurrent`'s declared
// `Table | undefined` return, fed the `Static<typeof TABLE_SCHEMA>` that
// `readJsonState` produces, is the compile-time check the two never drift.

function currentPath(): string {
  return join(stateDir("plumber"), "current.json");
}

/** Persist the freshly loaded table as the current one. */
export function writeCurrent(table: Table): void {
  writeJsonState(currentPath(), table);
}

/** The current table, or undefined if nothing is loaded (or the cache is corrupt). */
export function readCurrent(): Table | undefined {
  return readJsonState(currentPath(), TABLE_SCHEMA, undefined);
}
