import { describe, expect, it } from "vitest";
import { notRead, readStatement, single } from "../src/classify.ts";
import { PRODUCTION, type Kind } from "../src/config.ts";

const kinds: Kind[] = ["sqlite", "postgres", "mysql"];
const refused = (sql: string, kind: Kind) => {
  try {
    readStatement(sql, kind);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
};

describe("what db.query accepts", () => {
  it.each([
    "SELECT * FROM users",
    "select 1;",
    "  SELECT 1 ;  ;",
    "-- who\nSELECT name FROM t WHERE a = 'x; DROP TABLE t'",
    "/* note; */ SELECT 1",
    "WITH recent AS (SELECT * FROM orders) SELECT count(*) FROM recent",
    'SELECT "update", "delete" FROM t',
    "SELECT replace(name, 'a', 'b') FROM t",
    "VALUES (1), (2)",
    "EXPLAIN SELECT * FROM t",
    "SELECT 'it''s; fine'",
  ])("%s", (sql) => {
    for (const kind of kinds) expect(refused(sql, kind)).toBeUndefined();
  });

  it("keeps a statement's text but drops the trailing semicolon", () => {
    expect(readStatement("SELECT 1 ; ", "sqlite").sql).toBe("SELECT 1");
  });

  it("knows each engine's own forms", () => {
    expect(refused("SHOW TABLES", "mysql")).toBeUndefined();
    expect(refused("DESCRIBE users", "mysql")).toBeUndefined();
    expect(refused("SHOW search_path", "postgres")).toBeUndefined();
    expect(refused("TABLE users", "postgres")).toBeUndefined();
    expect(refused("SELECT $q$a;b$q$, $1", "postgres")).toBeUndefined();
    expect(refused("SELECT [odd;name] FROM t", "sqlite")).toBeUndefined();
    expect(refused("PRAGMA table_info(users)", "sqlite")).toBeUndefined();
    expect(refused("EXPLAIN (ANALYZE, VERBOSE) SELECT 1", "postgres")).toBeUndefined();
    expect(refused("SELECT 1 # trailing", "mysql")).toBeUndefined();
  });
});

describe("what db.query refuses", () => {
  it.each([
    ["INSERT INTO t VALUES (1)", "INSERT"],
    ["UPDATE t SET a = 1", "UPDATE"],
    ["DELETE FROM t", "DELETE"],
    ["DROP TABLE t", "DROP"],
    ["CREATE TABLE t (a)", "CREATE"],
    ["ALTER TABLE t ADD b", "ALTER"],
    ["TRUNCATE t", "TRUNCATE"],
    ["SET default_transaction_read_only = off", "SET"],
    ["BEGIN", "BEGIN"],
    ["COMMIT", "COMMIT"],
    ["COPY t TO PROGRAM 'x'", "COPY"],
    ["ATTACH DATABASE 'x' AS y", "ATTACH"],
    ["GRANT ALL ON t TO u", "GRANT"],
    ["CALL do_things()", "CALL"],
    ["VACUUM", "VACUUM"],
  ])("%s", (sql, word) => {
    for (const kind of kinds) expect(refused(sql, kind)).toContain(word);
  });

  it("refuses a second statement however it is hidden", () => {
    for (const sql of [
      "SELECT 1; DROP TABLE t",
      "SELECT 1;\nDELETE FROM t",
      "SELECT 1; -- harmless\nUPDATE t SET a = 1",
      "SELECT 1; /* x */ SELECT 2",
    ])
      for (const kind of kinds) expect(refused(sql, kind)).toContain("One statement per call");
  });

  it("refuses a statement that cannot be read as one piece", () => {
    for (const sql of [
      "SELECT 'open",
      'SELECT "open',
      "SELECT 1 /* open",
      "",
      "   ;",
      "-- only a comment",
    ])
      for (const kind of kinds) expect(refused(sql, kind)).toBeDefined();
    expect(refused("SELECT $x$ open", "postgres")).toContain("unterminated");
    expect(refused("SELECT 1\0", "sqlite")).toContain("NUL");
  });

  it("refuses client commands and MySQL executable comments", () => {
    expect(refused("SELECT 1 \\! rm -rf /", "mysql")).toContain("backslash");
    expect(refused("SELECT 1 \\g", "postgres")).toContain("backslash");
    expect(refused("SELECT /*!50000 1; DROP TABLE t */ 1", "mysql")).toContain(
      "executable comments",
    );
  });

  it("does not let a quote style of another engine hide a statement", () => {
    // In MySQL a backslash escapes the quote, so the string runs on to the second quote.
    expect(refused("SELECT 'a\\'; DROP TABLE t; --'", "mysql")).toBeUndefined();
    // Elsewhere the same text ends the string at the backslash's quote, leaving DROP TABLE outside it.
    expect(refused("SELECT 'a\\'; DROP TABLE t; --'", "postgres")).toBeDefined();
    // Dashes without a space are an operator in MySQL, not a comment: the second statement is real.
    expect(refused("SELECT 1 --1; DROP TABLE t", "mysql")).toContain("One statement per call");
  });

  it("refuses writes inside a read statement's wrapper", () => {
    expect(
      refused("WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone", "postgres"),
    ).toContain("write");
    expect(refused("EXPLAIN DELETE FROM t", "postgres")).toContain("EXPLAIN");
    expect(refused("EXPLAIN ANALYZE UPDATE t SET a = 1", "postgres")).toContain("EXPLAIN");
    expect(refused("SELECT * INTO copy FROM t", "postgres")).toContain("INTO");
    expect(refused("SELECT 1 INTO OUTFILE '/tmp/x'", "mysql")).toBeDefined();
    expect(refused("SELECT pg_terminate_backend(42)", "postgres")).toContain("function");
    expect(
      refused("SELECT set_config('default_transaction_read_only','off',false)", "postgres"),
    ).toContain("function");
  });

  it("allows only the read-only pragmas", () => {
    expect(refused("PRAGMA writable_schema = 1", "sqlite")).toContain("read-only pragmas");
    expect(refused("PRAGMA journal_mode = delete", "sqlite")).toContain("read-only pragmas");
    expect(refused("PRAGMA user_version = 3", "sqlite")).toContain("read-only pragmas");
    expect(refused("PRAGMA table_info(t)", "postgres")).toContain("SQLite");
  });

  it("tells the model to use db.execute", () => {
    expect(refused("DELETE FROM t", "sqlite")).toContain("db.execute");
  });
});

describe("what db.execute takes", () => {
  it("is one statement of any kind", () => {
    expect(single("UPDATE t SET a = 'x;y'", "postgres").keyword).toBe("update");
    expect(() => single("UPDATE t SET a = 1; DELETE FROM t", "postgres")).toThrow(/One statement/u);
    expect(() => single("UPDATE t SET a = 1 \\q", "postgres")).toThrow(/backslash/u);
    expect(notRead(single("UPDATE t SET a = 1", "sqlite"), "sqlite")).toContain("UPDATE");
  });
});

describe("functions with side effects", () => {
  it.each([
    "SELECT pg_switch_wal()",
    "SELECT pg_create_restore_point('x')",
    "SELECT * FROM pg_logical_slot_get_changes('s', NULL, NULL)",
    "SELECT pg_logical_emit_message(true, 'p', 'm')",
    'SELECT pg_catalog."pg_promote"()',
    "SELECT \"pg_catalog\".pg_backup_start/**/('x')",
    "SELECT pg_wal_replay_pause ()",
  ])("refuses %s", (sql) => {
    expect(refused(sql, "postgres")).toContain("function");
  });

  it("still reads the functions that only look", () => {
    expect(refused("SELECT pg_current_wal_lsn(), pg_is_in_recovery()", "postgres")).toBeUndefined();
  });
});

describe("the production pattern", () => {
  it.each(["acmeprod", "proddb", "myproduction", "app-prd", "live_db"])("matches %s", (name) => {
    expect(PRODUCTION.test(name)).toBe(true);
  });
  it.each(["delivery", "dev", "staging"])("leaves %s alone", (name) => {
    expect(PRODUCTION.test(name)).toBe(false);
  });
});
