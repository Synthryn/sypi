/**
 * jardopi-mysql tests.
 *
 * The gate suite is the point of this file. Each case below corresponds to a
 * real parser behaviour confirmed empirically against node-sql-parser 5.4.0
 * during design; several of them are bypasses that a plausible implementation
 * would have shipped. If one of these starts failing after a dependency bump,
 * the gate is broken — do not relax the test.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import type { Config } from "./config.ts";
import { policyFor, readConfig } from "./config.ts";
import type { CredentialStore } from "./credentials.ts";
import type { QueryResult, Runner } from "./db.ts";
import { clampRowLimit, clampTimeout } from "./db.ts";
import type { GateContext, ParseFn, ParsedStatement, Policy } from "./gate.ts";
import { checkRaw, checkSql, envOf, hostLooksProd, isAllowed, parseTableRef } from "./gate.ts";
import type { SelectListTheme } from "@earendil-works/pi-tui";
import jardopiMysql, {
  ADD,
  BACK,
  type ConnAction,
  connectionBoardRows,
  createConnectionBoard,
  createMysqlBoard,
  DONE,
  ENV_DEV,
  expandTilde,
  IMPORT,
  IMPORT_KV,
  IMPORT_XML,
  isPlainIdent,
  KEY_DIR,
  LOCK_ALL,
  LOCK_ONE,
  mainBoardRows,
  type MysqlAction,
  PROD_TABLES,
  quoteIdent,
  REMOVE,
  SET_PASSWORD,
  TABLES,
  TEST,
  UNLOCK,
} from "./index.ts";
import type { ImportedConnection } from "./import.ts";
import {
  mergeImport,
  parseJdbcText,
  parseJdbcUrl,
  parseWorkbenchXml,
  resolveKeyFile,
} from "./import.ts";

/** The real parser, adapted exactly as index.ts adapts it. Tests run against
 * the genuine article: a hand-rolled fake would test the fake, not the gate. */
async function realParse(): Promise<ParseFn> {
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
    const r = parser.parse(sql, { database: "mysql" });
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

const OPEN: Policy = { kind: "open", deny: [] };

/** Gate contexts for the suites below. `cdphp` is the connection's own schema. */
const DEV: GateContext = { env: "dev", schemas: ["cdphp"] };
const PRODCTX: GateContext = { env: "prod", schemas: ["cdphp"] };
const PROD: Policy = { kind: "allowlist", allow: ["orders", "order_items", "ref_*"] };

describe("gate: statement allowlist", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it.each([
    ["SELECT * FROM orders"],
    ["SHOW TABLES"],
    ["DESCRIBE orders"],
    ["DESC orders"],
    ["EXPLAIN SELECT * FROM orders"],
    ["WITH c AS (SELECT 1) SELECT * FROM c"],
    ["SELECT 1"],
  ])("allows read statement: %s", (sql) => {
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(true);
  });

  it.each([
    ["INSERT INTO orders VALUES (1)", "insert"],
    ["UPDATE orders SET x=1", "update"],
    ["DELETE FROM orders", "delete"],
    ["DROP TABLE orders", "drop"],
    ["CREATE TABLE t (id int)", "create"],
    ["ALTER TABLE orders ADD x int", "alter"],
    ["TRUNCATE TABLE orders", "truncate"],
    ["SET sql_safe_updates=0", "set"],
    ["CALL some_proc()", "call"],
  ])("refuses write statement: %s", (sql) => {
    const v = checkSql(sql, DEV, OPEN, parse);
    expect(v.ok).toBe(false);
  });
});

describe("gate: confirmed parser bypasses", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  // node-sql-parser reports this as a single clean `select` with an EMPTY table
  // list; MySQL executes the DROP. Only the raw-text check catches it.
  it("refuses a version comment hiding a DROP (parser sees a clean SELECT)", () => {
    const sql = "SELECT 1 /*!32302 ; DROP TABLE x */";
    expect(parse(sql).types).toEqual(["select"]);
    const v = checkSql(sql, DEV, OPEN, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/version comment/i);
  });

  it("refuses a bare version comment (parser yields ZERO statements, so every() would pass vacuously)", () => {
    const sql = "/*!32302 DROP TABLE x */";
    expect(parse(sql).types).toEqual([]);
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
  });

  it("refuses lowercase version comments too", () => {
    expect(checkSql("select 1 /*!DROP TABLE x*/", DEV, OPEN, parse).ok).toBe(false);
  });

  it("refuses stacked statements by AST statement count", () => {
    const v = checkSql("SELECT 1; DROP TABLE x", DEV, OPEN, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/one statement/i);
  });

  // These are also stacked, but the comment ban fires first. Both refusals are
  // correct; assert only that they are refused, not which layer caught them.
  it.each([
    ["SELECT 1 -- c\n; DROP TABLE x"],
    ["SELECT 1 # c\n; DROP TABLE x"],
    ["SELECT 1 /* c */; DROP TABLE x"],
  ])("refuses comment-bearing stacked statements: %s", (sql) => {
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
  });

  // The AST reports these as an ordinary `select`; only the raw check sees them.
  it.each([
    ["SELECT * FROM orders INTO OUTFILE '/tmp/x'", /outfile/i],
    ["SELECT * FROM orders INTO DUMPFILE '/tmp/x'", /dumpfile/i],
    ["SELECT * FROM orders FOR UPDATE", /for update/i],
    ["SELECT * FROM orders LOCK IN SHARE MODE", /lock/i],
  ])("refuses %s (AST alone would allow it)", (sql, reason) => {
    expect(parse(sql).types).toEqual(["select"]);
    const v = checkSql(sql, DEV, OPEN, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(reason);
  });

  it("refuses unparseable input rather than passing it through", () => {
    const v = checkSql("not sql at all !!!", DEV, OPEN, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/could not parse/i);
  });

  it.each([[""], ["   "], ["-- just a comment"], [";"]])("refuses empty-ish input: %j", (sql) => {
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
  });
});

describe("gate: prod table allowlist", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it("allows an allowlisted table", () => {
    expect(checkSql("SELECT * FROM orders", PRODCTX, PROD, parse).ok).toBe(true);
  });

  it("allows a glob match", () => {
    expect(checkSql("SELECT * FROM ref_states", PRODCTX, PROD, parse).ok).toBe(true);
  });

  it("refuses a non-allowlisted table", () => {
    const v = checkSql("SELECT * FROM patients", PRODCTX, PROD, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/not in the prod allowlist/);
  });

  it("refuses a non-allowlisted table reached via JOIN", () => {
    const v = checkSql(
      "SELECT * FROM orders o JOIN patients p ON p.id=o.pid",
      PRODCTX,
      PROD,
      parse,
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/patients/);
  });

  // The case a regex table-extractor would miss. This is why the parser is a dep.
  it("refuses a non-allowlisted table hidden in a SUBQUERY", () => {
    const v = checkSql(
      "SELECT * FROM orders WHERE id IN (SELECT id FROM patients)",
      PRODCTX,
      PROD,
      parse,
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/patients/);
  });

  it("refuses a non-allowlisted table hidden in a derived table", () => {
    const v = checkSql("SELECT * FROM (SELECT id FROM patients) t", PRODCTX, PROD, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/patients/);
  });

  it("refuses a non-allowlisted table reached via UNION", () => {
    const v = checkSql("SELECT id FROM orders UNION SELECT id FROM patients", PRODCTX, PROD, parse);
    expect(v.ok).toBe(false);
  });

  /**
   * The bypass that drove the "no CTEs on prod" rule. These two produce
   * byte-identical parser output:
   *   WITH patients AS (SELECT * FROM patients) SELECT * FROM patients   reads the real table
   *   WITH patients AS (SELECT 1)              SELECT * FROM patients   does not
   * so subtracting CTE names from the table list — the obvious fix for CTE
   * aliases — would allow the first. Refusing CTEs outright is the only safe
   * option available from this parser's output.
   */
  it("refuses CTEs on prod (a CTE name is indistinguishable from a real table)", () => {
    const shadowing = "WITH patients AS (SELECT * FROM patients) SELECT * FROM patients";
    const harmless = "WITH patients AS (SELECT 1) SELECT * FROM patients";
    expect(parse(shadowing).tableList).toEqual(parse(harmless).tableList);
    for (const sql of [shadowing, harmless]) {
      const v = checkSql(sql, PRODCTX, PROD, parse);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.reason).toMatch(/CTE/i);
    }
  });

  it("refuses SHOW/DESCRIBE on prod (no table info to check)", () => {
    for (const sql of ["SHOW TABLES", "DESCRIBE orders"]) {
      const v = checkSql(sql, PRODCTX, PROD, parse);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.reason).toMatch(/op:'schema'/);
    }
  });

  it("refuses a tableless SELECT on prod", () => {
    expect(checkSql("SELECT 1", PRODCTX, PROD, parse).ok).toBe(false);
  });

  it("refuses information_schema: allowlisting the table name alone cannot reach it", () => {
    expect(checkSql("SELECT * FROM information_schema.tables", PRODCTX, PROD, parse).ok).toBe(
      false,
    );
    // The schema check refuses it before the table allowlist is consulted, so
    // `allow: ["tables"]` is NOT sufficient. Reaching it also requires widening
    // the connection's schemas — deliberate friction, in both places.
    const tableAllowed: Policy = { kind: "allowlist", allow: ["tables"] };
    const v = checkSql("SELECT * FROM information_schema.tables", PRODCTX, tableAllowed, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/schema 'information_schema' is not permitted/);

    const bothWidened: GateContext = { env: "prod", schemas: ["cdphp", "information_schema"] };
    expect(
      checkSql("SELECT * FROM information_schema.tables", bothWidened, tableAllowed, parse).ok,
    ).toBe(true);
  });

  it("refuses everything when the allowlist is empty", () => {
    expect(
      checkSql("SELECT * FROM orders", PRODCTX, { kind: "allowlist", allow: [] }, parse).ok,
    ).toBe(false);
  });

  it("allows CTEs on dev (no allowlist there)", () => {
    expect(
      checkSql("WITH c AS (SELECT * FROM patients) SELECT * FROM c", DEV, OPEN, parse).ok,
    ).toBe(true);
  });
});

/**
 * Schema-qualified references are how these queries are normally written
 * (`SELECT * FROM orgtable.table WHERE x = 'x'`), which makes the database
 * qualifier load-bearing rather than incidental: checking only the table name
 * would let an allowlisted `orders` reach ANY database's `orders` on the host.
 */
describe("gate: schema qualifier", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it("allows an unqualified reference (resolves to the connection's schema)", () => {
    expect(checkSql("SELECT * FROM orders WHERE x = 'x'", DEV, OPEN, parse).ok).toBe(true);
  });

  it("allows a reference qualified with the connection's own schema", () => {
    expect(checkSql("SELECT * FROM cdphp.orders WHERE x = 'x'", DEV, OPEN, parse).ok).toBe(true);
  });

  it("refuses another org's schema even when the table name is allowlisted", () => {
    const v = checkSql("SELECT * FROM otherorg.orders", PRODCTX, PROD, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/schema 'otherorg' is not permitted/);
  });

  it("refuses mysql.user on an otherwise-open dev connection", () => {
    const v = checkSql("SELECT * FROM mysql.user", DEV, OPEN, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/schema 'mysql' is not permitted/);
  });

  it("refuses a cross-schema JOIN", () => {
    const v = checkSql(
      "SELECT * FROM cdphp.orders o JOIN otherorg.orders p ON p.id=o.id",
      DEV,
      OPEN,
      parse,
    );
    expect(v.ok).toBe(false);
  });

  it("refuses a cross-schema subquery", () => {
    expect(
      checkSql("SELECT * FROM orders WHERE id IN (SELECT id FROM mysql.user)", DEV, OPEN, parse).ok,
    ).toBe(false);
  });

  it("permits a schema explicitly configured as an extra", () => {
    const widened: GateContext = { env: "dev", schemas: ["cdphp", "shared_ref"] };
    expect(checkSql("SELECT * FROM shared_ref.codes", widened, OPEN, parse).ok).toBe(true);
  });

  it("matches schema names case-insensitively (case sensitivity is filesystem-dependent)", () => {
    expect(checkSql("SELECT * FROM CDPHP.orders", DEV, OPEN, parse).ok).toBe(true);
  });
});

/**
 * Functions that read files or stall the server. Each parses as an ordinary
 * SELECT — `SELECT LOAD_FILE('/etc/passwd') FROM orders` even reports an
 * allowlisted table — so only the raw-text denylist catches them.
 */
/**
 * Comment-separator evasion. Found by adversarial review AFTER the first
 * implementation shipped green: `\s` never matches a comment, but MySQL treats
 * a comment as a token separator, so `INTO/**\/OUTFILE` reaches the server as
 * `INTO OUTFILE` while node-sql-parser drops the clause and reports a clean
 * `select` against an allowlisted table. Every whitespace-based rule was
 * evadable this way at once — hence the blanket comment ban rather than ten
 * patched patterns.
 *
 * Every string below was verified to PASS the pre-fix gate. They must all be
 * refused. Do not relax this suite.
 */
describe("gate: comment-separator evasion (regression)", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it.each([
    ["SELECT * FROM orders INTO/**/OUTFILE '/tmp/x'"],
    ["SELECT * FROM orders INTO#c\nOUTFILE '/tmp/x'"],
    ["SELECT * FROM orders INTO-- c\nOUTFILE '/tmp/x'"],
    ["SELECT * FROM orders INTO/*x*/DUMPFILE '/tmp/x'"],
    ["SELECT * FROM orders FOR/**/UPDATE"],
    ["SELECT * FROM orders LOCK/**/IN/**/SHARE/**/MODE"],
    ["SELECT load_file/**/('/etc/passwd')"],
    ["SELECT sleep/**/(10)"],
    ["SELECT benchmark/**/(99999999,md5('a'))"],
    ["SELECT get_lock/**/('a',10)"],
  ])("refuses %s", (sql) => {
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(false);
  });

  it("refuses the PHI-exfiltration form on prod against an allowlisted table", () => {
    // The worst case: parses as a clean `select` on an allowlisted table.
    const sql = "SELECT * FROM orders INTO/**/OUTFILE '/tmp/phi.csv'";
    expect(parse(sql).types).toEqual(["select"]);
    expect(parse(sql).tableList).toEqual(["select::null::orders"]);
    expect(checkSql(sql, PRODCTX, PROD, parse).ok).toBe(false);
  });

  it.each([["SELECT 1 /* plain */"], ["SELECT 1 -- trailing"], ["SELECT 1 # trailing"]])(
    "refuses ordinary comments too: %s",
    (sql) => {
      const v = checkSql(sql, DEV, OPEN, parse);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.reason).toMatch(/comment/i);
    },
  );

  it("refuses an unterminated string literal (we cannot tell where code ends)", () => {
    expect(checkSql("SELECT * FROM orders WHERE x = 'unterminated", DEV, OPEN, parse).ok).toBe(
      false,
    );
  });
});

/**
 * The flip side of the raw-text rules: they describe SQL syntax, so they must
 * not fire on string DATA that merely contains the same words.
 */
describe("gate: string literals are not scanned for keywords", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it.each([
    ["SELECT * FROM orders WHERE note = 'sleep(1)'"],
    ["SELECT * FROM orders WHERE note = 'INTO OUTFILE'"],
    ["SELECT * FROM orders WHERE note = 'load_file(/etc/passwd)'"],
    ["SELECT * FROM orders WHERE note = 'a -- b'"],
    ["SELECT * FROM orders WHERE note = 'issue #42'"],
    ["SELECT * FROM orders WHERE note = 'a /* b */ c'"],
    ["SELECT * FROM orders WHERE x = 'a;DROP TABLE y'"],
  ])("allows: %s", (sql) => {
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(true);
  });

  it("handles doubled quotes inside a literal", () => {
    expect(checkSql("SELECT * FROM orders WHERE note = 'it''s fine'", DEV, OPEN, parse).ok).toBe(
      true,
    );
  });

  it("handles backslash-escaped quotes inside a literal", () => {
    expect(checkSql("SELECT * FROM orders WHERE note = 'it\\'s fine'", DEV, OPEN, parse).ok).toBe(
      true,
    );
  });
});

/** SHOW carries its schema qualifier only in the text: tableList is empty even
 * for `SHOW CREATE TABLE otherorg.patients`, so checkSchemas cannot see it. */
describe("gate: SHOW schema qualifier (regression)", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it("confirms the parser hides the qualifier (why the text check exists)", () => {
    expect(parse("SHOW CREATE TABLE mysql.user").tableList).toEqual([]);
  });

  it.each([
    ["SHOW CREATE TABLE mysql.user"],
    ["SHOW COLUMNS FROM mysql.user"],
    ["SHOW INDEX FROM mysql.user"],
    ["SHOW CREATE TABLE otherorg.patients"],
  ])("refuses %s on an open dev connection", (sql) => {
    const v = checkSql(sql, DEV, OPEN, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/is not permitted/);
  });

  it("still allows unqualified and own-schema SHOW", () => {
    expect(checkSql("SHOW TABLES", DEV, OPEN, parse).ok).toBe(true);
    expect(checkSql("SHOW COLUMNS FROM cdphp.orders", DEV, OPEN, parse).ok).toBe(true);
  });
});

describe("gate: dangerous functions", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it("refuses LOAD_FILE even against an allowlisted table on prod", () => {
    expect(parse("SELECT LOAD_FILE('/etc/passwd') FROM orders").types).toEqual(["select"]);
    const v = checkSql("SELECT LOAD_FILE('/etc/passwd') FROM orders", PRODCTX, PROD, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/LOAD_FILE/);
  });

  it.each([
    ["SELECT BENCHMARK(100000000, MD5('x')) FROM orders", /BENCHMARK/],
    ["SELECT SLEEP(9999) FROM orders", /SLEEP/],
    ["SELECT GET_LOCK('x',10) FROM orders", /lock/i],
  ])("refuses %s", (sql, reason) => {
    const v = checkSql(sql, DEV, OPEN, parse);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(reason);
  });

  it("does not false-positive on a column merely named like a function", () => {
    expect(checkSql("SELECT sleep_minutes FROM orders", DEV, OPEN, parse).ok).toBe(true);
  });
});

describe("gate: representative real-world queries", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it.each([
    ["SELECT * FROM cdphp.orders WHERE x = 'x'"],
    ["SELECT * FROM orders o JOIN order_items i ON i.oid = o.id WHERE o.status = 'open'"],
    ["SELECT o.id, COUNT(*) FROM cdphp.orders o GROUP BY o.id HAVING COUNT(*) > 1"],
    ["SELECT * FROM cdphp.orders WHERE created_at > '2026-01-01' ORDER BY id DESC LIMIT 10"],
    ["SELECT * FROM orders WHERE id IN (SELECT oid FROM order_items)"],
  ])("allows: %s", (sql) => {
    expect(checkSql(sql, DEV, OPEN, parse).ok).toBe(true);
  });
});

describe("gate: dev/test deny list", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it("refuses a denied table", () => {
    const policy: Policy = { kind: "open", deny: ["patients_import_staging"] };
    const v = checkSql("SELECT * FROM patients_import_staging", DEV, policy, parse);
    expect(v.ok).toBe(false);
  });

  it("refuses a denied table reached via subquery", () => {
    const policy: Policy = { kind: "open", deny: ["secret_*"] };
    expect(
      checkSql("SELECT * FROM orders WHERE id IN (SELECT id FROM secret_x)", DEV, policy, parse).ok,
    ).toBe(false);
  });

  it("allows SHOW TABLES with a deny list configured", () => {
    const policy: Policy = { kind: "open", deny: ["patients"] };
    expect(checkSql("SHOW TABLES", DEV, policy, parse).ok).toBe(true);
  });
});

describe("gate: helpers", () => {
  it("maps prefixes to environments, case-sensitively", () => {
    expect(envOf("dev-cdphp")).toBe("dev");
    expect(envOf("test-cdphp")).toBe("test");
    expect(envOf("prod-cdphp")).toBe("prod");
    expect(envOf("Dev-cdphp")).toBeUndefined();
    expect(envOf("staging-cdphp")).toBeUndefined();
    expect(envOf("cdphp")).toBeUndefined();
    expect(envOf("")).toBeUndefined();
  });

  it("flags production-looking hosts", () => {
    expect(hostLooksProd("prod-db-1.aws.com")).toBe(true);
    expect(hostLooksProd("cdphp-prd.aws.com")).toBe(true);
    expect(hostLooksProd("live-db.aws.com")).toBe(true);
    expect(hostLooksProd("cdphp-dev.aws.com")).toBe(false);
  });

  it("classifies table refs, distinguishing 'no table' from 'could not parse'", () => {
    expect(parseTableRef("select::null::orders")).toEqual({
      kind: "ref",
      db: null,
      table: "orders",
    });
    expect(parseTableRef("select::information_schema::tables")).toEqual({
      kind: "ref",
      db: "information_schema",
      table: "tables",
    });
    // `SHOW TABLES` genuinely names no table — safe to skip.
    expect(parseTableRef("show::null::null")).toEqual({ kind: "none" });
    // Garbage is NOT "no table". Conflating the two is how a check fails open.
    expect(parseTableRef("garbage")).toEqual({ kind: "unparseable" });
    // A table name may contain "::" (`SELECT * FROM \`a::b\``); only the first
    // two delimiters are structural, so a plain split() would mis-handle it.
    expect(parseTableRef("select::null::a::b")).toEqual({ kind: "ref", db: null, table: "a::b" });
  });

  it("matches globs case-insensitively", () => {
    expect(isAllowed("ref_states", ["ref_*"])).toBe(true);
    expect(isAllowed("REF_STATES", ["ref_*"])).toBe(true);
    expect(isAllowed("patients", ["ref_*"])).toBe(false);
    // A glob must not leak into a regex metacharacter match.
    expect(isAllowed("refXstates", ["ref.states"])).toBe(false);
  });

  it("caps row limits and timeouts", () => {
    expect(clampRowLimit(undefined)).toBe(1000);
    expect(clampRowLimit(50)).toBe(50);
    expect(clampRowLimit(999_999)).toBe(10_000);
    expect(clampRowLimit(-1)).toBe(1000);
    expect(clampTimeout(undefined)).toBe(30_000);
    expect(clampTimeout(999_999_999)).toBe(120_000);
  });

  it("quotes identifiers and rejects non-plain ones", () => {
    expect(quoteIdent("orders")).toBe("`orders`");
    expect(quoteIdent("we`ird")).toBe("`we``ird`");
    expect(isPlainIdent("orders")).toBe(true);
    expect(isPlainIdent("orders; DROP TABLE x")).toBe(false);
    expect(isPlainIdent("a`b")).toBe(false);
  });

  it("checkRaw refuses oversized input", () => {
    expect(checkRaw(`SELECT ${"a".repeat(200_000)}`).ok).toBe(false);
  });
});

describe("config", () => {
  let home: string;
  let prev: string | undefined;

  beforeEach(() => {
    prev = process.env["PI_CODING_AGENT_DIR"];
    home = mkdtempSync(join(tmpdir(), "jardopi-mysql-"));
    process.env["PI_CODING_AGENT_DIR"] = home;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = prev;
    rmSync(home, { recursive: true, force: true });
  });

  it("treats a missing config as empty", () => {
    expect(readConfig()).toEqual({});
  });

  it("throws on malformed JSON rather than degrading to permissive", () => {
    mkdirSync(join(home, "jardopi"), { recursive: true });
    writeFileSync(join(home, "jardopi", "mysql.json"), "{not json");
    expect(() => readConfig()).toThrow(/not valid JSON/);
  });

  it("resolves the prod allowlist with overrides", () => {
    const config: Config = {
      prod: {
        tables: ["orders", "audit_log"],
        overrides: { "prod-cdphp": { add: ["extra"] }, "prod-globex": { remove: ["audit_log"] } },
      },
    };
    expect(policyFor(config, "prod-cdphp", "prod")).toEqual({
      kind: "allowlist",
      allow: ["orders", "audit_log", "extra"],
    });
    expect(policyFor(config, "prod-globex", "prod")).toEqual({
      kind: "allowlist",
      allow: ["orders"],
    });
    expect(policyFor(config, "prod-other", "prod")).toEqual({
      kind: "allowlist",
      allow: ["orders", "audit_log"],
    });
  });

  it("defaults dev/test to open with no config", () => {
    expect(policyFor({}, "dev-x", "dev")).toEqual({ kind: "open", deny: [] });
  });
});

// --- extension-level -------------------------------------------------------

function fakeStore(
  seed: Record<string, string> = {},
): CredentialStore & { readonly data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    get: (_s, a): Promise<string | undefined> => Promise.resolve(data.get(a)),
    set: (_s, a, v): Promise<void> => {
      data.set(a, v);
      return Promise.resolve();
    },
    delete: (_s, a): Promise<boolean> => Promise.resolve(data.delete(a)),
  };
}

const emptyResult: QueryResult = { rows: [], fields: [], ms: 1 };

/** Write a config into the harness's temp PI_CODING_AGENT_DIR. */
function seedConfig(config: Config): void {
  const dir = join(process.env["PI_CODING_AGENT_DIR"] ?? "", "jardopi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mysql.json"), JSON.stringify(config));
}

/** Path of the config the harness is currently pointed at. */
function seededPath(): string {
  return join(process.env["PI_CODING_AGENT_DIR"] ?? "", "jardopi", "mysql.json");
}

/**
 * createHarness() creates its own temp dir and points PI_CODING_AGENT_DIR at
 * it, so the config must be seeded AFTER it is constructed.
 */
function setup(
  options: {
    config?: Config;
    store?: CredentialStore;
    runner?: Runner;
    now?: () => number;
  } = {},
): ReturnType<typeof createHarness> & { readonly ran: string[] } {
  const h = createHarness();
  const ran: string[] = [];
  const runner: Runner =
    options.runner ??
    ((_c, _p, sql): Promise<QueryResult> => {
      ran.push(sql);
      return Promise.resolve(emptyResult);
    });
  if (options.config !== undefined) seedConfig(options.config);
  h.load((pi) =>
    jardopiMysql(pi, { store: options.store ?? fakeStore(), runner, now: options.now }),
  );
  return Object.assign(h, { ran });
}

/**
 * Walk the real /mysql board to unlock a prod connection, exactly as a human
 * would: main board → drill into the connection → Unlock → confirm → back out.
 *
 * Each `queueCustom` supplies the typed action the next board resolves to; the
 * confirm is a real native modal (the second gate), still queued separately.
 */
async function unlockViaMenu(
  h: ReturnType<typeof setup>,
  name: string,
  opts: { confirm?: boolean } = {},
): Promise<void> {
  h.queueCustom({ kind: "connection", name } satisfies MysqlAction);
  h.queueCustom({ kind: "unlock" } satisfies ConnAction);
  h.queueConfirm(opts.confirm ?? true);
  h.queueCustom({ kind: "back" } satisfies ConnAction);
  h.queueCustom({ kind: "done" } satisfies MysqlAction);
  await h.runCommand("mysql", "");
}

/**
 * Walk the board to the per-connection "Lock now" action for `name`: main board
 * → drill in → Lock now → back out. No confirm modal — locking is not gated.
 */
async function lockOneViaMenu(h: ReturnType<typeof setup>, name: string): Promise<void> {
  h.queueCustom({ kind: "connection", name } satisfies MysqlAction);
  h.queueCustom({ kind: "lock" } satisfies ConnAction);
  h.queueCustom({ kind: "back" } satisfies ConnAction);
  h.queueCustom({ kind: "done" } satisfies MysqlAction);
  await h.runCommand("mysql", "");
}

describe("tool surface", () => {
  const config: Config = {
    connections: {
      "dev-cdphp": { host: "cdphp-dev.aws.com", port: 3306, user: "u", schema: "cdphp" },
      "prod-cdphp": { host: "cdphp-prod.aws.com", port: 3306, user: "u", schema: "cdphp" },
    },
    prod: { tables: ["orders"] },
  };

  it("hides prod connections while locked, and lists dev", async () => {
    const h = setup({ config, store: fakeStore({ "dev-cdphp": "pw", "prod-cdphp": "pw" }) });
    const r = await h.callTool("mysql", { op: "connections" });
    const text = r.content?.[0]?.text ?? "";
    expect(text).toContain("dev-cdphp");
    expect(text).not.toContain("prod-cdphp");
  });

  it("refuses a prod query while locked", async () => {
    const h = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "prod-cdphp",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/locked/i);
  });

  it("refuses an unprefixed connection even if configured by hand", async () => {
    const h = setup({
      config: { connections: { cdphp: { host: "h", port: 3306, user: "u", schema: "s" } } },
      store: fakeStore({ cdphp: "pw" }),
    });
    const r = await h.callTool("mysql", { op: "query", conn: "cdphp", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/no recognised environment prefix/);
  });

  it("refuses a dev connection pointing at a prod-looking host", async () => {
    const h = setup({
      config: {
        connections: { "dev-x": { host: "prod-db-1.aws.com", port: 3306, user: "u", schema: "s" } },
      },
      store: fakeStore({ "dev-x": "pw" }),
    });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-x", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/looks like production/);
  });

  it("runs a permitted dev query", async () => {
    const h = setup({ config, store: fakeStore({ "dev-cdphp": "pw" }) });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-cdphp",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeUndefined();
    expect(h.ran).toEqual(["SELECT * FROM orders"]);
  });

  it("never reaches the runner when the gate refuses", async () => {
    const h = setup({ config, store: fakeStore({ "dev-cdphp": "pw" }) });
    await h.callTool("mysql", { op: "query", conn: "dev-cdphp", sql: "DROP TABLE orders" });
    expect(h.ran).toEqual([]);
  });

  it("reports a missing password distinctly", async () => {
    const h = setup({ config, store: fakeStore() });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-cdphp", sql: "SELECT 1" });
    expect(r.content?.[0]?.text).toMatch(/no stored password/);
  });

  it("schema op validates the table against the prod allowlist directly", async () => {
    const h = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    await unlockViaMenu(h, "prod-cdphp");
    const bad = await h.callTool("mysql", { op: "schema", conn: "prod-cdphp", table: "patients" });
    expect(bad.isError).toBe(true);
    const good = await h.callTool("mysql", { op: "schema", conn: "prod-cdphp", table: "orders" });
    expect(good.isError).toBeUndefined();
    expect(h.ran).toContain("DESCRIBE `orders`");
  });

  it("schema op on prod reports the allowlist rather than enumerating every table", async () => {
    const h = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    await unlockViaMenu(h, "prod-cdphp");
    const r = await h.callTool("mysql", { op: "schema", conn: "prod-cdphp" });
    expect(r.content?.[0]?.text).toContain("allowlistedTables");
    // SHOW TABLES would leak the names of non-allowlisted (PHI) tables.
    expect(h.ran).toEqual([]);
  });

  it("schema op on dev lists tables normally", async () => {
    const h = setup({ config, store: fakeStore({ "dev-cdphp": "pw" }) });
    await h.callTool("mysql", { op: "schema", conn: "dev-cdphp" });
    expect(h.ran).toEqual(["SHOW TABLES"]);
  });

  it("schema op refuses an injection-shaped table name", async () => {
    const h = setup({ config, store: fakeStore({ "dev-cdphp": "pw" }) });
    const r = await h.callTool("mysql", {
      op: "schema",
      conn: "dev-cdphp",
      table: "orders`; DROP TABLE x; --",
    });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
  });

  it("refuses everything when the config is malformed", async () => {
    const h = setup({ config, store: fakeStore({ "dev-cdphp": "pw" }) });
    writeFileSync(seededPath(), "{broken");
    const r = await h.callTool("mysql", { op: "query", conn: "dev-cdphp", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
  });
});

describe("prod unlock (human-only, via the /mysql picker)", () => {
  const config: Config = {
    connections: {
      "prod-cdphp": { host: "cdphp-prod.aws.com", port: 3306, user: "u", schema: "cdphp" },
    },
    prod: { tables: ["orders"] },
  };

  it("grants access after confirmation, and the query then runs", async () => {
    const h = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    await unlockViaMenu(h, "prod-cdphp");
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "prod-cdphp",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeUndefined();
  });

  it("grants nothing when the human declines the confirm", async () => {
    const h = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    await unlockViaMenu(h, "prod-cdphp", { confirm: false });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "prod-cdphp",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBe(true);
  });

  it("refuses to unlock when no tables are allowlisted (every query would fail anyway)", async () => {
    const h = setup({
      config: { ...config, prod: { tables: [] } },
      store: fakeStore({ "prod-cdphp": "pw" }),
    });
    await unlockViaMenu(h, "prod-cdphp");
    expect(h.notifications.some((n) => /no allowlisted tables/.test(n.message))).toBe(true);
  });

  it("expires the grant after the TTL", async () => {
    let clock = 1_000_000;
    const h = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }), now: () => clock });
    await unlockViaMenu(h, "prod-cdphp");
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-cdphp", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBeUndefined();
    clock += 31 * 60 * 1000;
    const after = await h.callTool("mysql", {
      op: "query",
      conn: "prod-cdphp",
      sql: "SELECT * FROM orders",
    });
    expect(after.isError).toBe(true);
    expect(after.content?.[0]?.text).toMatch(/locked/i);
  });

  it("'Lock all prod' revokes immediately", async () => {
    const h = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    await unlockViaMenu(h, "prod-cdphp");
    // LOCK_ALL only appears on the board while a grant is live.
    h.queueCustom({ kind: "lockAll" } satisfies MysqlAction);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-cdphp", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
  });

  it("a grant covers only the connection that was unlocked", async () => {
    const two: Config = {
      connections: {
        "prod-cdphp": { host: "a-prod", port: 3306, user: "u", schema: "s" },
        "prod-globex": { host: "b-prod", port: 3306, user: "u", schema: "s" },
      },
      prod: { tables: ["orders"] },
    };
    const h = setup({ config: two, store: fakeStore({ "prod-cdphp": "pw", "prod-globex": "pw" }) });
    await unlockViaMenu(h, "prod-cdphp");
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-globex", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
  });

  it("'Lock now' revokes only the target grant, leaving other unlocked connections live", async () => {
    const two: Config = {
      connections: {
        "prod-cdphp": { host: "a-prod", port: 3306, user: "u", schema: "s" },
        "prod-globex": { host: "b-prod", port: 3306, user: "u", schema: "s" },
      },
      prod: { tables: ["orders"] },
    };
    const h = setup({ config: two, store: fakeStore({ "prod-cdphp": "pw", "prod-globex": "pw" }) });
    await unlockViaMenu(h, "prod-cdphp");
    await unlockViaMenu(h, "prod-globex");

    // Lock ONLY prod-cdphp.
    await lockOneViaMenu(h, "prod-cdphp");

    // The target is now locked.
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-cdphp", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
    // The other connection's grant must survive: "Lock now" is not "Lock all".
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-globex", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBeUndefined();
  });

  it("does not survive a new session", async () => {
    const h1 = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    await unlockViaMenu(h1, "prod-cdphp");
    const h2 = setup({ config, store: fakeStore({ "prod-cdphp": "pw" }) });
    expect(
      (await h2.callTool("mysql", { op: "query", conn: "prod-cdphp", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
  });
});

/** Drive the add wizard: main board → Add → env (native select) → the five
 * inputs. `addFlow` stays native `ctx.ui.input`/`ctx.ui.select` per T-113. */
function queueAdd(
  h: ReturnType<typeof setup>,
  fields: {
    org: string;
    host: string;
    port: string;
    user: string;
    schema: string;
    password: string;
  },
): void {
  h.queueCustom({ kind: "add" } satisfies MysqlAction);
  h.queueSelect(ENV_DEV);
  h.queueInput(fields.org);
  h.queueInput(fields.host);
  h.queueInput(fields.port);
  h.queueInput(fields.user);
  h.queueInput(fields.schema);
  h.queueInput(fields.password);
  h.queueConfirm(true); // save?
  h.queueConfirm(false); // test it now?
  h.queueCustom({ kind: "done" } satisfies MysqlAction);
}

describe("/mysql add wizard", () => {
  const fields = {
    org: "cdphp",
    host: "cdphp-dev.aws.com",
    port: "3306",
    user: "readonly",
    schema: "cdphp",
    password: "hunter2",
  };

  it("composes the name from the chosen env, so the prefix cannot be typo'd", async () => {
    const store = fakeStore();
    const h = setup({ store });
    queueAdd(h, fields);
    await h.runCommand("mysql", "");
    // The user typed "cdphp"; the env button supplied "dev-".
    expect(Object.keys(JSON.parse(readFileSync(seededPath(), "utf8")).connections)).toEqual([
      "dev-cdphp",
    ]);
  });

  it("stores the password in the credential store, never in the config file", async () => {
    const store = fakeStore();
    const h = setup({ store });
    queueAdd(h, fields);
    await h.runCommand("mysql", "");

    expect(store.data.get("dev-cdphp")).toBe("hunter2");
    const raw = readFileSync(seededPath(), "utf8");
    expect(raw).not.toContain("hunter2");
    expect(JSON.parse(raw)).toMatchObject({
      connections: {
        "dev-cdphp": { host: "cdphp-dev.aws.com", port: 3306, user: "readonly", schema: "cdphp" },
      },
    });
  });

  it("saves nothing when the final confirm is declined", async () => {
    const store = fakeStore();
    const h = setup({ store });
    h.queueCustom({ kind: "add" } satisfies MysqlAction);
    h.queueSelect(ENV_DEV);
    for (const v of [
      fields.org,
      fields.host,
      fields.port,
      fields.user,
      fields.schema,
      fields.password,
    ]) {
      h.queueInput(v);
    }
    h.queueConfirm(false); // save? -> no
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(store.data.size).toBe(0);
  });

  it("warns before saving a dev connection that points at a prod-looking host", async () => {
    const store = fakeStore();
    const h = setup({ store });
    h.queueCustom({ kind: "add" } satisfies MysqlAction);
    h.queueSelect(ENV_DEV);
    for (const v of ["cdphp", "cdphp-prod.aws.com", "3306", "u", "cdphp", "pw"]) h.queueInput(v);
    h.queueConfirm(false); // "Host looks like production ... save anyway?" -> no
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(store.data.size).toBe(0);
  });
});

describe("/mysql without a UI", () => {
  it("lists connections read-only and mutates nothing", async () => {
    const h = setup({
      config: {
        connections: { "dev-cdphp": { host: "h", port: 3306, user: "u", schema: "cdphp" } },
      },
    });
    h.hasUI = false;
    await h.runCommand("mysql", "");
    expect(h.notifications.at(-1)?.message).toContain("dev-cdphp");
  });
});

// --- Convention-A board (T-113) --------------------------------------------
//
// The command's board is a UX reshape only; these tests pin the row shape and
// the action dispatch, while every gate/allowlist/grant test above is unchanged
// (the security surface was not touched).

/** Identity theme so a SelectList renders without an initialized Theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

describe("/mysql board rows (T-113)", () => {
  const conns = [
    { value: "dev-cdphp", label: "dev-cdphp  [dev]  u@h/cdphp  ready" },
    { value: "prod-cdphp", label: "prod-cdphp  [prod]  u@h/cdphp  locked" },
  ];

  it("lists connections then ADD/IMPORT/KEY_DIR, with PROD_TABLES/LOCK_ALL appearing only per condition", () => {
    const none = mainBoardRows(conns, { hasProd: false, hasActiveGrant: false, keyDir: undefined });
    expect(none.map((r) => r.item.value)).toEqual([
      "dev-cdphp",
      "prod-cdphp",
      ADD,
      IMPORT,
      KEY_DIR,
      DONE,
    ]);

    const full = mainBoardRows(conns, { hasProd: true, hasActiveGrant: true, keyDir: undefined });
    expect(full.map((r) => r.item.value)).toEqual([
      "dev-cdphp",
      "prod-cdphp",
      ADD,
      IMPORT,
      KEY_DIR,
      PROD_TABLES,
      LOCK_ALL,
      DONE,
    ]);
  });

  it("carries a typed action per row (connection name, add, import, keyDir, prodTables, lockAll, done)", () => {
    const full = mainBoardRows(conns, { hasProd: true, hasActiveGrant: true, keyDir: undefined });
    const action = (value: string): MysqlAction | undefined =>
      full.find((r) => r.item.value === value)?.action;
    expect(action("dev-cdphp")).toEqual({ kind: "connection", name: "dev-cdphp" });
    expect(action(ADD)).toEqual({ kind: "add" });
    expect(action(IMPORT)).toEqual({ kind: "import" });
    expect(action(KEY_DIR)).toEqual({ kind: "keyDir" });
    expect(action(PROD_TABLES)).toEqual({ kind: "prodTables" });
    expect(action(LOCK_ALL)).toEqual({ kind: "lockAll" });
    expect(action(DONE)).toEqual({ kind: "done" });
  });

  it("uses the connectionLabel string verbatim as the row label", () => {
    const rows = mainBoardRows(conns, { hasProd: false, hasActiveGrant: false, keyDir: undefined });
    expect(rows[0]?.item.label).toBe("dev-cdphp  [dev]  u@h/cdphp  ready");
  });

  it("shows the current key directory (or '(not set)') in the KEY_DIR row label", () => {
    const unset = mainBoardRows(conns, {
      hasProd: false,
      hasActiveGrant: false,
      keyDir: undefined,
    });
    expect(unset.find((r) => r.item.value === KEY_DIR)?.item.label).toBe(
      "SSH key directory: (not set)",
    );
    const set = mainBoardRows(conns, {
      hasProd: false,
      hasActiveGrant: false,
      keyDir: "/home/dev/keys",
    });
    expect(set.find((r) => r.item.value === KEY_DIR)?.item.label).toBe(
      "SSH key directory: /home/dev/keys",
    );
  });

  it("shows Unlock when prod+locked, Lock when prod+unlocked, and neither on dev", () => {
    expect(
      connectionBoardRows({ isProd: false, unlocked: false }).map((r) => r.item.value),
    ).toEqual([TEST, TABLES, SET_PASSWORD, REMOVE, BACK]);

    const locked = connectionBoardRows({ isProd: true, unlocked: false });
    expect(locked.map((r) => r.item.value)).toContain(UNLOCK);
    expect(locked.find((r) => r.item.value === UNLOCK)?.action).toEqual({ kind: "unlock" });

    const unlocked = connectionBoardRows({ isProd: true, unlocked: true });
    expect(unlocked.map((r) => r.item.value)).toContain(LOCK_ONE);
    expect(unlocked.find((r) => r.item.value === LOCK_ONE)?.action).toEqual({ kind: "lock" });
  });
});

describe("/mysql board components (T-113)", () => {
  it("createMysqlBoard: Enter resolves the highlighted row's action, Esc cancels", () => {
    const rows = mainBoardRows([{ value: "dev-cdphp", label: "dev-cdphp ready" }], {
      hasProd: false,
      hasActiveGrant: false,
      keyDir: undefined,
    });
    const results: Array<MysqlAction | undefined> = [];
    const board = createMysqlBoard(rows, FAKE_LIST_THEME, (r) => results.push(r));
    expect(board.render(60).join("\n")).toContain("dev-cdphp");
    board.handleInput("\r"); // Enter on the first row → drill into the connection
    board.handleInput("\u001b"); // Esc → cancel
    expect(results).toEqual([{ kind: "connection", name: "dev-cdphp" }, undefined]);
  });

  it("createConnectionBoard: renders the title above the list and resolves a row action", () => {
    const rows = connectionBoardRows({ isProd: true, unlocked: false });
    const results: Array<ConnAction | undefined> = [];
    const title = "prod-cdphp — u@h:3306/cdphp";
    const board = createConnectionBoard(title, rows, FAKE_LIST_THEME, (r) => results.push(r));
    expect(board.render(60)[0]).toBe(title);
    board.handleInput?.("\r"); // Enter on TEST (the first row)
    expect(results).toEqual([{ kind: "test" }]);
  });
});

// --- import (T-165) --------------------------------------------------------
//
// Fixtures use invented hosts/paths only (example.com, /home/dev/keys/*.pem) —
// never a real host, IP, or key filename.

/** A two-connection Workbench export: dev-one has no tunnel, dev-two does. */
const WORKBENCH_XML = `<?xml version="1.0"?>
<data grt_format="2.0">
  <value type="list" content-type="object" content-struct-name="db.mgmt.Connection" key="value">
    <value type="object" struct-name="db.mgmt.Connection" id="AAA">
      <value type="string" key="name">dev-one</value>
      <value type="dict" key="parameterValues">
        <value type="string" key="hostName">db-one.example.com</value>
        <value type="int" key="port">3306</value>
        <value type="string" key="userName">reader</value>
        <value type="string" key="schema">appdb</value>
        <value type="string" key="password"></value>
      </value>
    </value>
    <value type="object" struct-name="db.mgmt.Connection" id="BBB">
      <value type="string" key="name">dev-two</value>
      <value type="dict" key="parameterValues">
        <value type="string" key="hostName">db-two.example.com</value>
        <value type="int" key="port">3307</value>
        <value type="string" key="userName">reader2</value>
        <value type="string" key="schema">otherdb</value>
        <value type="int" key="useSSH">1</value>
        <value type="string" key="sshHost">bastion.example.com:22</value>
        <value type="string" key="sshUserName">tunnel</value>
        <value type="string" key="sshKeyFile">/home/dev/keys/two.pem</value>
      </value>
    </value>
  </value>
</data>`;

describe("import: Workbench XML", () => {
  it("parses two connections, extracting ssh only where present", () => {
    const conns = parseWorkbenchXml(WORKBENCH_XML);
    expect(conns).toHaveLength(2);
    expect(conns[0]).toEqual({
      name: "dev-one",
      host: "db-one.example.com",
      port: 3306,
      user: "reader",
      schema: "appdb",
    });
    expect(conns[1]).toEqual({
      name: "dev-two",
      host: "db-two.example.com",
      port: 3307,
      user: "reader2",
      schema: "otherdb",
      ssh: { host: "bastion.example.com:22", user: "tunnel", keyFile: "/home/dev/keys/two.pem" },
    });
  });

  it("never reads a password out of Workbench XML (they are always empty there)", () => {
    const conns = parseWorkbenchXml(WORKBENCH_XML);
    expect(conns.every((c) => c.password === undefined)).toBe(true);
  });

  it("returns nothing for a file with no db.mgmt.Connection entries", () => {
    expect(parseWorkbenchXml("<data></data>")).toEqual([]);
    expect(parseWorkbenchXml("not xml at all")).toEqual([]);
  });

  it("drops an incomplete entry (missing host) rather than half-importing it", () => {
    const xml =
      `<value struct-name="db.mgmt.Connection">` +
      `<value type="string" key="name">dev-x</value>` +
      `<value type="string" key="userName">u</value></value>`;
    expect(parseWorkbenchXml(xml)).toEqual([]);
  });
});

describe("import: JDBC url + key-value", () => {
  it("parses jdbc:mysql urls (with/without port, with query params, no schema)", () => {
    expect(parseJdbcUrl("jdbc:mysql://db.example.com:3306/appdb")).toEqual({
      host: "db.example.com",
      port: 3306,
      schema: "appdb",
    });
    expect(parseJdbcUrl("jdbc:mysql://db.example.com/appdb")).toEqual({
      host: "db.example.com",
      port: 3306,
      schema: "appdb",
    });
    expect(parseJdbcUrl("jdbc:mysql://db.example.com:3307/appdb?useSSL=false&x=1")).toEqual({
      host: "db.example.com",
      port: 3307,
      schema: "appdb",
    });
    expect(parseJdbcUrl("jdbc:mysql://db.example.com:3306/")).toEqual({
      host: "db.example.com",
      port: 3306,
      schema: "",
    });
    expect(parseJdbcUrl("postgres://db.example.com/x")).toBeUndefined();
  });

  it("parses key=value text (AWS-style), keeping the url's own colons and query", () => {
    const text = [
      "name=prod-billing",
      "driverClassName=com.mysql.jdbc.Driver",
      "url=jdbc:mysql://billing.example.com:3306/billing?useSSL=false",
      "username=svc_reader",
      "password=s3cr3t",
    ].join("\n");
    expect(parseJdbcText(text)).toEqual([
      {
        name: "prod-billing",
        host: "billing.example.com",
        port: 3306,
        user: "svc_reader",
        schema: "billing",
        password: "s3cr3t",
      },
    ]);
  });

  it("parses a JSON array of secrets", () => {
    const json = JSON.stringify([
      { name: "dev-a", url: "jdbc:mysql://a.example.com:3306/adb", username: "ua" },
      { name: "dev-b", url: "jdbc:mysql://b.example.com:3306/bdb", username: "ub", password: "pw" },
    ]);
    const conns = parseJdbcText(json);
    expect(conns.map((c) => c.name)).toEqual(["dev-a", "dev-b"]);
    expect(conns[1]?.password).toBe("pw");
  });

  it("drops a candidate with no username (a Connection needs one)", () => {
    expect(parseJdbcText("url=jdbc:mysql://x.example.com:3306/xdb")).toEqual([]);
  });

  it("throws on text that looks like JSON but is not", () => {
    expect(() => parseJdbcText("{not json")).toThrow(/could not parse pasted JSON/);
  });
});

/** An `exists` seam that recognises exactly one path. */
const existsOnly =
  (only: string) =>
  (p: string): boolean =>
    p === only;
const neverExists = (): boolean => false;

describe("import: merge + keyDir", () => {
  const two = parseWorkbenchXml(WORKBENCH_XML); // [dev-one (no ssh), dev-two (ssh)]

  it("skips a connection whose name already exists, keeping the existing entry", () => {
    const config: Config = {
      connections: {
        "dev-one": { host: "existing.example.com", port: 3306, user: "old", schema: "old" },
      },
    };
    const report = mergeImport(config, two, undefined, neverExists);
    expect(report.skippedDuplicate).toEqual(["dev-one"]);
    expect(report.added).toEqual(["dev-two"]);
    expect(report.config.connections?.["dev-one"]).toEqual({
      host: "existing.example.com",
      port: 3306,
      user: "old",
      schema: "old",
    });
  });

  it("skips duplicate names within the same import", () => {
    const dupes: ImportedConnection[] = [
      { name: "dev-a", host: "a.example.com", port: 3306, user: "u", schema: "adb" },
      { name: "dev-a", host: "b.example.com", port: 3306, user: "u", schema: "bdb" },
    ];
    const report = mergeImport({}, dupes, undefined, neverExists);
    expect(report.added).toEqual(["dev-a"]);
    expect(report.skippedDuplicate).toEqual(["dev-a"]);
    expect(report.config.connections?.["dev-a"]?.host).toBe("a.example.com");
  });

  it("skips a candidate with no schema (a Connection requires one)", () => {
    const noSchema: ImportedConnection[] = [
      { name: "dev-x", host: "x.example.com", port: 3306, user: "u", schema: "" },
    ];
    const report = mergeImport({}, noSchema, undefined, neverExists);
    expect(report.added).toEqual([]);
    expect(report.skippedInvalid.map((s) => s.name)).toEqual(["dev-x"]);
  });

  it("rewrites a stale ssh keyFile to <keyDir>/<basename> when the original is gone", () => {
    const report = mergeImport({}, two, "/keys", existsOnly("/keys/two.pem"));
    expect(report.config.connections?.["dev-two"]?.ssh?.keyFile).toBe("/keys/two.pem");
  });

  it("keeps the original ssh keyFile when it still exists", () => {
    const report = mergeImport({}, two, "/keys", existsOnly("/home/dev/keys/two.pem"));
    expect(report.config.connections?.["dev-two"]?.ssh?.keyFile).toBe("/home/dev/keys/two.pem");
  });
});

describe("import: resolveKeyFile", () => {
  it("keeps the original when it exists", () => {
    expect(resolveKeyFile("/a/b/key.pem", "/keys", (p) => p === "/a/b/key.pem")).toBe(
      "/a/b/key.pem",
    );
  });
  it("falls back to <keyDir>/<basename> when the original is missing", () => {
    expect(resolveKeyFile("/a/b/key.pem", "/keys", (p) => p === "/keys/key.pem")).toBe(
      "/keys/key.pem",
    );
  });
  it("keeps the original when neither exists", () => {
    expect(resolveKeyFile("/a/b/key.pem", "/keys", () => false)).toBe("/a/b/key.pem");
  });
  it("keeps the original when no keyDir is set", () => {
    expect(resolveKeyFile("/a/b/key.pem", undefined, () => false)).toBe("/a/b/key.pem");
  });
});

describe("expandTilde", () => {
  it("expands a leading ~ and leaves absolute paths untouched", () => {
    expect(expandTilde("~")).not.toContain("~");
    expect(expandTilde("~/keys").endsWith("/keys")).toBe(true);
    expect(expandTilde("/absolute/keys")).toBe("/absolute/keys");
    expect(expandTilde("relative/keys")).toBe("relative/keys");
  });
});

describe("/mysql import flow", () => {
  it("imports from a Workbench XML file, skipping duplicates and keeping ssh metadata", async () => {
    const h = setup({
      config: {
        connections: {
          "dev-one": { host: "existing.example.com", port: 3306, user: "old", schema: "old" },
        },
      },
    });
    const xmlPath = join(h.home, "connections.xml");
    writeFileSync(xmlPath, WORKBENCH_XML);

    h.queueCustom({ kind: "import" } satisfies MysqlAction);
    h.queueSelect(IMPORT_XML);
    h.queueInput(xmlPath);
    h.queueConfirm(true);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");

    const written = JSON.parse(readFileSync(seededPath(), "utf8"));
    // dev-one pre-existed and is skipped; dev-two is added with its ssh block.
    expect(written.connections["dev-one"].host).toBe("existing.example.com");
    expect(written.connections["dev-two"]).toMatchObject({
      host: "db-two.example.com",
      port: 3307,
      user: "reader2",
      schema: "otherdb",
      ssh: { host: "bastion.example.com:22", user: "tunnel", keyFile: "/home/dev/keys/two.pem" },
    });
  });

  it("imports a JDBC secret, storing its password in the credential store and never on disk", async () => {
    const store = fakeStore();
    const h = setup({ store });
    const text = [
      "name=dev-billing",
      "url=jdbc:mysql://billing.example.com:3306/billing",
      "username=svc",
      "password=topsecret",
    ].join("\n");

    h.queueCustom({ kind: "import" } satisfies MysqlAction);
    h.queueSelect(IMPORT_KV);
    h.queueInput(text);
    h.queueConfirm(true);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");

    const raw = readFileSync(seededPath(), "utf8");
    expect(JSON.parse(raw).connections["dev-billing"]).toEqual({
      host: "billing.example.com",
      port: 3306,
      user: "svc",
      schema: "billing",
    });
    expect(raw).not.toContain("topsecret");
    expect(store.data.get("dev-billing")).toBe("topsecret");
  });

  it("writes nothing when the import confirm is declined", async () => {
    const h = setup({});
    h.queueCustom({ kind: "import" } satisfies MysqlAction);
    h.queueSelect(IMPORT_KV);
    h.queueInput("name=dev-x\nurl=jdbc:mysql://x.example.com:3306/xdb\nusername=u");
    h.queueConfirm(false);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(h.notifications.some((n) => /Cancelled — nothing imported/.test(n.message))).toBe(true);
  });
});

describe("/mysql key directory", () => {
  it("sets and then clears the SSH key directory in the mysql config", async () => {
    const h = setup({});
    h.queueCustom({ kind: "keyDir" } satisfies MysqlAction);
    h.queueInput("/home/dev/keys");
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(JSON.parse(readFileSync(seededPath(), "utf8")).keyDir).toBe("/home/dev/keys");

    h.queueCustom({ kind: "keyDir" } satisfies MysqlAction);
    h.queueInput("");
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(JSON.parse(readFileSync(seededPath(), "utf8")).keyDir).toBeUndefined();
  });
});
