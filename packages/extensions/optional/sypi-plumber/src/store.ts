/**
 * sypi-plumber/store: the loaded table, cached outside context.
 *
 * op:'load' normalizes a blob once and persists it to
 * product-state `plumber/current.json` (never the repo); op:'query' and
 * op:'schema' read it back. One current table exists at a time. The tool
 * dissects one large response rather than running a warehouse, so a fresh load
 * simply replaces it. A corrupt/absent file is "nothing loaded", not a crash.
 */
import { join } from "node:path";
import { Type } from "typebox";
import {
  projectStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import { Check } from "typebox/value";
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
// `Table | undefined` return, narrowed by the `Check` below, is the
// compile-time check the two never drift.

function currentPath(cwd: string): string {
  return join(projectStateDir("plumber", cwd), "current.json");
}

export type CurrentState =
  | { readonly kind: "absent" }
  | { readonly kind: "corrupt"; readonly message: string }
  | { readonly kind: "loaded"; readonly table: Table };

export function writeCurrent(cwd: string, table: Table): void {
  updateAtomicStateObject(currentPath(cwd), () => ({ ...table }));
}

export function readCurrentState(cwd: string): CurrentState {
  try {
    const value = readAtomicStateObject(currentPath(cwd));
    if (value === undefined) return { kind: "absent" };
    return Check(TABLE_SCHEMA, value)
      ? { kind: "loaded", table: value }
      : { kind: "corrupt", message: "state does not match the saved table schema" };
  } catch (error) {
    return { kind: "corrupt", message: error instanceof Error ? error.message : "invalid state" };
  }
}

export function readCurrent(cwd: string): Table | undefined {
  const state = readCurrentState(cwd);
  return state.kind === "loaded" ? state.table : undefined;
}
