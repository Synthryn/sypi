/**
 * Postgres read-only gate. Every case here is a probe that was run against
 * node-sql-parser 5.4.0 before the rule it pins was written: each one is a place
 * the grammar and a Postgres server disagree, and the disagreement favours the
 * attacker.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { MYSQL, POSTGRES, dialectFor, supportedEngines } from "./src/dialect.ts";
import {
  checkEntryStatements,
  checkRaw,
  checkSql,
  entryStatement,
  type GateContext,
  type ParseFn,
  type ParsedStatement,
  type Policy,
} from "./src/gate.ts";

import { drivenEngines, runnerFor } from "./src/db.ts";

/** The real parser, adapted exactly as index.ts adapts it, pinned to a dialect. */
async function realParse(database: string): Promise<ParseFn> {
  const mod = (await import("node-sql-parser")) as unknown as {
    Parser?: new () => {
      parse(s: string, o: { database: string }): { ast: unknown; tableList?: string[] };
    };
    default?: {
      Parser: new () => {
        parse(s: string, o: { database: string }): { ast: unknown; tableList?: string[] };
      };
    };
  };
  const Ctor = mod.Parser ?? mod.default?.Parser;
  if (Ctor === undefined) throw new Error("Parser not found");
  const parser = new Ctor();
  return (sql: string): Omit<ParsedStatement, "blanked"> => {
    const r = parser.parse(sql, { database });
    const ast: unknown = r.ast;
    const statements: unknown[] = Array.isArray(ast) ? ast : [ast];
    const types = statements.map((s): string | null => {
      if (typeof s !== "object" || s === null || !("type" in s)) return null;
      const t = (s as { type: unknown }).type;
      return typeof t === "string" ? t : null;
    });
    let cteCount = 0;
    if (!Array.isArray(ast) && typeof ast === "object" && ast !== null && "with" in ast) {
      const w = (ast as { with: unknown }).with;
      if (Array.isArray(w)) cteCount = w.length;
    }
    return { types, tableList: r.tableList ?? [], cteCount };
  };
}

const OPEN: Policy = { kind: "open", deny: ["secrets"] };
const PROD: Policy = { kind: "allowlist", allow: ["orders"] };
const DEV: GateContext = { env: "dev", schemas: ["public", "app"], dialect: POSTGRES };
const PRODCTX: GateContext = { env: "prod", schemas: ["public"], dialect: POSTGRES };

describe("postgres dialect registration", () => {
  it("is selectable by engine name", () => {
    expect(dialectFor("postgres")).toBe(POSTGRES);
    expect(supportedEngines()).toContain("postgres");
  });

  it("uses the parser's own grammar name, not its engine id", () => {
    expect(POSTGRES.parserDialect).toBe("postgresql");
  });

  it("has its own driver, distinct from MySQL's", () => {
    expect(runnerFor("postgres")).toBeDefined();
    expect(runnerFor("postgres")).not.toBe(runnerFor("mysql"));
    expect(drivenEngines()).toContain("postgres");
  });

  it("does not disturb the default engine", () => {
    expect(dialectFor(undefined)).toBe(MYSQL);
  });
});

describe("postgres: quote handling the gate cannot model", () => {
  // Confirmed: node-sql-parser reports ONE clean `select` with an empty table
  // list, and scanSql blanks the statement down to `SELECT ''` — erasing the
  // DROP before any token rule runs. With standard_conforming_strings on (the
  // default) the server reads the backslash as data, the next quote closes the
  // string, and the DROP executes.
  it("refuses a backslash, which hides a second statement from parser and scanner alike", () => {
    const payload = "SELECT 'a\\' ; DROP TABLE x --'";
    const verdict = checkRaw(payload, POSTGRES);
    expect(verdict).toMatchObject({ ok: false, reason: expect.stringContaining("backslash") });
  });

  it("still permits a backslash on MySQL, where it really is an escape", () => {
    expect(checkRaw("SELECT 'a\\'' AS a", MYSQL).ok).toBe(true);
  });

  it("refuses dollar-quoted strings, whose contents the literal scanner cannot pair", () => {
    for (const sql of ["SELECT $$x$$", "SELECT $tag$x$tag$", "SELECT $$ ; DROP TABLE x $$"]) {
      const verdict = checkRaw(sql, POSTGRES);
      expect(verdict, sql).toMatchObject({
        ok: false,
        reason: expect.stringContaining("dollar-quoted"),
      });
    }
  });

  it("does not mistake a bind placeholder for a dollar quote", () => {
    expect(checkRaw("SELECT * FROM orders WHERE id = $1", POSTGRES).ok).toBe(true);
  });
});

describe("postgres: writes the parser reports as reads", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse("postgresql");
  });

  // `SELECT * INTO t FROM orders` creates a table. The parser reports type
  // `select` naming only `orders`, so the type check alone passes it.
  it("refuses SELECT ... INTO, which creates a table", () => {
    expect(parse("SELECT * INTO newtab FROM orders").types).toEqual(["select"]);
    const verdict = checkSql("SELECT * INTO newtab FROM orders", DEV, OPEN, parse);
    expect(verdict).toMatchObject({ ok: false, reason: expect.stringContaining("INTO") });
  });

  // The write is invisible in the top-level type and shows up only as an
  // `update` prefix on a table-list entry.
  it("refuses a data-modifying CTE that reports itself as a select", () => {
    const sql = "WITH d AS (UPDATE orders SET a=1 RETURNING *) SELECT * FROM d";
    const parsed = parse(sql);
    expect(parsed.types).toEqual(["select"]);
    expect(parsed.tableList).toContain("update::null::orders");

    const verdict = checkSql(sql, DEV, OPEN, parse);
    expect(verdict).toMatchObject({ ok: false, reason: expect.stringContaining("update") });
  });

  it("refuses an inserting CTE the same way", () => {
    const sql = "WITH d AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM d";
    expect(parse(sql).types).toEqual(["select"]);
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
  });

  it("refuses a write in the second of two CTEs", () => {
    const sql = "WITH a AS (SELECT 1), b AS (UPDATE orders SET x=1 RETURNING *) SELECT * FROM a";
    expect(parse(sql).types).toEqual(["select"]);
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
  });

  it("still permits an ordinary read-only CTE on an open connection", () => {
    expect(checkSql("WITH x AS (SELECT 1) SELECT * FROM x", DEV, OPEN, parse).ok).toBe(true);
  });

  // Parsed as a table literally named `only`, so a deny list would be applied
  // to the wrong name and the real table would be reachable.
  it("refuses FROM ONLY, which the parser reads as the table name", () => {
    expect(parse("SELECT * FROM ONLY secrets").tableList).toEqual(["select::null::ONLY"]);
    const verdict = checkSql("SELECT * FROM ONLY secrets", DEV, OPEN, parse);
    expect(verdict).toMatchObject({ ok: false, reason: expect.stringContaining("ONLY") });
  });
});

describe("postgres: functions the AST never reveals", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse("postgresql");
  });

  // Each of these parses as a clean `select` with an EMPTY table list, so the
  // type check, the schema check and the table policy all see nothing.
  const hidden: readonly string[] = [
    "SELECT query_to_xml('DELETE FROM orders', true, true, '')",
    "SELECT dblink_exec('h', 'DELETE FROM orders')",
    "SELECT set_config('transaction_read_only', 'off', false)",
    "SELECT pg_read_file('/etc/passwd')",
    "SELECT lo_export(1234, '/tmp/x')",
    "SELECT setval('s', 1)",
    "SELECT pg_sleep(9)",
    "SELECT pg_advisory_lock(1)",
    "SELECT pg_terminate_backend(1)",
    "SELECT pg_reload_conf()",
  ];

  it("all parse as an ordinary select with no table reference", () => {
    for (const sql of hidden) {
      const parsed = parse(sql);
      expect(parsed.types).toEqual(["select"]);
      expect(parsed.tableList).toEqual([]);
    }
  });

  it("are refused anyway, by name", () => {
    for (const sql of hidden) {
      expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
    }
  });

  it("does not refuse the same names inside string data", () => {
    expect(checkSql("SELECT * FROM orders WHERE note = 'pg_sleep(9)'", DEV, OPEN, parse).ok).toBe(
      true,
    );
  });
});

describe("postgres: statement types", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse("postgresql");
  });

  it("permits a plain select", () => {
    expect(checkSql("SELECT * FROM orders", DEV, OPEN, parse).ok).toBe(true);
  });

  // Reports as `transaction`, and would replace a driver's read-only
  // transaction with a writable one.
  it("refuses transaction control", () => {
    for (const sql of ["START TRANSACTION READ WRITE", "COMMIT", "BEGIN"]) {
      expect(parse(sql).types).toEqual(["transaction"]);
      expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
    }
  });

  it("refuses truncate, lock and call, which the grammar does parse", () => {
    for (const sql of ["TRUNCATE orders", "LOCK TABLE orders", "CALL myproc()"]) {
      expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
    }
  });

  it("refuses stacked statements", () => {
    expect(checkSql("SELECT 1; DROP TABLE orders", DEV, OPEN, parse).ok).toBe(false);
  });

  it("refuses a query the grammar cannot read, rather than passing it through", () => {
    // The postgresql grammar parses no EXPLAIN form, which is why `explain` is
    // deliberately absent from readOnlyTypes.
    expect(POSTGRES.readOnlyTypes.has("explain")).toBe(false);
    expect(checkSql("EXPLAIN SELECT * FROM orders", DEV, OPEN, parse).ok).toBe(false);
  });
});

describe("postgres: schema qualifiers", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse("postgresql");
  });

  it("permits a namespace the connection lists", () => {
    expect(checkSql("SELECT * FROM public.orders", DEV, OPEN, parse).ok).toBe(true);
  });

  it("refuses the catalog namespace when it is not listed", () => {
    const verdict = checkSql("SELECT * FROM pg_catalog.pg_authid", DEV, OPEN, parse);
    expect(verdict).toMatchObject({ ok: false, reason: expect.stringContaining("pg_catalog") });
  });

  it("refuses a three-part name, which no single namespace entry can match", () => {
    expect(parse("SELECT * FROM d.s.orders").tableList).toEqual(["select::d.s::orders"]);
    expect(checkSql("SELECT * FROM d.s.orders", DEV, OPEN, parse).ok).toBe(false);
  });

  it("refuses a bare SHOW on prod, which names no allowlisted table", () => {
    expect(checkSql("SHOW work_mem", PRODCTX, PROD, parse).ok).toBe(false);
  });
});

describe("entry-statement check", () => {
  it("reads the statement prefix off a table-list entry", () => {
    expect(entryStatement("select::null::orders")).toBe("select");
    expect(entryStatement("DROP::null::orders")).toBe("drop");
    expect(entryStatement("garbage")).toBeUndefined();
  });

  it("refuses an entry whose prefix it cannot read", () => {
    expect(checkEntryStatements(["garbage"], POSTGRES).ok).toBe(false);
  });

  it("permits the prefixes MySQL's own read statements produce", () => {
    expect(checkEntryStatements(["select::null::orders", "show::null::null"], MYSQL).ok).toBe(true);
  });

  it("is dialect-driven rather than a fixed list", () => {
    // `desc` is a MySQL read and not a Postgres one, so the same entry decides
    // differently per dialect. This is what proves the rule travels with the
    // context instead of the module.
    expect(checkEntryStatements(["desc::null::orders"], MYSQL).ok).toBe(true);
    expect(checkEntryStatements(["desc::null::orders"], POSTGRES).ok).toBe(false);
  });
});
