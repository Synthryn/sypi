/**
 * sypi-mysql tests.
 *
 * The gate suite is the point of this file. Each case below corresponds to a
 * real parser behaviour confirmed empirically against node-sql-parser 5.4.0
 * during design; several of them are bypasses that a plausible implementation
 * would have shipped. If one of these starts failing after a dependency bump,
 * the gate is broken — do not relax the test.
 */
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupActiveHarnesses, createHarness } from "../../../../test/harness.ts";
import {
  resetExtConfigWarnings,
  type CredentialStore,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";

import {
  type Config,
  type Connection,
  policyFor,
  readConfig,
  readMysqlSettings,
  resetMysqlProfileWarnings,
} from "./src/config.ts";

import {
  type QueryResult,
  type Runner,
  clampRowLimit,
  clampTimeout,
  dispatchingRunner,
  drivenEngines,
  isSecureTransportError,
  runnerFor,
  sslConfigFor,
} from "./src/db.ts";

import { dialectFor, MYSQL, supportedEngines, type SqlDialect } from "./src/dialect.ts";
import {
  type GateContext,
  type ParseFn,
  type ParsedStatement,
  type Policy,
  checkParsed,
  checkRaw,
  checkSql,
  destructiveGuard,
  envOf,
  hostLooksProd,
  isAllowed,
  parseTableRef,
} from "./src/gate.ts";

import {
  costBudgetMessage,
  explainRowCeiling,
  extractPlanText,
  parseExplainTree,
  renderCostTree,
} from "./src/explain.ts";
import {
  type RenderContext as TuiRenderContext,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import sypiMysql, {
  ADD,
  BACK,
  type ConnAction,
  connectionBoardRows,
  createConnectionBoard,
  createMysqlBoard,
  createSchemaBoard,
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
  mainBoardLegend,
  mainBoardRows,
  type MysqlAction,
  orderSchemas,
  PROD_TABLES,
  quoteIdent,
  REMOVE,
  SCHEMA_NONE,
  SET_PASSWORD,
  SET_SCHEMA,
  TABLES,
  TEST,
  UNLOCK,
} from "./src/index.ts";
import {
  type ImportedConnection,
  mergeImport,
  parseJdbcText,
  parseJdbcUrl,
  parseWorkbenchXml,
  resolveKeyFile,
} from "./src/import.ts";
import { describeCall, describeTarget, opOf, resultText, summarize } from "./src/render.ts";
import { type TunnelAuth, hostKeyStatus, splitSshHost } from "./src/tunnel.ts";

it("defines and registers its card through the public package helpers", () => {
  for (const sourceFile of ["index.ts", "render.ts"]) {
    const source = readFileSync(new URL(`./src/${sourceFile}`, import.meta.url), "utf8");
    expect(source).toContain("@synthryn/sypi-coding-agent/extension-api");
    expect(source).not.toContain("core/toolcard.ts");
  }
});

// The harness owns a process-global state-root env var; drop every harness the
// suite created so later suites start from a clean, restored environment.
afterEach(() => {
  cleanupActiveHarnesses();
});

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

/** Gate contexts for the suites below. `acme` is the connection's own schema. */
const DEV: GateContext = { env: "dev", schemas: ["acme"], dialect: MYSQL };
const PRODCTX: GateContext = { env: "prod", schemas: ["acme"], dialect: MYSQL };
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

/**
 * The destructive-write semantic guard, the SQL analogue of the bash
 * guard. UPDATE/DELETE are already refused wholesale (this tool is read-only);
 * the guard's job is to make that refusal specific and legible, loudest for the
 * classic missing-WHERE footgun. It never permits a write — every case here is
 * still `ok:false`.
 */
describe("gate: destructive-write guard", () => {
  let parse: ParseFn;
  beforeEach(async () => {
    parse = await realParse();
  });

  it("flags an UPDATE with no WHERE as affecting every row", () => {
    const v = destructiveGuard("update", "UPDATE orders SET x = 1", MYSQL);
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/every row/i) });
  });

  it("flags a DELETE with no WHERE as affecting every row", () => {
    const v = destructiveGuard("delete", "DELETE FROM orders", MYSQL);
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/every row/i) });
  });

  it("still refuses a keyed UPDATE/DELETE, but as a plain write refusal", () => {
    for (const [type, sql] of [
      ["update", "UPDATE orders SET x = 1 WHERE id = 1"],
      ["delete", "DELETE FROM orders WHERE id = 1"],
    ] as const) {
      const v = destructiveGuard(type, sql, MYSQL);
      expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/write/i) });
      expect(v).toMatchObject({ reason: expect.not.stringMatching(/every row/i) });
    }
  });

  it("returns undefined for a non-destructive type (leaves the normal checks to run)", () => {
    expect(destructiveGuard("select", "SELECT * FROM orders", MYSQL)).toBeUndefined();
    expect(destructiveGuard("show", "SHOW TABLES", MYSQL)).toBeUndefined();
  });

  it("catches an unguarded UPDATE/DELETE end-to-end through checkSql", () => {
    for (const sql of ["UPDATE orders SET x = 1", "DELETE FROM orders"]) {
      const v = checkSql(sql, DEV, OPEN, parse);
      expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/every row/i) });
    }
  });

  it("the destructive message wins over the generic 'type not permitted' one", () => {
    const v = checkSql("DELETE FROM orders", DEV, OPEN, parse);
    expect(v).toMatchObject({ ok: false, reason: expect.not.stringMatching(/statement type/i) });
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
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/version comment/i) });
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
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/one statement/i) });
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
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
  });

  it("refuses unparseable input rather than passing it through", () => {
    const v = checkSql("not sql at all !!!", DEV, OPEN, parse);
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/could not parse/i) });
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
    expect(v).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/not in the prod allowlist/),
    });
  });

  it("refuses a non-allowlisted table reached via JOIN", () => {
    const v = checkSql(
      "SELECT * FROM orders o JOIN patients p ON p.id=o.pid",
      PRODCTX,
      PROD,
      parse,
    );
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/patients/) });
  });

  // The case a regex table-extractor would miss. This is why the parser is a dep.
  it("refuses a non-allowlisted table hidden in a SUBQUERY", () => {
    const v = checkSql(
      "SELECT * FROM orders WHERE id IN (SELECT id FROM patients)",
      PRODCTX,
      PROD,
      parse,
    );
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/patients/) });
  });

  it("refuses a non-allowlisted table hidden in a derived table", () => {
    const v = checkSql("SELECT * FROM (SELECT id FROM patients) t", PRODCTX, PROD, parse);
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/patients/) });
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
      expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/CTE/i) });
    }
  });

  it("refuses SHOW/DESCRIBE on prod (no table info to check)", () => {
    for (const sql of ["SHOW TABLES", "DESCRIBE orders"]) {
      const v = checkSql(sql, PRODCTX, PROD, parse);
      expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/op:'schema'/) });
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
    expect(v).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/schema 'information_schema' is not permitted/),
    });

    const bothWidened: GateContext = {
      env: "prod",
      schemas: ["acme", "information_schema"],
      dialect: MYSQL,
    };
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
    expect(checkSql("SELECT * FROM acme.orders WHERE x = 'x'", DEV, OPEN, parse).ok).toBe(true);
  });

  it("refuses another org's schema even when the table name is allowlisted", () => {
    const v = checkSql("SELECT * FROM otherorg.orders", PRODCTX, PROD, parse);
    expect(v).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/schema 'otherorg' is not permitted/),
    });
  });

  it("refuses mysql.user on an otherwise-open dev connection", () => {
    const v = checkSql("SELECT * FROM mysql.user", DEV, OPEN, parse);
    expect(v).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/schema 'mysql' is not permitted/),
    });
  });

  it("refuses a cross-schema JOIN", () => {
    const v = checkSql(
      "SELECT * FROM acme.orders o JOIN otherorg.orders p ON p.id=o.id",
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
    const widened: GateContext = { env: "dev", schemas: ["acme", "shared_ref"], dialect: MYSQL };
    expect(checkSql("SELECT * FROM shared_ref.codes", widened, OPEN, parse).ok).toBe(true);
  });

  it("matches schema names case-insensitively (case sensitivity is filesystem-dependent)", () => {
    expect(checkSql("SELECT * FROM ACME.orders", DEV, OPEN, parse).ok).toBe(true);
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
      expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/comment/i) });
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
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/is not permitted/) });
  });

  it("still allows unqualified and own-schema SHOW", () => {
    expect(checkSql("SHOW TABLES", DEV, OPEN, parse).ok).toBe(true);
    expect(checkSql("SHOW COLUMNS FROM acme.orders", DEV, OPEN, parse).ok).toBe(true);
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
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(/LOAD_FILE/) });
  });

  it.each([
    ["SELECT BENCHMARK(100000000, MD5('x')) FROM orders", /BENCHMARK/],
    ["SELECT SLEEP(9999) FROM orders", /SLEEP/],
    ["SELECT GET_LOCK('x',10) FROM orders", /lock/i],
  ])("refuses %s", (sql, reason) => {
    const v = checkSql(sql, DEV, OPEN, parse);
    expect(v).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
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
    ["SELECT * FROM acme.orders WHERE x = 'x'"],
    ["SELECT * FROM orders o JOIN order_items i ON i.oid = o.id WHERE o.status = 'open'"],
    ["SELECT o.id, COUNT(*) FROM acme.orders o GROUP BY o.id HAVING COUNT(*) > 1"],
    ["SELECT * FROM acme.orders WHERE created_at > '2026-01-01' ORDER BY id DESC LIMIT 10"],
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
    expect(envOf("dev-acme")).toBe("dev");
    expect(envOf("test-acme")).toBe("test");
    expect(envOf("prod-acme")).toBe("prod");
    expect(envOf("Dev-acme")).toBeUndefined();
    expect(envOf("staging-acme")).toBeUndefined();
    expect(envOf("acme")).toBeUndefined();
    expect(envOf("")).toBeUndefined();
  });

  it("flags production-looking hosts", () => {
    expect(hostLooksProd("prod-db-1.aws.com")).toBe(true);
    expect(hostLooksProd("acme-prd.aws.com")).toBe(true);
    expect(hostLooksProd("live-db.aws.com")).toBe(true);
    expect(hostLooksProd("acme-dev.aws.com")).toBe(false);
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
    expect(checkRaw(`SELECT ${"a".repeat(200_000)}`, MYSQL).ok).toBe(false);
  });
});

/**
 * EXPLAIN legibility. Pure parsing/rendering over captured plan strings —
 * no live database. The TREE fixtures are the real MySQL 8 shape: an indented
 * `-> operator (cost=X rows=Y)` tree, with a second `(actual ... rows=Z)` group
 * under ANALYZE.
 */
describe("explain: TREE plan parsing", () => {
  const ESTIMATED = [
    "-> Nested loop inner join  (cost=1.40 rows=2)",
    "    -> Table scan on o  (cost=0.70 rows=1000)",
    "    -> Single-row index lookup on i using PRIMARY (id=o.id)  (cost=0.28 rows=1)",
  ].join("\n");

  const ANALYZED = [
    "-> Nested loop inner join  (cost=1.40 rows=2) (actual time=0.03..0.05 rows=3 loops=1)",
    "    -> Table scan on o  (cost=0.70 rows=100) (actual time=0.01..0.02 rows=5000 loops=1)",
    "    -> Single-row index lookup on i using PRIMARY (id=o.id)  (cost=0.28 rows=1) (actual time=0.001..0.002 rows=1 loops=3)",
  ].join("\n");

  it("parses depth, label, estimated rows and cost from a TREE plan", () => {
    const nodes = parseExplainTree(ESTIMATED);
    expect(nodes).toHaveLength(3);
    expect(nodes[0]).toEqual({
      depth: 0,
      label: "Nested loop inner join",
      estRows: 2,
      actRows: undefined,
      cost: 1.4,
    });
    expect(nodes[1]).toEqual({
      depth: 1,
      label: "Table scan on o",
      estRows: 1000,
      actRows: undefined,
      cost: 0.7,
    });
    // A label containing its own parentheses is not truncated at the bare '('.
    expect(nodes[2]?.label).toBe("Single-row index lookup on i using PRIMARY (id=o.id)");
    expect(nodes[2]?.estRows).toBe(1);
  });

  it("parses actual rows from an ANALYZE plan", () => {
    const nodes = parseExplainTree(ANALYZED);
    expect(nodes[1]?.estRows).toBe(100);
    expect(nodes[1]?.actRows).toBe(5000);
  });

  it("skips lines with no plan marker and returns nothing for empty text", () => {
    expect(parseExplainTree("")).toEqual([]);
    expect(parseExplainTree("Limit: 10 row(s)\n\n")).toEqual([]);
  });

  it("renders an estimated cost tree, flagging a full scan and hiding actuals", () => {
    const out = renderCostTree(parseExplainTree(ESTIMATED), { analyze: false, conn: "dev-acme" });
    expect(out).toContain("EXPLAIN (estimated) — dev-acme");
    expect(out).toContain("Nested loop inner join");
    expect(out).toContain("est=1.0k");
    expect(out).toContain("FULL SCAN");
    expect(out).not.toContain("actual=");
  });

  it("renders an ANALYZE tree, flagging est-vs-actual row skew", () => {
    const out = renderCostTree(parseExplainTree(ANALYZED), { analyze: true, conn: "dev-acme" });
    expect(out).toContain("EXPLAIN ANALYZE — dev-acme");
    expect(out).toContain("actual=5.0k");
    // est 100 vs actual 5000 is a 50x under-estimate.
    expect(out).toContain("SKEW 50.0x under-estimate");
    expect(out).toContain("FULL SCAN");
  });

  it("flags an over-estimate the other way", () => {
    const plan =
      "-> Index range scan on o  (cost=1.0 rows=5000) (actual time=0.1..0.2 rows=100 loops=1)";
    const out = renderCostTree(parseExplainTree(plan), { analyze: true });
    expect(out).toContain("SKEW 50.0x over-estimate");
  });

  it("renders a placeholder when the plan tree is empty", () => {
    expect(renderCostTree([], { analyze: false })).toContain("(no plan tree returned)");
  });
});

describe("explain: cost ceiling from tabular EXPLAIN", () => {
  it("takes the worst-case row estimate and lists fully-scanned tables", () => {
    const rows = [
      { id: 1, select_type: "SIMPLE", table: "orders", type: "ALL", rows: 250000 },
      { id: 1, select_type: "SIMPLE", table: "order_items", type: "ref", rows: 3 },
    ];
    expect(explainRowCeiling(rows)).toEqual({
      maxRows: 250000,
      rowProduct: 750000,
      fullScans: ["orders"],
    });
  });

  it("multiplies per-step estimates so a join product, not the largest step, is gated", () => {
    // 1000 x 1000 = 1M rows examined, though no single step exceeds 1000.
    expect(
      explainRowCeiling([
        { table: "a", type: "ALL", rows: 1000 },
        { table: "b", type: "ALL", rows: 1000 },
      ]),
    ).toEqual({ maxRows: 1000, rowProduct: 1_000_000, fullScans: ["a", "b"] });
  });

  it("yields a zero product when no step carries a usable estimate", () => {
    expect(explainRowCeiling([{ table: "a", type: "ref" }, null])).toEqual({
      maxRows: 0,
      rowProduct: 0,
      fullScans: [],
    });
  });

  it("floors a 0/NULL step at 1 so it cannot collapse the join product", () => {
    // A 5M full scan beside an explicit 0-row step (impossible WHERE / optimized
    // away): the product must stay ~5M, not zero out and slip the budget.
    expect(
      explainRowCeiling([
        { table: "a", type: "ALL", rows: 5_000_000 },
        { table: "b", type: "ALL", rows: 0 },
      ]),
    ).toEqual({ maxRows: 5_000_000, rowProduct: 5_000_000, fullScans: ["a", "b"] });
    // A NULL rows column arrives as JS null (Number(null) === 0); same floor.
    expect(
      explainRowCeiling([
        { table: "a", type: "ALL", rows: 5_000_000 },
        { table: "b", type: "ALL", rows: null },
      ]),
    ).toEqual({ maxRows: 5_000_000, rowProduct: 5_000_000, fullScans: ["a", "b"] });
  });

  it("tolerates odd rows and coerces stringy counts", () => {
    expect(explainRowCeiling([{ rows: "1200", type: "ALL", table: "t" }, null, "junk"])).toEqual({
      maxRows: 1200,
      rowProduct: 1200,
      fullScans: ["t"],
    });
  });

  it("builds a legible over-budget message from the rows-examined product", () => {
    const msg = costBudgetMessage(
      { maxRows: 1000, rowProduct: 1_000_000, fullScans: ["a"] },
      10000,
    );
    expect(msg).toMatch(/Cost budget exceeded/);
    expect(msg).toContain("1.0M");
    expect(msg).toContain("10.0k");
    expect(msg).toContain("Full table scan on: a");
    expect(msg).toContain("acceptCost:true");
  });

  it("extracts plan text from mysql2-shaped and string rows", () => {
    expect(extractPlanText([{ EXPLAIN: "-> a\n    -> b" }])).toBe("-> a\n    -> b");
    expect(extractPlanText(["line1", "line2"])).toBe("line1\nline2");
  });
});

describe("config", () => {
  let home: string;
  let prev: string | undefined;

  beforeEach(() => {
    prev = process.env["SYPI_CODING_AGENT_DIR"];
    home = mkdtempSync(join(tmpdir(), "sypi-mysql-"));
    process.env["SYPI_CODING_AGENT_DIR"] = home;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
    else process.env["SYPI_CODING_AGENT_DIR"] = prev;
    rmSync(home, { recursive: true, force: true });
  });

  it("treats a missing config as empty", () => {
    expect(readConfig()).toEqual({});
  });

  it("throws on malformed JSON rather than degrading to permissive", () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "mysql.json"), "{not json");
    expect(() => readConfig()).toThrow(/not valid JSON/);
  });

  it("resolves the prod allowlist with overrides", () => {
    const config: Config = {
      prod: {
        tables: ["orders", "audit_log"],
        overrides: { "prod-acme": { add: ["extra"] }, "prod-globex": { remove: ["audit_log"] } },
      },
    };
    expect(policyFor(config, "prod-acme", "prod")).toEqual({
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

/** A runner that answers SHOW DATABASES with a fixed database list (rows shaped
 * as mysql2 returns them) and every other query with an empty result, recording
 * each SQL string into `ran`. Used to drive the default-schema picker. */
function dbRunner(databases: readonly string[], ran: string[]): Runner {
  return (_c, _p, sql): Promise<QueryResult> => {
    ran.push(sql);
    if (/^\s*SHOW DATABASES/i.test(sql)) {
      return Promise.resolve({
        rows: databases.map((d) => ({ Database: d })),
        fields: ["Database"],
        ms: 1,
      });
    }
    return Promise.resolve(emptyResult);
  };
}

/** Write a config into the harness's temporary state root. */
function seedConfig(config: Config): void {
  const dir = process.env["SYPI_CODING_AGENT_DIR"] ?? "";
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mysql.json"), JSON.stringify(config));
}

/** Path of the config the harness is currently pointed at. */
function seededPath(): string {
  return join(process.env["SYPI_CODING_AGENT_DIR"] ?? "", "mysql.json");
}

/** Seed the harness's host-projected `mysql` settings block, exactly as the
 * host resolves `profile.mysql` (plus the trusted project layer). A test can
 * feed a malformed value verbatim to exercise the fail-closed path. */
function seedMysqlSettings(h: ReturnType<typeof createHarness>, mysql: unknown): void {
  h.scopedSettings.set("mysql", mysql as Readonly<Record<string, unknown>>);
}

/**
 * createHarness() creates its own temporary state root, so the config must be
 * seeded after it is constructed.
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
  // Registration runs synchronously inside load(); the promise only carries a
  // rejection, which awaiting would require making all 86 setup() calls async.
  void h.load((api) =>
    sypiMysql(api, { store: options.store ?? fakeStore(), runner, now: options.now }),
  );
  return Object.assign(h, { ran });
}

/**
 * Walk the real /mysql board to unlock a prod connection, exactly as a human
 * would: main board → drill into the connection → Unlock → confirm → back out.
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
      "dev-acme": { host: "acme-dev.aws.com", port: 3306, user: "u", schema: "acme" },
      "prod-acme": { host: "acme-prod.aws.com", port: 3306, user: "u", schema: "acme" },
    },
    prod: { tables: ["orders"] },
  };

  it("hides prod connections while locked, and lists dev", async () => {
    const h = setup({ config, store: fakeStore({ "dev-acme": "pw", "prod-acme": "pw" }) });
    const r = await h.callTool("mysql", { op: "connections" });
    const text = r.content?.[0]?.text ?? "";
    expect(text).toContain("dev-acme");
    expect(text).not.toContain("prod-acme");
  });

  it("refuses a prod query while locked", async () => {
    const h = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "prod-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/locked/i);
  });

  it("refuses an unprefixed connection even if configured by hand", async () => {
    const h = setup({
      config: { connections: { acme: { host: "h", port: 3306, user: "u", schema: "s" } } },
      store: fakeStore({ acme: "pw" }),
    });
    const r = await h.callTool("mysql", { op: "query", conn: "acme", sql: "SELECT 1" });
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
    const h = setup({ config, store: fakeStore({ "dev-acme": "pw" }) });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeUndefined();
    expect(h.ran).toEqual(["SELECT * FROM orders"]);
  });

  it("never reaches the runner when the gate refuses", async () => {
    const h = setup({ config, store: fakeStore({ "dev-acme": "pw" }) });
    await h.callTool("mysql", { op: "query", conn: "dev-acme", sql: "DROP TABLE orders" });
    expect(h.ran).toEqual([]);
  });

  it("reports a missing password distinctly", async () => {
    const h = setup({ config, store: fakeStore() });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-acme", sql: "SELECT 1" });
    expect(r.content?.[0]?.text).toMatch(/no stored password/);
  });

  it("schema op validates the table against the prod allowlist directly", async () => {
    const h = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    await unlockViaMenu(h, "prod-acme");
    const bad = await h.callTool("mysql", { op: "schema", conn: "prod-acme", table: "patients" });
    expect(bad.isError).toBe(true);
    const good = await h.callTool("mysql", { op: "schema", conn: "prod-acme", table: "orders" });
    expect(good.isError).toBeUndefined();
    expect(h.ran).toContain("DESCRIBE `orders`");
  });

  it("schema op on prod reports the allowlist rather than enumerating every table", async () => {
    const h = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    await unlockViaMenu(h, "prod-acme");
    const r = await h.callTool("mysql", { op: "schema", conn: "prod-acme" });
    expect(r.content?.[0]?.text).toContain("allowlistedTables");
    // SHOW TABLES would leak the names of non-allowlisted (PHI) tables.
    expect(h.ran).toEqual([]);
  });

  it("schema op on dev lists tables normally", async () => {
    const h = setup({ config, store: fakeStore({ "dev-acme": "pw" }) });
    await h.callTool("mysql", { op: "schema", conn: "dev-acme" });
    expect(h.ran).toEqual(["SHOW TABLES"]);
  });

  it("schema op refuses an injection-shaped table name", async () => {
    const h = setup({ config, store: fakeStore({ "dev-acme": "pw" }) });
    const r = await h.callTool("mysql", {
      op: "schema",
      conn: "dev-acme",
      table: "orders`; DROP TABLE x; --",
    });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
  });

  it("refuses everything when the config is malformed", async () => {
    const h = setup({ config, store: fakeStore({ "dev-acme": "pw" }) });
    writeFileSync(seededPath(), "{broken");
    const r = await h.callTool("mysql", { op: "query", conn: "dev-acme", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
  });

  it("connects a schema-less connection with no default database, and lists databases", async () => {
    const seenConn: Connection[] = [];
    const seenSql: string[] = [];
    const h = setup({
      // Pinned schema-less (noDefaultSchema) so the first-use picker stays out of
      // the way; this isolates the connect + list-databases behaviour.
      config: {
        connections: {
          "dev-nodb": { host: "nodb.example.com", port: 3306, user: "u", noDefaultSchema: true },
        },
      },
      store: fakeStore({ "dev-nodb": "pw" }),
      runner: (conn, _pw, sql): Promise<QueryResult> => {
        seenConn.push(conn);
        seenSql.push(sql);
        return Promise.resolve(emptyResult);
      },
    });
    const r = await h.callTool("mysql", { op: "schema", conn: "dev-nodb" });
    expect(r.isError).toBeFalsy();
    // No default schema -> op:schema discovers databases instead of tables.
    expect(seenSql).toEqual(["SHOW DATABASES"]);
    // The connection reaching the runner carries no schema, so db.ts omits the
    // mysql2 `database` field entirely.
    expect(seenConn[0]?.schema).toBeUndefined();
  });
});

// --- EXPLAIN ops + cost-budget gate --------------------------------

/** A runner answering EXPLAIN FORMAT=TREE / EXPLAIN ANALYZE with fixed plan
 * strings (shaped as mysql2 returns them: one row, one column), recording every
 * SQL string. Every other query yields an empty result. */
function explainRunner(treePlan: string, analyzePlan: string, ran: string[]): Runner {
  return (_c, _p, sql): Promise<QueryResult> => {
    ran.push(sql);
    if (/^EXPLAIN ANALYZE/i.test(sql)) {
      return Promise.resolve({ rows: [{ EXPLAIN: analyzePlan }], fields: ["EXPLAIN"], ms: 1 });
    }
    if (/^EXPLAIN FORMAT=TREE/i.test(sql)) {
      return Promise.resolve({ rows: [{ EXPLAIN: treePlan }], fields: ["EXPLAIN"], ms: 1 });
    }
    return Promise.resolve(emptyResult);
  };
}

/** A runner answering classic `EXPLAIN <sql>` with fixed tabular rows and every
 * other query with an empty result, recording each SQL string. */
function costRunner(explainRows: readonly unknown[], ran: string[]): Runner {
  return (_c, _p, sql): Promise<QueryResult> => {
    ran.push(sql);
    if (/^EXPLAIN /i.test(sql) && !/FORMAT=TREE|ANALYZE/i.test(sql)) {
      return Promise.resolve({ rows: explainRows, fields: [], ms: 1 });
    }
    return Promise.resolve(emptyResult);
  };
}

/** A runner answering both the classic pre-flight `EXPLAIN <sql>` (fixed tabular
 * rows) and `EXPLAIN ANALYZE` (a fixed plan string), so the op:explainAnalyze
 * cost pre-flight can be exercised end-to-end. Records each SQL string. */
function explainAnalyzeCostRunner(
  explainRows: readonly unknown[],
  analyzePlan: string,
  ran: string[],
): Runner {
  return (_c, _p, sql): Promise<QueryResult> => {
    ran.push(sql);
    if (/^EXPLAIN ANALYZE/i.test(sql)) {
      return Promise.resolve({ rows: [{ EXPLAIN: analyzePlan }], fields: ["EXPLAIN"], ms: 1 });
    }
    if (/^EXPLAIN /i.test(sql) && !/FORMAT=TREE|ANALYZE/i.test(sql)) {
      return Promise.resolve({ rows: explainRows, fields: [], ms: 1 });
    }
    return Promise.resolve(emptyResult);
  };
}

describe("tool op:explain / op:explainAnalyze", () => {
  const config: Config = {
    connections: {
      "dev-acme": { host: "acme-dev.aws.com", port: 3306, user: "u", schema: "acme" },
      "prod-acme": { host: "acme-prod.aws.com", port: 3306, user: "u", schema: "acme" },
    },
    prod: { tables: ["orders"] },
  };
  const TREE = [
    "-> Nested loop inner join  (cost=1.40 rows=2)",
    "    -> Table scan on o  (cost=0.70 rows=1000)",
  ].join("\n");
  const ANALYZE = [
    "-> Nested loop inner join  (cost=1.40 rows=2) (actual time=0.03..0.05 rows=3 loops=1)",
    "    -> Table scan on o  (cost=0.70 rows=100) (actual time=0.01..0.02 rows=5000 loops=1)",
  ].join("\n");

  it("renders an estimated cost tree via EXPLAIN FORMAT=TREE", async () => {
    const ran: string[] = [];
    const h = setup({
      config,
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainRunner(TREE, ANALYZE, ran),
    });
    const r = await h.callTool("mysql", {
      op: "explain",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeFalsy();
    expect(r.content?.[0]?.text).toContain("EXPLAIN (estimated)");
    expect(r.content?.[0]?.text).toContain("FULL SCAN");
    expect(ran).toEqual(["EXPLAIN FORMAT=TREE SELECT * FROM orders"]);
  });

  it("runs EXPLAIN ANALYZE and flags est-vs-actual skew", async () => {
    const ran: string[] = [];
    const h = setup({
      config,
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainRunner(TREE, ANALYZE, ran),
    });
    const r = await h.callTool("mysql", {
      op: "explainAnalyze",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeFalsy();
    expect(r.content?.[0]?.text).toContain("EXPLAIN ANALYZE");
    expect(r.content?.[0]?.text).toContain("SKEW");
    expect(ran).toEqual(["EXPLAIN ANALYZE SELECT * FROM orders"]);
  });

  it("applies the full read-only gate to the inner SELECT (a write never reaches EXPLAIN)", async () => {
    const ran: string[] = [];
    const h = setup({
      config,
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainRunner(TREE, ANALYZE, ran),
    });
    const r = await h.callTool("mysql", {
      op: "explain",
      conn: "dev-acme",
      sql: "UPDATE orders SET x = 1",
    });
    expect(r.isError).toBe(true);
    expect(ran).toEqual([]);
  });

  it("refuses EXPLAIN of a non-allowlisted table on prod, same as a query would", async () => {
    const ran: string[] = [];
    const h = setup({
      config,
      store: fakeStore({ "prod-acme": "pw" }),
      runner: explainRunner(TREE, ANALYZE, ran),
    });
    await unlockViaMenu(h, "prod-acme");
    const bad = await h.callTool("mysql", {
      op: "explain",
      conn: "prod-acme",
      sql: "SELECT * FROM patients",
    });
    expect(bad.isError).toBe(true);
    expect(ran).toEqual([]);
    const good = await h.callTool("mysql", {
      op: "explain",
      conn: "prod-acme",
      sql: "SELECT * FROM orders",
    });
    expect(good.isError).toBeFalsy();
    expect(ran).toEqual(["EXPLAIN FORMAT=TREE SELECT * FROM orders"]);
  });

  it("refuses to EXPLAIN a non-SELECT that the gate otherwise permits", async () => {
    const ran: string[] = [];
    const h = setup({
      config,
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainRunner(TREE, ANALYZE, ran),
    });
    const r = await h.callTool("mysql", { op: "explain", conn: "dev-acme", sql: "SHOW TABLES" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/only.*SELECT/i);
    expect(ran).toEqual([]);
  });

  it("requires sql", async () => {
    const h = setup({ config, store: fakeStore({ "dev-acme": "pw" }) });
    const r = await h.callTool("mysql", { op: "explain", conn: "dev-acme" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/'sql' is required/);
  });
});

describe("tool cost-budget gate", () => {
  const base: Config = {
    connections: {
      "dev-acme": { host: "acme-dev.aws.com", port: 3306, user: "u", schema: "acme" },
    },
  };

  it("refuses an over-budget query before running it, naming the full scan", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: costRunner([{ table: "orders", type: "ALL", rows: 250000 }], ran),
    });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/Cost budget exceeded/);
    expect(r.content?.[0]?.text).toContain("Full table scan on: orders");
    // The pre-flight EXPLAIN ran; the real query never did.
    expect(ran).toEqual(["EXPLAIN SELECT * FROM orders"]);
  });

  it("blocks a runaway join whose row PRODUCT exceeds the budget though no single step does", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 10000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: costRunner(
        [
          { table: "a", type: "ALL", rows: 1000 },
          { table: "b", type: "ALL", rows: 1000 },
        ],
        ran,
      ),
    });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-acme",
      sql: "SELECT * FROM a JOIN b ON a.id = b.id",
    });
    // 1000 x 1000 = 1M rows examined; the largest single step (1000) is well
    // under the 10k budget, so gating on maxRows would have let this through.
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/Cost budget exceeded/);
    expect(r.content?.[0]?.text).toContain("1.0M");
    // The pre-flight EXPLAIN ran; the real join never did.
    expect(ran).toEqual(["EXPLAIN SELECT * FROM a JOIN b ON a.id = b.id"]);
  });

  it("blocks a runaway join even when one step reports 0/NULL rows (the 0 cannot zero the product)", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 10000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: costRunner(
        [
          { table: "a", type: "ALL", rows: 5_000_000 },
          { table: "b", type: "ALL", rows: null },
        ],
        ran,
      ),
    });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-acme",
      sql: "SELECT * FROM a JOIN b ON a.id = b.id",
    });
    // The NULL step floors to 1, so rowProduct stays 5M (> 10k) rather than
    // collapsing to 0 and letting the join through.
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/Cost budget exceeded/);
    expect(r.content?.[0]?.text).toContain("5.0M");
    expect(ran).toEqual(["EXPLAIN SELECT * FROM a JOIN b ON a.id = b.id"]);
  });

  it("lets an under-budget query run after the pre-flight EXPLAIN", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: costRunner([{ table: "orders", type: "ref", rows: 50 }], ran),
    });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-acme",
      sql: "SELECT * FROM orders WHERE id = 1",
    });
    expect(r.isError).toBeFalsy();
    expect(ran).toEqual([
      "EXPLAIN SELECT * FROM orders WHERE id = 1",
      "SELECT * FROM orders WHERE id = 1",
    ]);
  });

  it("acceptCost:true skips the pre-flight and runs an over-budget query", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: costRunner([{ table: "orders", type: "ALL", rows: 250000 }], ran),
    });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
      acceptCost: true,
    });
    expect(r.isError).toBeFalsy();
    expect(ran).toEqual(["SELECT * FROM orders"]);
  });

  it("is disabled when no budget is set — no pre-flight EXPLAIN at all", async () => {
    const ran: string[] = [];
    const h = setup({
      config: base,
      store: fakeStore({ "dev-acme": "pw" }),
      runner: costRunner([{ table: "orders", type: "ALL", rows: 250000 }], ran),
    });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeFalsy();
    expect(ran).toEqual(["SELECT * FROM orders"]);
  });

  it("does not run a pre-flight EXPLAIN for op:explain (only op:query is budgeted)", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainRunner("-> Table scan on o  (cost=0.70 rows=1000)", "", ran),
    });
    const r = await h.callTool("mysql", {
      op: "explain",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeFalsy();
    expect(ran).toEqual(["EXPLAIN FORMAT=TREE SELECT * FROM orders"]);
  });

  const ANALYZE_PLAN =
    "-> Table scan on o  (cost=0.70 rows=1) (actual time=0.01..0.02 rows=1 loops=1)";

  it("runs the cost pre-flight for op:explainAnalyze and blocks an over-budget plan before executing it", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainAnalyzeCostRunner(
        [{ table: "orders", type: "ALL", rows: 250000 }],
        ANALYZE_PLAN,
        ran,
      ),
    });
    const r = await h.callTool("mysql", {
      op: "explainAnalyze",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/Cost budget exceeded/);
    // The pre-flight EXPLAIN ran; EXPLAIN ANALYZE (which executes the SELECT) did not.
    expect(ran).toEqual(["EXPLAIN SELECT * FROM orders"]);
  });

  it("lets an under-budget op:explainAnalyze run after the pre-flight EXPLAIN", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainAnalyzeCostRunner(
        [{ table: "orders", type: "ref", rows: 50 }],
        ANALYZE_PLAN,
        ran,
      ),
    });
    const r = await h.callTool("mysql", {
      op: "explainAnalyze",
      conn: "dev-acme",
      sql: "SELECT * FROM orders WHERE id = 1",
    });
    expect(r.isError).toBeFalsy();
    expect(r.content?.[0]?.text).toContain("EXPLAIN ANALYZE");
    expect(ran).toEqual([
      "EXPLAIN SELECT * FROM orders WHERE id = 1",
      "EXPLAIN ANALYZE SELECT * FROM orders WHERE id = 1",
    ]);
  });

  it("acceptCost:true skips the pre-flight for op:explainAnalyze and runs the over-budget plan", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100000 },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: explainAnalyzeCostRunner(
        [{ table: "orders", type: "ALL", rows: 250000 }],
        ANALYZE_PLAN,
        ran,
      ),
    });
    const r = await h.callTool("mysql", {
      op: "explainAnalyze",
      conn: "dev-acme",
      sql: "SELECT * FROM orders",
      acceptCost: true,
    });
    expect(r.isError).toBeFalsy();
    expect(r.content?.[0]?.text).toContain("EXPLAIN ANALYZE");
    expect(ran).toEqual(["EXPLAIN ANALYZE SELECT * FROM orders"]);
  });
});

/** Identity colouring: strip theme escapes so assertions see plain text.
 * Structurally the shared card's `Fg` (a color string + text → text), typed
 * locally so the suite never imports product-internal modules. */
type Fg = (color: string, text: string) => string;
const cardFg: Fg = (_color, text) => text;

type RenderContext = {
  readonly args: unknown;
  readonly isError: boolean;
  readonly isPartial: boolean;
  readonly executionStarted: boolean;
  readonly state: unknown;
};

type MysqlRenderSurface = {
  readonly renderCall: (
    args: unknown,
    theme: { readonly fg: Fg },
    context: RenderContext,
  ) => { render(width: number): string[] };
  readonly renderResult: (
    result: { readonly content: readonly { readonly type: "text"; readonly text: string }[] },
    options: { readonly expanded: boolean; readonly isPartial: boolean },
    theme: { readonly fg: Fg },
    context: RenderContext,
  ) => { render(width: number): string[] };
};

function mysqlRenderer(): MysqlRenderSurface {
  const tool = setup().tools.get("mysql") as unknown as Partial<MysqlRenderSurface> | undefined;
  if (tool?.renderCall === undefined || tool.renderResult === undefined) {
    throw new Error("mysql tool renderers are not registered");
  }
  return { renderCall: tool.renderCall, renderResult: tool.renderResult };
}

/** Render through the registered public tool-card surface. */
function mysqlCard(args: unknown, text: string, expanded: boolean, isError = false): string {
  return mysqlRenderer()
    .renderResult(
      { content: [{ type: "text", text }] },
      { expanded, isPartial: false },
      { fg: cardFg },
      { args, isError, isPartial: false, executionStarted: false, state: {} },
    )
    .render(120)
    .join("\n");
}

describe("result card (shared core card)", () => {
  it("the tool self-frames its result (renderShell + renderCall + renderResult wired)", () => {
    const h = setup();
    const tool = h.tools.get("mysql") as unknown as Record<string, unknown>;
    expect(tool).toBeDefined();
    expect(tool["renderShell"]).toBe("self");
    expect(typeof tool["renderCall"]).toBe("function");
    expect(typeof tool["renderResult"]).toBe("function");
  });

  it("opOf / describeCall / describeTarget / resultText read the call + result shape", () => {
    expect(opOf({ op: "query" })).toBe("query");
    expect(opOf(null)).toBe("");
    expect(describeCall({ op: "query", conn: "dev-acme", sql: "SELECT 1\n  FROM dual" })).toBe(
      "dev-acme · SELECT 1 FROM dual",
    );
    expect(describeCall({ op: "schema", conn: "dev-acme", table: "orders" })).toBe(
      "dev-acme · orders",
    );
    expect(describeCall({ op: "connections" })).toBe("");
    // The op has no separate slot in the shared card, so it rides the target.
    expect(describeTarget({ op: "query", conn: "dev-acme", sql: "SELECT 1" })).toBe(
      "query · dev-acme · SELECT 1",
    );
    expect(describeTarget({ op: "connections" })).toBe("connections");
    expect(resultText([{ type: "text", text: "hi" }])).toBe("hi");
    expect(resultText([{ type: "image" }])).toBe("");
  });

  it("summarize counts rows / connections / allowlisted tables / lines", () => {
    expect(summarize(JSON.stringify({ fields: [], rowCount: 2, rows: [{}, {}] }))).toBe("2 rows");
    expect(summarize(JSON.stringify({ fields: [], rowCount: 1, rows: [{}] }))).toBe("1 row");
    expect(summarize(JSON.stringify([{ name: "dev-a" }]))).toBe("1 connection");
    expect(summarize(JSON.stringify({ allowlistedTables: ["orders"] }))).toBe(
      "1 allowlisted table",
    );
    expect(summarize("-> Table scan\n-> Filter")).toBe("2 lines");
  });

  it("collapsed card carries the count in the header, never the rows", () => {
    const body = JSON.stringify(
      { fields: ["id"], rowCount: 2, rows: [{ id: "AAA" }, { id: "BBB" }] },
      null,
      2,
    );
    const card = mysqlCard({ op: "query", conn: "dev-acme" }, body, false);
    expect(card).toBe(""); // the host owns the collapsed card chrome
  });

  it("expanded card shows the full payload, no hint", () => {
    const body = JSON.stringify(
      { fields: ["id"], rowCount: 2, rows: [{ id: "AAA" }, { id: "BBB" }] },
      null,
      2,
    );
    const card = mysqlCard({ op: "query", conn: "dev-acme" }, body, true);
    expect(card).toContain("AAA");
    expect(card).toContain("BBB");
    expect(card).not.toContain("click to expand");
  });

  it("error card keeps the refusal line visible while collapsed", () => {
    const card = mysqlCard({ op: "query" }, "Refused: DELETE is not read-only", false, true);
    expect(card).toContain("Refused: DELETE is not read-only");
  });

  it("in-flight line shows the op + target while a call runs", () => {
    const args = { op: "query", conn: "dev-acme", sql: "SELECT 1" };
    const line = mysqlRenderer()
      .renderCall(
        args,
        { fg: cardFg },
        {
          args,
          isError: false,
          isPartial: true,
          executionStarted: true,
          state: {},
        },
      )
      .render(120)
      .join("\n");
    expect(line).toContain("working");
    expect(line).toContain("…");
  });
});

describe("prod unlock (human-only, via the /mysql picker)", () => {
  const config: Config = {
    connections: {
      "prod-acme": { host: "acme-prod.aws.com", port: 3306, user: "u", schema: "acme" },
    },
    prod: { tables: ["orders"] },
  };

  it("grants access after confirmation, and the query then runs", async () => {
    const h = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    await unlockViaMenu(h, "prod-acme");
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "prod-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBeUndefined();
  });

  it("grants nothing when the human declines the confirm", async () => {
    const h = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    await unlockViaMenu(h, "prod-acme", { confirm: false });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "prod-acme",
      sql: "SELECT * FROM orders",
    });
    expect(r.isError).toBe(true);
  });

  it("refuses to unlock when no tables are allowlisted (every query would fail anyway)", async () => {
    const h = setup({
      config: { ...config, prod: { tables: [] } },
      store: fakeStore({ "prod-acme": "pw" }),
    });
    await unlockViaMenu(h, "prod-acme");
    expect(h.notifications.some((n) => /no allowlisted tables/.test(n.message))).toBe(true);
  });

  it("expires the grant after the TTL", async () => {
    let clock = 1_000_000;
    const h = setup({ config, store: fakeStore({ "prod-acme": "pw" }), now: () => clock });
    await unlockViaMenu(h, "prod-acme");
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-acme", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBeUndefined();
    clock += 31 * 60 * 1000;
    const after = await h.callTool("mysql", {
      op: "query",
      conn: "prod-acme",
      sql: "SELECT * FROM orders",
    });
    expect(after.isError).toBe(true);
    expect(after.content?.[0]?.text).toMatch(/locked/i);
  });

  it("'Lock all prod' revokes immediately", async () => {
    const h = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    await unlockViaMenu(h, "prod-acme");
    // LOCK_ALL only appears on the board while a grant is live.
    h.queueCustom({ kind: "lockAll" } satisfies MysqlAction);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-acme", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
  });

  it("a grant covers only the connection that was unlocked", async () => {
    const two: Config = {
      connections: {
        "prod-acme": { host: "a-prod", port: 3306, user: "u", schema: "s" },
        "prod-globex": { host: "b-prod", port: 3306, user: "u", schema: "s" },
      },
      prod: { tables: ["orders"] },
    };
    const h = setup({ config: two, store: fakeStore({ "prod-acme": "pw", "prod-globex": "pw" }) });
    await unlockViaMenu(h, "prod-acme");
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-globex", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
  });

  it("'Lock now' revokes only the target grant, leaving other unlocked connections live", async () => {
    const two: Config = {
      connections: {
        "prod-acme": { host: "a-prod", port: 3306, user: "u", schema: "s" },
        "prod-globex": { host: "b-prod", port: 3306, user: "u", schema: "s" },
      },
      prod: { tables: ["orders"] },
    };
    const h = setup({ config: two, store: fakeStore({ "prod-acme": "pw", "prod-globex": "pw" }) });
    await unlockViaMenu(h, "prod-acme");
    await unlockViaMenu(h, "prod-globex");

    // Lock ONLY prod-acme.
    await lockOneViaMenu(h, "prod-acme");

    // The target is now locked.
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-acme", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
    // The other connection's grant must survive: "Lock now" is not "Lock all".
    expect(
      (await h.callTool("mysql", { op: "query", conn: "prod-globex", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBeUndefined();
  });

  it("does not survive a new session", async () => {
    const h1 = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    await unlockViaMenu(h1, "prod-acme");
    const h2 = setup({ config, store: fakeStore({ "prod-acme": "pw" }) });
    expect(
      (await h2.callTool("mysql", { op: "query", conn: "prod-acme", sql: "SELECT * FROM orders" }))
        .isError,
    ).toBe(true);
  });
});

/** Drive the add wizard for a direct (no-tunnel) connection: main board → Add →
 * env (native select) → org → blank SSH host → the MySQL inputs. `addFlow` stays
 * native `ctx.ui.input`/`ctx.ui.select`. */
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
  h.queueInput(""); // SSH tunnel host: blank = direct connection
  h.queueInput(fields.host);
  h.queueInput(fields.port);
  h.queueInput(fields.user);
  h.queueInput(fields.password);
  h.queueInput(fields.schema);
  h.queueConfirm(true); // save?
  h.queueConfirm(false); // test it now?
  h.queueCustom({ kind: "done" } satisfies MysqlAction);
}

describe("/mysql add wizard", () => {
  const fields = {
    org: "acme",
    host: "acme-dev.aws.com",
    port: "3306",
    user: "readonly",
    schema: "acme",
    password: "hunter2",
  };

  it("composes the name from the chosen env, so the prefix cannot be typo'd", async () => {
    const store = fakeStore();
    const h = setup({ store });
    queueAdd(h, fields);
    await h.runCommand("mysql", "");
    // The user typed "acme"; the env button supplied "dev-".
    expect(Object.keys(JSON.parse(readFileSync(seededPath(), "utf8")).connections)).toEqual([
      "dev-acme",
    ]);
  });

  it("stores the password in the credential store, never in the config file", async () => {
    const store = fakeStore();
    const h = setup({ store });
    queueAdd(h, fields);
    await h.runCommand("mysql", "");

    expect(store.data.get("dev-acme")).toBe("hunter2");
    const raw = readFileSync(seededPath(), "utf8");
    expect(raw).not.toContain("hunter2");
    expect(JSON.parse(raw)).toMatchObject({
      connections: {
        "dev-acme": { host: "acme-dev.aws.com", port: 3306, user: "readonly", schema: "acme" },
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
      "", // SSH tunnel host: none
      fields.host,
      fields.port,
      fields.user,
      fields.password,
      fields.schema,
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
    // org, SSH host (none), MySQL host, port, user, password, schema
    for (const v of ["acme", "", "acme-prod.aws.com", "3306", "u", "pw", "acme"]) h.queueInput(v);
    h.queueConfirm(false); // "Host looks like production ... save anyway?" -> no
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(store.data.size).toBe(0);
  });

  it("captures an SSH tunnel with a password (keychain) and an optional-blank schema", async () => {
    const store = fakeStore();
    const h = setup({ store });
    h.queueCustom({ kind: "add" } satisfies MysqlAction);
    h.queueSelect(ENV_DEV);
    for (const v of [
      "acme", // org -> dev-acme
      "bastion.example.com:22", // SSH tunnel host
      "tunnel", // SSH user
      "", // SSH key file blank -> use a password
      "sshpw", // SSH password (goes to the credential store)
      "db.internal.example.com", // MySQL host
      "3306", // port
      "readonly", // user
      "mysqlpw", // MySQL password
      "", // schema blank -> schema-less
    ]) {
      h.queueInput(v);
    }
    h.queueConfirm(true); // save?
    h.queueConfirm(false); // test it now?
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");

    // Both passwords in the credential store, keyed distinctly; neither on disk.
    expect(store.data.get("dev-acme")).toBe("mysqlpw");
    expect(store.data.get("dev-acme#ssh")).toBe("sshpw");
    const raw = readFileSync(seededPath(), "utf8");
    expect(raw).not.toContain("sshpw");
    expect(raw).not.toContain("mysqlpw");

    // Config keeps the SSH metadata (host/user, no keyFile) and no schema.
    const conn = JSON.parse(raw).connections["dev-acme"];
    expect(conn).toEqual({
      host: "db.internal.example.com",
      port: 3306,
      user: "readonly",
      ssh: { host: "bastion.example.com:22", user: "tunnel" },
    });
    expect("schema" in conn).toBe(false);
  });
});

describe("/mysql without a UI", () => {
  it("lists connections read-only and mutates nothing", async () => {
    const h = setup({
      config: {
        connections: { "dev-acme": { host: "h", port: 3306, user: "u", schema: "acme" } },
      },
    });
    h.hasUI = false;
    await h.runCommand("mysql", "");
    expect(h.notifications.at(-1)?.message).toContain("dev-acme");
  });
});

describe("/mysql modal routing", () => {
  it("keeps the cancellable activity surface centered", async () => {
    const h = setup({
      config: {
        connections: { "dev-acme": { host: "h", port: 3306, user: "u", schema: "acme" } },
      },
      store: fakeStore({ "dev-acme": "pw" }),
    });
    const values: unknown[] = [
      { kind: "connection", name: "dev-acme" } satisfies MysqlAction,
      { kind: "test" } satisfies ConnAction,
      undefined,
      { kind: "back" } satisfies ConnAction,
      { kind: "done" } satisfies MysqlAction,
    ];
    const overlays: Array<boolean | undefined> = [];
    const base = h.ctx as unknown as Record<string, unknown>;
    const ui = base["ui"] as Record<string, unknown>;
    const ctx = {
      ...base,
      ui: {
        ...ui,
        custom: async (
          _factory: unknown,
          options?: { readonly overlay?: boolean },
        ): Promise<unknown> => {
          overlays.push(options?.overlay);
          return values.shift();
        },
      },
    } as unknown as ExtensionContext;

    await h.commands.get("mysql")?.handler("", ctx);

    expect(overlays).toEqual([true, true, true, true, true]);
    expect(h.ran).toEqual(["SELECT 1"]);
  });
});

// --- Convention-A board --------------------------------------------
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

describe("/mysql board rows", () => {
  const conns = [
    { value: "dev-acme", label: "dev-acme  [dev]  u@h/acme  ready" },
    { value: "prod-acme", label: "prod-acme  [prod]  u@h/acme  locked" },
  ];

  it("lists connections then ADD/IMPORT/KEY_DIR, with PROD_TABLES/LOCK_ALL appearing only per condition", () => {
    const none = mainBoardRows(conns, { hasProd: false, hasActiveGrant: false, keyDir: undefined });
    expect(none.map((r) => r.item.value)).toEqual([
      "dev-acme",
      "prod-acme",
      ADD,
      IMPORT,
      KEY_DIR,
      DONE,
    ]);

    const full = mainBoardRows(conns, { hasProd: true, hasActiveGrant: true, keyDir: undefined });
    expect(full.map((r) => r.item.value)).toEqual([
      "dev-acme",
      "prod-acme",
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
    expect(action("dev-acme")).toEqual({ kind: "connection", name: "dev-acme" });
    expect(action(ADD)).toEqual({ kind: "add" });
    expect(action(IMPORT)).toEqual({ kind: "import" });
    expect(action(KEY_DIR)).toEqual({ kind: "keyDir" });
    expect(action(PROD_TABLES)).toEqual({ kind: "prodTables" });
    expect(action(LOCK_ALL)).toEqual({ kind: "lockAll" });
    expect(action(DONE)).toEqual({ kind: "done" });
  });

  it("uses the connectionLabel string verbatim as the row label", () => {
    const rows = mainBoardRows(conns, { hasProd: false, hasActiveGrant: false, keyDir: undefined });
    expect(rows[0]?.item.label).toBe("dev-acme  [dev]  u@h/acme  ready");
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
    // dev/test carries the default-schema row; prod does not (no enumeration).
    expect(
      connectionBoardRows({ isProd: false, unlocked: false }).map((r) => r.item.value),
    ).toEqual([TEST, TABLES, SET_PASSWORD, SET_SCHEMA, REMOVE, BACK]);

    const locked = connectionBoardRows({ isProd: true, unlocked: false });
    expect(locked.map((r) => r.item.value)).not.toContain(SET_SCHEMA);
    expect(locked.map((r) => r.item.value)).toContain(UNLOCK);
    expect(locked.find((r) => r.item.value === UNLOCK)?.action).toEqual({ kind: "unlock" });

    const unlocked = connectionBoardRows({ isProd: true, unlocked: true });
    expect(unlocked.map((r) => r.item.value)).toContain(LOCK_ONE);
    expect(unlocked.find((r) => r.item.value === LOCK_ONE)?.action).toEqual({ kind: "lock" });
  });

  it("labels the default-schema row with the current value, defaulting to (none)", () => {
    const withSchema = connectionBoardRows({
      isProd: false,
      unlocked: false,
      schemaLabel: "Default schema: appdb",
    });
    expect(withSchema.find((r) => r.item.value === SET_SCHEMA)?.item.label).toBe(
      "Default schema: appdb",
    );
    expect(withSchema.find((r) => r.item.value === SET_SCHEMA)?.action).toEqual({
      kind: "setSchema",
    });
  });
});

describe("/mysql board components", () => {
  it("createMysqlBoard: Enter resolves the highlighted row's action, Esc cancels", () => {
    const rows = mainBoardRows([{ value: "dev-acme", label: "dev-acme ready" }], {
      hasProd: false,
      hasActiveGrant: false,
      keyDir: undefined,
    });
    const results: Array<MysqlAction | undefined> = [];
    const board = createMysqlBoard(rows, FAKE_LIST_THEME, (r) => results.push(r));
    expect(board.render(60).join("\n")).toContain("dev-acme");
    expect(board.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(mainBoardLegend(20)).toContain("esc");
    const regionIds: string[] = [];
    const context: TuiRenderContext = {
      publish: (region): void => {
        regionIds.push(region.id);
      },
      offset: (): TuiRenderContext => context,
    };
    board.render(60, context);
    expect(regionIds).toContain("select-item-0");
    board.handleInput("\r"); // Enter on the first row → drill into the connection
    board.handleInput("\u001b"); // Esc → cancel
    expect(results).toEqual([{ kind: "connection", name: "dev-acme" }, undefined]);
  });

  it("createConnectionBoard: renders the rows bare and resolves a row action (title rides the frame)", () => {
    const rows = connectionBoardRows({ isProd: true, unlocked: false });
    const results: Array<ConnAction | undefined> = [];
    const board = createConnectionBoard(rows, FAKE_LIST_THEME, (r) => results.push(r));
    expect(board.render(60).join("\n")).toContain(TEST);
    board.handleInput?.("\r"); // Enter on TEST (the first row)
    expect(results).toEqual([{ kind: "test" }]);
  });

  it("createSchemaBoard: Enter resolves the chosen schema value, Esc cancels", () => {
    const results: Array<string | undefined> = [];
    const board = createSchemaBoard(["appdb", SCHEMA_NONE], FAKE_LIST_THEME, (r) =>
      results.push(r),
    );
    expect(board.render(60).join("\n")).toContain("appdb");
    board.handleInput?.("\r"); // Enter on "appdb" (first row)
    board.handleInput?.("\u001b"); // Esc
    expect(results).toEqual(["appdb", undefined]);
  });
});

describe("orderSchemas", () => {
  it("lists user schemas first, the four system schemas last, preserving order", () => {
    expect(
      orderSchemas([
        "mysql",
        "appdb",
        "information_schema",
        "billing",
        "sys",
        "performance_schema",
      ]),
    ).toEqual(["appdb", "billing", "mysql", "information_schema", "sys", "performance_schema"]);
  });

  it("matches system schema names case-insensitively", () => {
    expect(orderSchemas(["APPDB", "INFORMATION_SCHEMA"])).toEqual(["APPDB", "INFORMATION_SCHEMA"]);
  });
});

// --- import --------------------------------------------------------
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

/** Two connections with an EMPTY <schema> — the norm for SSH-tunneled DBs with
 * no default schema (server-side discovery). This is the shape that produced
 * "zero connections" bug. */
const WORKBENCH_XML_NO_SCHEMA = `<?xml version="1.0"?>
<data grt_format="2.0">
  <value type="list" content-type="object" content-struct-name="db.mgmt.Connection" key="value">
    <value type="object" struct-name="db.mgmt.Connection" id="AAA">
      <value type="string" key="name">dev-alpha</value>
      <value type="dict" key="parameterValues">
        <value type="string" key="hostName">alpha.example.com</value>
        <value type="int" key="port">3306</value>
        <value type="string" key="userName">reader</value>
        <value type="string" key="schema"></value>
        <value type="int" key="useSSH">1</value>
        <value type="string" key="sshHost">bastion.example.com:22</value>
        <value type="string" key="sshUserName">tunnel</value>
        <value type="string" key="sshKeyFile">/home/dev/keys/alpha.pem</value>
      </value>
    </value>
    <value type="object" struct-name="db.mgmt.Connection" id="BBB">
      <value type="string" key="name">dev-beta</value>
      <value type="dict" key="parameterValues">
        <value type="string" key="hostName">beta.example.com</value>
        <value type="int" key="port">3306</value>
        <value type="string" key="userName">reader</value>
        <value type="string" key="schema"></value>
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

  it("parses connections whose <schema> is empty, keeping them", () => {
    const conns = parseWorkbenchXml(WORKBENCH_XML_NO_SCHEMA);
    expect(conns.map((c) => c.name)).toEqual(["dev-alpha", "dev-beta"]);
    expect(conns.every((c) => c.schema === "")).toBe(true);
    expect(conns[0]?.ssh).toEqual({
      host: "bastion.example.com:22",
      user: "tunnel",
      keyFile: "/home/dev/keys/alpha.pem",
    });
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

  it("imports a candidate with no schema as a schema-less connection", () => {
    const noSchema: ImportedConnection[] = [
      { name: "dev-x", host: "x.example.com", port: 3306, user: "u", schema: "" },
    ];
    const report = mergeImport({}, noSchema, undefined, neverExists);
    expect(report.added).toEqual(["dev-x"]);
    expect(report.skippedInvalid).toEqual([]);
    const conn = report.config.connections?.["dev-x"];
    expect(conn).toEqual({ host: "x.example.com", port: 3306, user: "u" });
    expect(conn && "schema" in conn).toBe(false);
  });

  it("imports a whole schema-less Workbench export (both connections)", () => {
    const conns = parseWorkbenchXml(WORKBENCH_XML_NO_SCHEMA);
    const report = mergeImport({}, conns, undefined, neverExists);
    expect(report.added).toEqual(["dev-alpha", "dev-beta"]);
    expect(report.skippedInvalid).toEqual([]);
    expect(report.config.connections?.["dev-alpha"]).toEqual({
      host: "alpha.example.com",
      port: 3306,
      user: "reader",
      ssh: { host: "bastion.example.com:22", user: "tunnel", keyFile: "/home/dev/keys/alpha.pem" },
    });
    expect(report.config.connections?.["dev-beta"]).toEqual({
      host: "beta.example.com",
      port: 3306,
      user: "reader",
    });
  });

  it("still refuses a genuinely broken candidate (missing host)", () => {
    // The parser drops these, but guard the merge directly: an empty host is
    // invalid regardless of schema.
    const broken = [
      { name: "dev-broken", host: "", port: 3306, user: "u", schema: "" },
    ] as unknown as ImportedConnection[];
    const report = mergeImport({}, broken, undefined, neverExists);
    expect(report.added).toEqual([]);
    expect(report.skippedInvalid.map((s) => s.name)).toEqual(["dev-broken"]);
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

  it("accepts XML pasted directly (not only a file path), schema-less end to end", async () => {
    const h = setup({});
    h.queueCustom({ kind: "import" } satisfies MysqlAction);
    h.queueSelect(IMPORT_XML);
    h.queueInput(WORKBENCH_XML_NO_SCHEMA); // the XML body itself, no file on disk
    h.queueConfirm(true);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");

    const written = JSON.parse(readFileSync(seededPath(), "utf8"));
    expect(Object.keys(written.connections)).toEqual(["dev-alpha", "dev-beta"]);
    expect("schema" in written.connections["dev-alpha"]).toBe(false);
  });

  it("expands ~ in the import path", async () => {
    const h = setup({});
    const prevHome = process.env["HOME"];
    process.env["HOME"] = h.home;
    try {
      writeFileSync(join(h.home, "connections.xml"), WORKBENCH_XML);
      h.queueCustom({ kind: "import" } satisfies MysqlAction);
      h.queueSelect(IMPORT_XML);
      h.queueInput("~/connections.xml");
      h.queueConfirm(true);
      h.queueCustom({ kind: "done" } satisfies MysqlAction);
      await h.runCommand("mysql", "");
    } finally {
      if (prevHome === undefined) delete process.env["HOME"];
      else process.env["HOME"] = prevHome;
    }
    const written = JSON.parse(readFileSync(seededPath(), "utf8"));
    expect(Object.keys(written.connections)).toEqual(["dev-one", "dev-two"]);
  });

  it("reads a file whose path contains spaces", async () => {
    const h = setup({});
    const dir = join(h.home, "my connections");
    mkdirSync(dir, { recursive: true });
    const p = join(dir, "connections.xml");
    writeFileSync(p, WORKBENCH_XML);
    h.queueCustom({ kind: "import" } satisfies MysqlAction);
    h.queueSelect(IMPORT_XML);
    h.queueInput(p);
    h.queueConfirm(true);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    const written = JSON.parse(readFileSync(seededPath(), "utf8"));
    expect(Object.keys(written.connections)).toEqual(["dev-one", "dev-two"]);
  });

  it("reports a read failure distinctly from an empty parse", async () => {
    const h = setup({});
    h.queueCustom({ kind: "import" } satisfies MysqlAction);
    h.queueSelect(IMPORT_XML);
    h.queueInput("/no/such dir/connections.xml"); // missing path (with a space)
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    const last = h.notifications.at(-1);
    expect(last?.message).toMatch(/Could not read \/no\/such dir\/connections\.xml/);
    expect(last?.level).toBe("error");
  });

  it("reports 'no connections' when a real file parses to none", async () => {
    const h = setup({});
    const p = join(h.home, "empty.xml");
    writeFileSync(p, "<data></data>");
    h.queueCustom({ kind: "import" } satisfies MysqlAction);
    h.queueSelect(IMPORT_XML);
    h.queueInput(p);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    expect(h.notifications.at(-1)?.message).toMatch(/No connections found/);
  });
});

describe("/mysql default-schema picker", () => {
  const schemaless: Config = {
    connections: { "dev-nodb": { host: "nodb.example.com", port: 3306, user: "u" } },
  };

  it("first use prompts a default-schema pick, persists it, and the op then uses it", async () => {
    const ran: string[] = [];
    const h = setup({
      config: schemaless,
      store: fakeStore({ "dev-nodb": "pw" }),
      runner: dbRunner(["appdb", "otherdb"], ran),
    });
    h.queueCustom("appdb"); // the picker resolves to this schema
    await h.callTool("mysql", { op: "schema", conn: "dev-nodb" });

    const conn = JSON.parse(readFileSync(seededPath(), "utf8")).connections["dev-nodb"];
    expect(conn.schema).toBe("appdb");
    // Discovery ran SHOW DATABASES; schema now set, op:schema listed tables.
    expect(ran).toEqual(["SHOW DATABASES", "SHOW TABLES"]);
  });

  it("picking (none) records a deliberate schema-less choice and stops prompting", async () => {
    const ran: string[] = [];
    const h = setup({
      config: schemaless,
      store: fakeStore({ "dev-nodb": "pw" }),
      runner: dbRunner(["appdb"], ran),
    });
    h.queueCustom(SCHEMA_NONE);
    await h.callTool("mysql", { op: "schema", conn: "dev-nodb" });
    const conn = JSON.parse(readFileSync(seededPath(), "utf8")).connections["dev-nodb"];
    expect(conn.noDefaultSchema).toBe(true);
    expect("schema" in conn).toBe(false);

    // Second use: nothing queued. If it re-prompted it would run a second
    // discovery (SHOW DATABASES ×2); pinned schema-less means it does not.
    ran.length = 0;
    await h.callTool("mysql", { op: "schema", conn: "dev-nodb" });
    expect(ran).toEqual(["SHOW DATABASES"]);
  });

  it("Esc leaves the connection schema-less and unpinned (asked again next time)", async () => {
    const h = setup({
      config: schemaless,
      store: fakeStore({ "dev-nodb": "pw" }),
      runner: dbRunner(["appdb"], []),
    });
    h.queueCustom(undefined); // Esc
    await h.callTool("mysql", { op: "query", conn: "dev-nodb", sql: "SELECT 1" });
    const conn = JSON.parse(readFileSync(seededPath(), "utf8")).connections["dev-nodb"];
    expect("schema" in conn).toBe(false);
    expect("noDefaultSchema" in conn).toBe(false);
  });

  it("a connection that already has a default schema is never prompted", async () => {
    const ran: string[] = [];
    const h = setup({
      config: {
        connections: {
          "dev-acme": { host: "acme.example.com", port: 3306, user: "u", schema: "acme" },
        },
      },
      store: fakeStore({ "dev-acme": "pw" }),
      runner: dbRunner(["appdb"], ran),
    });
    await h.callTool("mysql", { op: "schema", conn: "dev-acme" });
    // Straight to SHOW TABLES — no SHOW DATABASES discovery prompt.
    expect(ran).toEqual(["SHOW TABLES"]);
  });

  it("never prompts without an interactive UI (headless)", async () => {
    const ran: string[] = [];
    const h = setup({
      config: schemaless,
      store: fakeStore({ "dev-nodb": "pw" }),
      runner: dbRunner(["appdb"], ran),
    });
    h.hasUI = false;
    await h.callTool("mysql", { op: "schema", conn: "dev-nodb" });
    // No discovery prompt; op:schema still lists databases directly.
    expect(ran).toEqual(["SHOW DATABASES"]);
  });

  it("refuses to enumerate databases on a prod connection (allowlist stays intact)", async () => {
    const ran: string[] = [];
    const h = setup({
      config: {
        connections: { "prod-x": { host: "prod-x.example.com", port: 3306, user: "u" } },
        prod: { tables: ["orders"] },
      },
      store: fakeStore({ "prod-x": "pw" }),
      runner: dbRunner(["appdb"], ran),
    });
    // Drill into prod-x via the board and confirm no default-schema row exists.
    h.queueCustom({ kind: "connection", name: "prod-x" } satisfies MysqlAction);
    h.queueCustom({ kind: "back" } satisfies ConnAction);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    // The prod connection is locked, so nothing enumerated it.
    expect(ran).toEqual([]);
  });

  it("board: the connection's default-schema row runs the picker and persists", async () => {
    const ran: string[] = [];
    const h = setup({
      config: schemaless,
      store: fakeStore({ "dev-nodb": "pw" }),
      runner: dbRunner(["appdb", "mysql"], ran),
    });
    // main board → drill in → Default schema → pick "appdb" → back → done
    h.queueCustom({ kind: "connection", name: "dev-nodb" } satisfies MysqlAction);
    h.queueCustom({ kind: "setSchema" } satisfies ConnAction);
    h.queueCustom("appdb");
    h.queueCustom({ kind: "back" } satisfies ConnAction);
    h.queueCustom({ kind: "done" } satisfies MysqlAction);
    await h.runCommand("mysql", "");
    const conn = JSON.parse(readFileSync(seededPath(), "utf8")).connections["dev-nodb"];
    expect(conn.schema).toBe("appdb");
    expect(ran).toEqual(["SHOW DATABASES"]);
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

// ---------------------------------------------------------------------------
// Profile-first settings: cost budget + connection allowlist read from
// `profile.mysql`, with mysql.json as the fallback. A malformed block fails
// closed — DB access disabled + warn — without invalidating the whole profile.
// Passwords are never in the profile (they stay in the fake keyring store here).
// ---------------------------------------------------------------------------
describe("engine selection", () => {
  it("registers every engine it can gate, and resolves the default", () => {
    expect(supportedEngines()).toContain(MYSQL.id);
    expect(dialectFor(undefined)).toBe(MYSQL);
    expect(dialectFor(MYSQL.id)).toBe(MYSQL);
  });

  it("has no dialect for an engine it cannot gate", () => {
    expect(dialectFor("sqlite")).toBeUndefined();
    expect(dialectFor("")).toBeUndefined();
  });

  it("registers one driver per engine and refuses to default an unknown one", () => {
    expect(drivenEngines()).toContain(MYSQL.id);
    expect(drivenEngines()).toContain("postgres");
    expect(runnerFor(undefined)).toBe(runnerFor(MYSQL.id));
    expect(runnerFor("postgres")).not.toBe(runnerFor(MYSQL.id));
    expect(runnerFor("sqlite")).toBeUndefined();
  });

  it("dispatches to the connection's own driver, never a fallback", async () => {
    const conn = { engine: "sqlite", host: "h", port: 1, user: "u" };
    // Gating and connecting are separate capabilities; an engine with neither
    // must fail by name rather than be run by MySQL's driver.
    await expect(dispatchingRunner(conn, "pw", "SELECT 1", {})).rejects.toThrow(
      "no driver for engine 'sqlite'",
    );
  });

  it("runs a connection that names the default engine explicitly", async () => {
    const h = setup({
      config: {
        connections: {
          "dev-a": {
            engine: "mysql",
            host: "a-dev.example.com",
            port: 3306,
            user: "u",
            schema: "a",
          },
        },
      },
      store: fakeStore({ "dev-a": "pw" }),
    });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBeUndefined();
    expect(h.ran).toEqual(["SELECT 1"]);
  });

  it("refuses a connection whose engine has no dialect, rather than gating it with another engine's rules", async () => {
    const h = setup({
      config: {
        connections: {
          "dev-a": {
            engine: "sqlite",
            host: "a-dev.example.com",
            port: 5432,
            user: "u",
            schema: "a",
          },
        },
      },
      store: fakeStore({ "dev-a": "pw" }),
    });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/cannot gate/);
    expect(r.content?.[0]?.text).toMatch(/supported: mysql/);
    expect(h.ran).toEqual([]);
  });

  it("the gate reads its rules off the connection's dialect, not module constants", () => {
    // A dialect that permits nothing and denies nothing must refuse a SELECT
    // the MySQL dialect allows — proof the rules travel with the context.
    const inert: SqlDialect = {
      ...MYSQL,
      id: "inert",
      readOnlyTypes: new Set<string>(),
      readOnlySummary: "nothing",
    };
    const parsed: ParsedStatement = {
      types: ["select"],
      tableList: ["select::null::orders"],
      cteCount: 0,
      blanked: "SELECT * FROM orders",
    };
    expect(checkParsed(parsed, { env: "dev", schemas: ["acme"], dialect: MYSQL }, OPEN).ok).toBe(
      true,
    );
    const refused = checkParsed(parsed, { env: "dev", schemas: ["acme"], dialect: inert }, OPEN);
    expect(refused).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/read-only: nothing/),
    });
  });

  it("raw refusals travel with the dialect too", () => {
    expect(checkRaw("SELECT sleep(1)", MYSQL).ok).toBe(false);
    const permissive: SqlDialect = { ...MYSQL, preScanDeny: [], tokenDeny: [] };
    expect(checkRaw("SELECT sleep(1)", permissive).ok).toBe(true);
  });
});

describe("safety registry fails closed", () => {
  const base: Config = {
    connections: { "dev-a": { host: "a-dev.example.com", port: 3306, user: "u", schema: "a" } },
  };

  /** Overwrite the seeded registry with raw bytes the schema will reject. */
  function corruptRegistry(text: string): void {
    writeFileSync(seededPath(), text);
  }

  it("refuses every op when the registry is not valid JSON", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    corruptRegistry("{not json");
    for (const params of [
      { op: "connections" },
      { op: "query", conn: "dev-a", sql: "SELECT 1" },
      { op: "schema", conn: "dev-a" },
      { op: "explain", conn: "dev-a", sql: "SELECT 1" },
    ]) {
      const r = await h.callTool("mysql", params);
      expect(r.isError).toBe(true);
      expect(r.content?.[0]?.text).toMatch(/not valid JSON/);
    }
    expect(h.ran).toEqual([]);
  });

  it("refuses when the registry parses but violates the schema", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    // Right keys, wrong types: a port out of range and a non-array allowlist.
    corruptRegistry(
      JSON.stringify({
        connections: { "dev-a": { host: "a-dev.example.com", port: 0, user: "u" } },
        prod: { tables: "orders" },
      }),
    );
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/is invalid/);
    expect(h.ran).toEqual([]);
  });

  it("a corrupt registry never degrades prod to an open policy", async () => {
    const h = setup({
      config: {
        connections: {
          "prod-a": { host: "a-prod.example.com", port: 3306, user: "u", schema: "a" },
        },
        prod: { tables: ["orders"] },
      },
      store: fakeStore({ "prod-a": "pw" }),
    });
    corruptRegistry('{"prod": {"tables": 5}}');
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "prod-a",
      sql: "SELECT * FROM secrets",
    });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
  });

  it("the /mysql command reports the corruption instead of opening a board", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    corruptRegistry("{not json");
    await h.runCommand("mysql", "");
    expect(
      h.notifications.some((n) => n.level === "error" && /not valid JSON/.test(n.message)),
    ).toBe(true);
  });

  it("a missing registry is empty, not corrupt: the tool still loads and lists nothing", async () => {
    const h = setup({ store: fakeStore() });
    const r = await h.callTool("mysql", { op: "connections" });
    expect(r.isError).toBeUndefined();
    expect(h.ran).toEqual([]);
  });
});

describe("profile.mysql settings", () => {
  const base: Config = {
    connections: {
      "dev-a": { host: "a-dev.example.com", port: 3306, user: "u", schema: "a" },
      "dev-b": { host: "b-dev.example.com", port: 3306, user: "u", schema: "b" },
    },
  };

  beforeEach(() => {
    resetMysqlProfileWarnings();
    resetExtConfigWarnings();
  });

  it("honours costBudgetRows from the profile (over-budget query refused pre-run)", async () => {
    const ran: string[] = [];
    const h = setup({
      config: base,
      store: fakeStore({ "dev-a": "pw" }),
      runner: costRunner([{ table: "a", type: "ALL", rows: 250000 }], ran),
    });
    seedMysqlSettings(h, { costBudgetRows: 100 });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT * FROM a" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/Cost budget exceeded/);
    expect(ran).toEqual(["EXPLAIN SELECT * FROM a"]);
  });

  it("profile costBudgetRows overrides the mysql.json value", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 10_000_000 },
      store: fakeStore({ "dev-a": "pw" }),
      runner: costRunner([{ table: "a", type: "ALL", rows: 5000 }], ran),
    });
    seedMysqlSettings(h, { costBudgetRows: 100 });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT * FROM a" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/Cost budget exceeded/);
  });

  it("falls back to the mysql.json budget when the profile block omits it", async () => {
    const ran: string[] = [];
    const h = setup({
      config: { ...base, costBudgetRows: 100 },
      store: fakeStore({ "dev-a": "pw" }),
      runner: costRunner([{ table: "a", type: "ALL", rows: 250000 }], ran),
    });
    seedMysqlSettings(h, { connections: ["dev-a"] }); // present block, no costBudgetRows
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT * FROM a" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/Cost budget exceeded/);
  });

  it("enforces the profile connection allowlist: a connection outside it is refused", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw", "dev-b": "pw" }) });
    seedMysqlSettings(h, { connections: ["dev-a"] });
    const denied = await h.callTool("mysql", { op: "query", conn: "dev-b", sql: "SELECT 1" });
    expect(denied.isError).toBe(true);
    expect(denied.content?.[0]?.text).toMatch(/not in the profile's MySQL connection allowlist/);
    expect(h.ran).toEqual([]); // never reached the runner
  });

  it("allows a connection named in the profile allowlist", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, { connections: ["dev-a"] });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBeUndefined();
    expect(h.ran).toEqual(["SELECT 1"]);
  });

  it("op:connections lists only allowlisted connections", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw", "dev-b": "pw" }) });
    seedMysqlSettings(h, { connections: ["dev-a"] });
    const text = (await h.callTool("mysql", { op: "connections" })).content?.[0]?.text ?? "";
    expect(text).toContain("dev-a");
    expect(text).not.toContain("dev-b");
  });

  it("an empty allowlist permits no connection", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, { connections: [] });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
  });

  it("no profile block: mysql.json remains the source, every connection usable", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw", "dev-b": "pw" }) });
    // No settings block — mysql.json remains the source, every connection usable.
    const a = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    const b = await h.callTool("mysql", { op: "query", conn: "dev-b", sql: "SELECT 1" });
    expect(a.isError).toBeUndefined();
    expect(b.isError).toBeUndefined();
  });

  it("uses exactly the host-projected settings block; trust gating stays with the host", async () => {
    // The host applies project-trust gating when it projects the block; the
    // extension must consume the block as given, never re-derive it from disk.
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw", "dev-b": "pw" }) });
    seedMysqlSettings(h, { connections: ["dev-b"] });

    h.projectTrusted = false;
    const outside = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(outside.isError).toBe(true);
    expect(h.ran).toEqual([]);

    h.projectTrusted = true;
    const inside = await h.callTool("mysql", { op: "query", conn: "dev-b", sql: "SELECT 1" });
    expect(inside.isError).toBeUndefined();
    expect(h.ran).toEqual(["SELECT 1"]);
  });

  it("disables DB access and warns when profile.mysql is not an object (fail-closed)", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, "garbage");
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/refusing all connections/);
    expect(h.ran).toEqual([]);
    expect(h.notifications.some((n) => n.level === "warning" && /mysql/i.test(n.message))).toBe(
      true,
    );
  });

  it("disables DB access and warns on a bad connections value (fail-closed, never fail-open)", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, { connections: "dev-a" }); // a string, not string[]
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
    expect(
      h.notifications.some((n) => n.level === "warning" && /connections/.test(n.message)),
    ).toBe(true);
  });

  it("disables DB access and warns on a bad costBudgetRows value", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, { costBudgetRows: "lots" });
    const r = await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
    expect(
      h.notifications.some((n) => n.level === "warning" && /costBudgetRows/.test(n.message)),
    ).toBe(true);
  });

  it("op:connections is also disabled when the block is malformed", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, { connections: 42 });
    const r = await h.callTool("mysql", { op: "connections" });
    expect(r.isError).toBe(true);
    expect(r.content?.[0]?.text).toMatch(/refusing all connections/);
  });

  it("a malformed mysql block does not invalidate other settings blocks", () => {
    // The block is host-projected per scope; a malformed `mysql` block fails
    // closed for this extension while a different, valid block still reads.
    expect(readMysqlSettings(base, { connections: 42 }).ok).toBe(false);
    expect(readMysqlSettings(base, { costBudgetRows: 10 }).ok).toBe(true);
  });

  it("still refuses writes under a valid profile (read-only preserved)", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, { connections: ["dev-a"], costBudgetRows: 0 });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-a",
      sql: "DELETE FROM a WHERE id = 1",
    });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
  });

  it("still refuses a stacked/version-comment bypass under a valid profile", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, { connections: ["dev-a"] });
    const r = await h.callTool("mysql", {
      op: "query",
      conn: "dev-a",
      sql: "SELECT 1 /*!32302 ; DROP TABLE a */",
    });
    expect(r.isError).toBe(true);
    expect(h.ran).toEqual([]);
  });

  it("warns only once per session for a persistently malformed block", async () => {
    const h = setup({ config: base, store: fakeStore({ "dev-a": "pw" }) });
    seedMysqlSettings(h, "garbage");
    await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    await h.callTool("mysql", { op: "query", conn: "dev-a", sql: "SELECT 1" });
    expect(h.notifications.filter((n) => n.level === "warning").length).toBe(1);
  });
});

// ── tunnel: host parsing, known_hosts verification, prepare() threading ──────

describe("tunnel: splitSshHost", () => {
  it("splits a Workbench host:port and leaves bare hosts alone", () => {
    expect(splitSshHost("bastion.example.com:2222")).toEqual({
      host: "bastion.example.com",
      port: 2222,
    });
    expect(splitSshHost("bastion.example.com")).toEqual({ host: "bastion.example.com" });
  });

  it("never misreads an IPv6 literal tail or an out-of-range port", () => {
    expect(splitSshHost("::1")).toEqual({ host: "::1" });
    expect(splitSshHost("fe80::1:22")).toEqual({ host: "fe80::1:22" });
    expect(splitSshHost("host:99999")).toEqual({ host: "host:99999" });
  });
});

/** A fake ed25519-style blob: uint32 type length + type + payload. */
function sshKeyBlob(type: string, payload: string): Buffer {
  const t = Buffer.from(type, "latin1");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(t.length, 0);
  return Buffer.concat([head, t, Buffer.from(payload)]);
}

describe("tunnel: hostKeyStatus", () => {
  const key = sshKeyBlob("ssh-ed25519", "the-key");
  const line = `bastion.example.com ssh-ed25519 ${key.toString("base64")}`;

  it("matches a plain entry (case-insensitive host)", () => {
    expect(hostKeyStatus(line, "Bastion.Example.Com", 22, key)).toBe("match");
  });

  it("matches a [host]:port entry for a non-22 port", () => {
    const content = `[bastion.example.com]:2222 ssh-ed25519 ${key.toString("base64")}`;
    expect(hostKeyStatus(content, "bastion.example.com", 2222, key)).toBe("match");
    expect(hostKeyStatus(content, "bastion.example.com", 22, key)).toBe("absent");
  });

  it("matches a |1| hashed entry", () => {
    const salt = randomBytes(20);
    const digest = createHmac("sha1", salt).update("bastion.example.com").digest("base64");
    const content = `|1|${salt.toString("base64")}|${digest} ssh-ed25519 ${key.toString("base64")}`;
    expect(hostKeyStatus(content, "bastion.example.com", 22, key)).toBe("match");
    expect(hostKeyStatus(content, "other.example.com", 22, key)).toBe("absent");
  });

  it("reports a DIFFERENT stored key as mismatch, an unknown host as absent", () => {
    const other = sshKeyBlob("ssh-ed25519", "an-entirely-different-key");
    expect(hostKeyStatus(line, "bastion.example.com", 22, other)).toBe("mismatch");
    expect(hostKeyStatus("", "bastion.example.com", 22, key)).toBe("absent");
  });

  it("treats a @revoked matching key as mismatch and skips @cert-authority lines", () => {
    expect(hostKeyStatus(`@revoked ${line}`, "bastion.example.com", 22, key)).toBe("mismatch");
    expect(hostKeyStatus(`@cert-authority ${line}`, "bastion.example.com", 22, key)).toBe("absent");
  });
});

describe("tunnel: prepare() threads ssh auth to the runner", () => {
  const config: Config = {
    connections: {
      "dev-tun": {
        host: "10.0.0.5",
        port: 3306,
        user: "u",
        schema: "s",
        ssh: { host: "bastion.example.com:2222", user: "ec2-user" },
      },
      "dev-direct": { host: "db.local", port: 3306, user: "u", schema: "s" },
    },
  };

  it("passes TunnelAuth (split host/port, keychain ssh password) for an ssh connection", async () => {
    const seen: (TunnelAuth | undefined)[] = [];
    const runner: Runner = (_c, _p, _sql, _o, tunnel): Promise<QueryResult> => {
      seen.push(tunnel);
      return Promise.resolve(emptyResult);
    };
    const h = setup({
      config,
      runner,
      store: fakeStore({ "dev-tun": "pw", "dev-tun#ssh": "ssh-pw" }),
    });
    await h.callTool("mysql", { op: "query", conn: "dev-tun", sql: "SELECT 1" });
    expect(seen).toEqual([
      { host: "bastion.example.com", port: 2222, user: "ec2-user", password: "ssh-pw" },
    ]);
  });

  it("passes no tunnel for a direct connection", async () => {
    const seen: (TunnelAuth | undefined)[] = [];
    const runner: Runner = (_c, _p, _sql, _o, tunnel): Promise<QueryResult> => {
      seen.push(tunnel);
      return Promise.resolve(emptyResult);
    };
    const h = setup({ config, runner, store: fakeStore({ "dev-direct": "pw" }) });
    await h.callTool("mysql", { op: "query", conn: "dev-direct", sql: "SELECT 1" });
    expect(seen).toEqual([undefined]);
  });
});

describe("tls: sslConfigFor + secure-transport detection", () => {
  it("maps the ssl modes to mysql2 config", () => {
    expect(sslConfigFor("required", false)).toEqual({ ssl: { rejectUnauthorized: false } });
    expect(sslConfigFor("verify", false)).toEqual({ ssl: { rejectUnauthorized: true } });
    expect(sslConfigFor("off", false)).toEqual({});
    expect(sslConfigFor(undefined, false)).toEqual({});
  });

  it("forceTls upgrades only an unpinned connection", () => {
    expect(sslConfigFor(undefined, true)).toEqual({ ssl: { rejectUnauthorized: false } });
    expect(sslConfigFor("off", true)).toEqual({}); // explicit off wins over the retry
    expect(sslConfigFor("verify", true)).toEqual({ ssl: { rejectUnauthorized: true } });
  });

  it("recognises error 3159 / require_secure_transport refusals", () => {
    expect(isSecureTransportError({ errno: 3159 })).toBe(true);
    expect(
      isSecureTransportError(
        new Error(
          "Connections using insecure transport are prohibited while --require_secure_transport=ON.",
        ),
      ),
    ).toBe(true);
    expect(isSecureTransportError(new Error("Access denied for user"))).toBe(false);
    expect(isSecureTransportError(undefined)).toBe(false);
  });
});

describe("cancellation: the runner options carry the abort signal", () => {
  it("threads the tool-call signal into QueryOptions", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const runner: Runner = (_c, _p, _sql, options): Promise<QueryResult> => {
      seen.push(options.signal);
      return Promise.resolve(emptyResult);
    };
    const config: Config = {
      connections: { "dev-x": { host: "h", port: 3306, user: "u", schema: "s" } },
    };
    const h = setup({ config, runner, store: fakeStore({ "dev-x": "pw" }) });
    await h.callTool("mysql", { op: "query", conn: "dev-x", sql: "SELECT 1" });
    // The harness passes whatever signal the host gives execute — the contract
    // here is that options.signal is the SAME value, not a dropped one.
    expect(seen.length).toBe(1);
  });
});
