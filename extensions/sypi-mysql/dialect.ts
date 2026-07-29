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

/** Engine assumed when a connection does not name one. */
export const DEFAULT_ENGINE = MYSQL.id;

/**
 * Every engine the gate can defend. A driver is a separate requirement: an
 * entry here means the read-only boundary understands the engine, and
 * `db.ts` must also be able to connect to it before it is reachable.
 */
const DIALECTS: readonly SqlDialect[] = [MYSQL];

/** Ids of every registered engine, for listings and refusal messages. */
export function supportedEngines(): string[] {
  return DIALECTS.map((d) => d.id);
}

/** The dialect for `engine`, or undefined when no entry exists (refuse). */
export function dialectFor(engine: string | undefined): SqlDialect | undefined {
  return DIALECTS.find((d) => d.id === (engine ?? DEFAULT_ENGINE));
}
