/**
 * sypi-plumber/store — the loaded table, cached out of context.
 *
 * op:'load' normalizes a blob once and persists it to
 * product-state `plumber/current.json` (never the repo); op:'query' and
 * op:'schema' read it back. One current table at a time — this tool exists to
 * dissect a single huge response, not to run a warehouse — so a fresh load
 * simply replaces it. A corrupt/absent file is "nothing loaded", not a crash.
 */
import { join } from "node:path";
import { Type } from "typebox";
import {
  extensionStateDir,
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
// `Table | undefined` return, fed the `Static<typeof TABLE_SCHEMA>` that
// `readJsonState` produces, is the compile-time check the two never drift.

function currentPath(): string {
  return join(extensionStateDir("plumber"), "current.json");
}

export function writeCurrent(table: Table): void {
  updateAtomicStateObject(currentPath(), () => ({ ...table }));
}

export function readCurrent(): Table | undefined {
  try {
    const value = readAtomicStateObject(currentPath());
    return value !== undefined && Check(TABLE_SCHEMA, value) ? (value as Table) : undefined;
  } catch {
    return undefined;
  }
}
