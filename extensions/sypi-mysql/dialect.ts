/**
 * sypi-mysql/dialect — the per-engine facts the read-only gate needs.
 *
 * The gate's shape is engine-independent: one statement, a read-only type, a
 * permitted schema qualifier, a table policy. What varies per engine is which
 * raw-text constructs are unsafe, which parsed statement types count as reads,
 * which types hide their schema qualifier from the AST, and which parser
 * dialect node-sql-parser must be told to use. Those live here, one entry per
 * engine, so supporting an engine is adding a row rather than editing the
 * boundary.
 *
 * An unrecognised engine has no entry and is refused. Never fall back to a
 * default: gating a Postgres connection with MySQL's rules is a fail-open,
 * because the rules that matter are exactly the ones that differ.
 */

/** A raw-text refusal: a pattern the AST cannot be trusted to reveal. */
export interface DenyRule {
  readonly pattern: RegExp;
  readonly reason: string;
}

/** Everything the gate needs to know about one SQL engine. */
export interface SqlDialect {
  /** Engine id as written in a connection's `engine` field. */
  readonly id: string;
  readonly label: string;
  readonly defaultPort: number;
  /** The `database` option node-sql-parser is constructed with. */
  readonly parserDialect: string;
  /**
   * Refusals run against the SUBMITTED text, before comments are scanned.
   * For constructs the comment scanner would otherwise report generically,
   * costing the specific reason that explains the danger.
   */
  readonly preScanDeny: readonly DenyRule[];
  /** Refusals run against comment-free, literal-blanked text. */
  readonly tokenDeny: readonly DenyRule[];
  /** Parsed statement types that only read. Everything else is refused. */
  readonly readOnlyTypes: ReadonlySet<string>;
  /**
   * Types whose schema qualifier appears only in the text: the parser reports
   * an empty table list for them, so `checkParsed` recovers the qualifier by
   * regex instead. Empty for an engine with no such statements.
   */
  readonly textQualifierTypes: ReadonlySet<string>;
  /** Human-readable list of the permitted statements, for refusal messages. */
  readonly readOnlySummary: string;
}

/**
 * MySQL. Every rule below was confirmed empirically against a live server and
 * node-sql-parser 5.4.0; see gate.ts's header and test.ts's probes for why
 * each one exists. Do not relax one without a probe showing it is redundant.
 */
export const MYSQL: SqlDialect = {
  id: "mysql",
  label: "MySQL",
  defaultPort: 3306,
  parserDialect: "mysql",
  preScanDeny: [
    {
      // MySQL executes the body of a version comment; the parser treats it as a
      // comment and hides it. This is the single most important rule here.
      pattern: /\/\*!/,
      reason:
        "MySQL version comments (/*!...*/) are executed by the server but hidden from the parser",
    },
  ],
  tokenDeny: [
    {
      pattern: /\binto\s+outfile\b/i,
      reason: "INTO OUTFILE writes a file on the server",
    },
    {
      pattern: /\binto\s+dumpfile\b/i,
      reason: "INTO DUMPFILE writes a file on the server",
    },
    {
      pattern: /\bfor\s+update\b/i,
      reason: "FOR UPDATE takes write locks",
    },
    {
      pattern: /\block\s+in\s+share\s+mode\b/i,
      reason: "LOCK IN SHARE MODE takes locks",
    },
    {
      // Reads any file the server can read and returns it as a column value.
      // `SELECT LOAD_FILE('/etc/passwd') FROM orders` parses as an ordinary
      // SELECT against an allowlisted table, so nothing else here catches it.
      pattern: /\bload_file\s*\(/i,
      reason: "LOAD_FILE() reads arbitrary files from the database server",
    },
    {
      pattern: /\bbenchmark\s*\(/i,
      reason: "BENCHMARK() is a CPU denial-of-service primitive",
    },
    {
      pattern: /\bsleep\s*\(/i,
      reason: "SLEEP() stalls the connection",
    },
    {
      pattern: /\b(get_lock|release_lock|release_all_locks)\s*\(/i,
      reason: "advisory lock functions affect other sessions",
    },
    {
      pattern: /\bmaster_pos_wait\s*\(|\bsource_pos_wait\s*\(/i,
      reason: "replication wait functions block the connection",
    },
  ],
  // `WITH ... SELECT` reports as `select` (the CTEs hang off `ast.with`), so
  // there is deliberately no `with` entry.
  readOnlyTypes: new Set(["select", "show", "desc", "explain"]),
  textQualifierTypes: new Set(["show", "desc"]),
  readOnlySummary: "SELECT/SHOW/DESCRIBE/EXPLAIN",
};

/**
 * PostgreSQL. Established from its own probes against node-sql-parser 5.4.0,
 * not translated from the MySQL row: the two grammars disagree with their
 * servers in different places, and only the differences matter.
 *
 * Three facts drive this row (each pinned by a probe in postgres.test.ts):
 *  1. A backslash is DATA in a standard Postgres string, not an escape. So
 *     `SELECT 'a\' ; DROP TABLE x --'` is two statements to the server, one
 *     clean `select` to the parser, and `SELECT ''` to `scanSql` — which erases
 *     the DROP before any token rule can see it. Every layer is blind at once,
 *     so the backslash itself is refused.
 *  2. Dollar-quoted strings are literals the parser accepts but `scanSql` has
 *     no concept of, so the literal-blanking every token rule depends on
 *     mis-pairs quotes around them. Refused rather than modelled.
 *  3. A data-modifying CTE reports its type as `select`; the write appears only
 *     as an `update`/`insert` prefix inside the table list. That is checked in
 *     gate.ts, which is why it is not a rule here.
 *
 * Unlike MySQL, a Postgres READ ONLY transaction refuses DDL as well as DML, so
 * a driver's transaction is a real backstop here rather than a DML-only one.
 * That does not license relaxing anything below: there is no driver yet, and
 * `dblink` reaches a second server outside the transaction entirely.
 */
export const POSTGRES: SqlDialect = {
  id: "postgres",
  label: "PostgreSQL",
  defaultPort: 5432,
  parserDialect: "postgresql",
  preScanDeny: [
    {
      pattern: /\\/,
      reason:
        "a backslash is literal data in a Postgres string, not an escape, so the quote after it " +
        "closes the string and hides a second statement from both the parser and this gate",
    },
    {
      pattern: /\$\$|\$[A-Za-z_][A-Za-z0-9_]*\$/,
      reason:
        "dollar-quoted strings ($$...$$) are not understood by this gate's literal scanner, so the " +
        "text around them cannot be checked reliably",
    },
  ],
  tokenDeny: [
    {
      // `SELECT * INTO t FROM orders` creates a table; the parser reports an
      // ordinary `select` naming only the source table.
      pattern: /\binto\b/i,
      reason: "SELECT ... INTO creates a table, and the parser reports it as an ordinary SELECT",
    },
    {
      // Parsed as a table literally named `only`, so a deny list or allowlist
      // would be applied to the wrong name.
      pattern: /\bfrom\s+only\b/i,
      reason:
        "FROM ONLY parses as a table named 'only', so the table policy checks the wrong table",
    },
    {
      pattern: /\bfor\s+(?:update|share|no\s+key\s+update|key\s+share)\b/i,
      reason: "row-locking clauses (FOR UPDATE/SHARE) take locks",
    },
    {
      // Runs an arbitrary SQL string passed as text. Parses as a clean SELECT
      // with an empty table list, so nothing else here sees the inner query.
      pattern: /\b(?:query_to_xml|query_to_xmlschema|query_to_xml_and_xmlschema)\s*\(/i,
      reason: "query_to_xml() executes an arbitrary SQL string the parser never sees",
    },
    {
      // Connects out to another server, so this connection's read-only
      // transaction does not constrain what runs there.
      pattern: /\bdblink\w*\s*\(/i,
      reason:
        "dblink() runs SQL on another server, outside this connection's read-only transaction",
    },
    {
      pattern: /\bset_config\s*\(/i,
      reason: "set_config() is the function form of SET and mutates session settings from a SELECT",
    },
    {
      pattern: /\b(?:pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file)\s*\(/i,
      reason: "these functions read arbitrary files from the database server",
    },
    {
      pattern: /\blo_(?:export|import|from_bytea)\s*\(/i,
      reason: "large-object functions read and write files on the database server",
    },
    {
      pattern: /\b(?:nextval|setval)\s*\(/i,
      reason: "sequence functions advance stored state, which is a write",
    },
    {
      pattern: /\bpg_sleep(?:_for|_until)?\s*\(/i,
      reason: "pg_sleep() stalls the connection",
    },
    {
      pattern: /\bpg_advisory\w*\s*\(/i,
      reason: "advisory lock functions affect other sessions",
    },
    {
      pattern: /\bpg_(?:terminate|cancel)_backend\s*\(/i,
      reason: "these functions kill queries in other sessions",
    },
    {
      pattern:
        /\bpg_(?:reload_conf|promote|switch_wal|create_restore_point|logical_emit_message)\s*\(/i,
      reason: "these functions change server state",
    },
  ],
  // No `explain`: the parser cannot read any EXPLAIN form in this grammar, so
  // permitting the type would only mislead. No `desc`: not Postgres syntax. No
  // `transaction`: `START TRANSACTION READ WRITE` reports as `transaction` and
  // would replace a driver's read-only transaction.
  readOnlyTypes: new Set(["select", "show"]),
  // Postgres SHOW names a run-time parameter, never a schema.
  textQualifierTypes: new Set(),
  readOnlySummary: "SELECT/SHOW",
};

/** Engine assumed when a connection does not name one. */
export const DEFAULT_ENGINE = MYSQL.id;

/**
 * Every engine the gate can defend. A driver is a separate requirement: an
 * entry here means the read-only boundary understands the engine, and
 * `db.ts` must also be able to connect to it before it is reachable.
 */
const DIALECTS: readonly SqlDialect[] = [MYSQL, POSTGRES];

/** Ids of every registered engine, for listings and refusal messages. */
export function supportedEngines(): string[] {
  return DIALECTS.map((d) => d.id);
}

/** The dialect for `engine`, or undefined when no entry exists (refuse). */
export function dialectFor(engine: string | undefined): SqlDialect | undefined {
  return DIALECTS.find((d) => d.id === (engine ?? DEFAULT_ENGINE));
}
