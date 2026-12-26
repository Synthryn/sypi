import { describe, expect, it } from "vitest";
import { readStatement } from "../src/classify.ts";
import { DbError } from "../src/config.ts";

describe("statements that once passed db.query", () => {
  it.each([
    ["postgres", "SELECT pg_read_file('/etc/passwd')"],
    ["postgres", "SELECT pg_read_binary_file('/etc/passwd')"],
    ["postgres", "SELECT pg_ls_dir('.')"],
    ["postgres", "SELECT * FROM dblink('dbname=x', 'DELETE FROM t') AS t(a int)"],
    ["postgres", "SELECT \"pg_read_file\"('/etc/passwd')"],
    ["postgres", "SELECT \"pg_read_file\"/**/('/etc/passwd')"],
    ["postgres", "SELECT pg_catalog.\"set_config\"('default_transaction_read_only', 'off', false)"],
    ["postgres", "SELECT U&\"pg\\005fread\\005ffile\"('/etc/passwd')"],
    ["postgres", "SELECT query_to_xml('delete from t', true, false, '')"],
    ["postgres", "SELECT pg_logical_emit_message(false, 'p', 'x')"],
    ["mysql", "SELECT get_lock('x', 10)"],
    ["mysql", "SELECT `load_file`('/etc/passwd')"],
  ] as const)("%s refuses %s", (kind, sql) => {
    expect(() => readStatement(sql, kind)).toThrow(DbError);
  });

  it("still reads a quoted name that is not a call", () => {
    expect(() => readStatement('SELECT "set_config" FROM "dblink"', "postgres")).not.toThrow();
  });
});
