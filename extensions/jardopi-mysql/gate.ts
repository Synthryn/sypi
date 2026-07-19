/**
 * jardopi-mysql/gate — the read-only boundary. Pure: no I/O, no network, no fs.
 *
 * The DB users are read-WRITE and a SELECT-only user is NOT obtainable — the
 * owner does not have that access and will not get it. So there is no
 * server-side backstop, permanently, and this file is the entire boundary
 * between an agent-supplied string and a write to the employer's database.
 * Fail closed on every unknown; never "helpfully" widen a check. Treat the
 * agent as the adversary: it can be prompt-injected by data it read elsewhere.
 *
 * Three MySQL facts drive the design (verified — do not undo these):
 *  1. `--safe-updates` is not read-only; it blocks unkeyed UPDATE/DELETE only,
 *     and is self-revocable via `SET sql_safe_updates=0`.
 *  2. `START TRANSACTION READ ONLY` does NOT block DDL: DDL implicit-commits
 *     before executing, ending the transaction rather than being refused by it.
 *     So layers 2+3 here — not the transaction — are what stop DROP/CREATE.
 *  3. The `mysql` CLI splits `;` client-side, so stacked statements always run.
 *     That is why the caller uses the mysql2 driver with multipleStatements
 *     disabled; this file additionally refuses anything that parses to more
 *     than one statement.
 *
 * Parser-differential hazards, all confirmed empirically against
 * node-sql-parser 5.4.0 (see test.ts for the probes that pin each one):
 *  - `SELECT 1 /*!32302 ; DROP TABLE x * /` parses as a single clean `select`
 *    with an EMPTY table list — the server executes the DROP, the parser never
 *    sees it. Hence RAW_DENY runs on the raw text BEFORE parsing.
 *  - A bare version comment yields an EMPTY statement array, so a natural
 *    `every(...)` type check passes vacuously. Hence the explicit empty check.
 *  - CTE names are indistinguishable from real tables in the parser's table
 *    list: `WITH patients AS (SELECT * FROM patients) SELECT * FROM patients`
 *    and `WITH patients AS (SELECT 1) SELECT * FROM patients` produce byte-
 *    identical output, yet only the first reads the real table. Subtracting CTE
 *    names would therefore allow a non-allowlisted PHI table on prod, so we
 *    never subtract them and refuse CTEs on the prod path outright.
 *  - Comments are token separators to MySQL but not to `\s`: `INTO/**\/OUTFILE`
 *    reaches the server as `INTO OUTFILE` while the parser drops the clause and
 *    reports a clean `select`. This defeated EVERY whitespace-based rule here at
 *    once, so comments are refused outright (`scanSql`) rather than matched
 *    around. Found by adversarial review after the first version shipped green —
 *    which is the lesson: a rule that reads correct can still be one token-class
 *    short.
 *  - `SHOW` reports an EMPTY table list even when it names a schema
 *    (`SHOW CREATE TABLE mysql.user`), so `checkSchemas` cannot see the
 *    qualifier and it must be recovered from the text (`showQualifier`).
 *
 * The recurring shape: node-sql-parser and the MySQL server disagree, and the
 * disagreement always favours the attacker. Where the AST cannot be trusted to
 * reveal something, check the text — but only text that `scanSql` has already
 * made comment-free and literal-free, or the text check is evadable too.
 */

/** Which environment a connection belongs to. Derived from its name prefix. */
export type Env = "dev" | "test" | "prod";

/** Policy applied to one query, resolved by the caller from config + grants. */
export type Policy =
  | { readonly kind: "open"; readonly deny: readonly string[] }
  | { readonly kind: "allowlist"; readonly allow: readonly string[] };

/** A gate decision. `allow` is only ever returned when every check passed. */
export type Verdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * What the gate knows about the connection a query is bound for.
 *
 * `schemas` is the set of database qualifiers a query may name. It exists
 * because schema-qualified references (`SELECT * FROM orgtable.table`) are the
 * normal way these queries are written, and the table name alone is not enough
 * to decide safety: `orders` being allowlisted must not permit
 * `SELECT * FROM someotherorg.orders`, and on an open dev connection nothing
 * should be able to reach `mysql.user`. Defaults to the connection's own schema;
 * widen it deliberately per connection via config, never implicitly.
 */
export type GateContext = {
  readonly env: Env;
  readonly schemas: readonly string[];
};

/**
 * Statement types this gate permits, as reported by node-sql-parser's AST.
 * `WITH ... SELECT` reports as `select` (the CTEs hang off `ast.with`), so
 * there is deliberately no `with` entry here.
 */
const ALLOWED_TYPES: ReadonlySet<string> = new Set(["select", "show", "desc", "explain"]);

/**
 * Statement types that write rows. They are already refused by ALLOWED_TYPES
 * below — this tool is read-only, permanently — but they are the SQL analogue of
 * the destructive shell commands the bash guard warns on, so {@link
 * destructiveGuard} catches them one step earlier to turn the generic
 * "type not permitted" into a specific, legible refusal.
 */
const DESTRUCTIVE_TYPES: ReadonlySet<string> = new Set(["update", "delete"]);

/**
 * The destructive-write semantic guard (T-248), mirroring the bash guard applied
 * to SQL: recognise an UPDATE/DELETE and refuse it in its own terms, loudest for
 * the classic footgun of a missing WHERE clause (which would rewrite or erase
 * every row). Returns a refusal for those statements, `undefined` for anything
 * else.
 *
 * This is a message/UX layer, NOT a permission: it never lets a write through —
 * ALLOWED_TYPES refuses these regardless — it only makes the refusal say why.
 * The WHERE test is a textual heuristic over the already comment-free,
 * literal-blanked SQL: a WHERE buried in a subquery would read as "keyed", but
 * since both forms are refused either way, that only softens the wording, never
 * the outcome.
 */
export function destructiveGuard(type: string, blanked: string): Verdict | undefined {
  if (!DESTRUCTIVE_TYPES.has(type)) return undefined;
  const verb = type.toUpperCase();
  if (!/\bwhere\b/i.test(blanked)) {
    return {
      ok: false,
      reason:
        `${verb} without a WHERE clause would affect EVERY row — and writes are refused on this ` +
        `read-only tool regardless, so it is blocked. No statement here can modify data.`,
    };
  }
  return {
    ok: false,
    reason: `${verb} is a write and is refused on this read-only tool (only SELECT/SHOW/DESCRIBE/EXPLAIN run here).`,
  };
}

/**
 * Raw-text refusals, applied BEFORE parsing. Each entry exists because the AST
 * cannot be trusted to reveal it (see the file header).
 */
const RAW_DENY: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
  {
    // MySQL executes the body of a version comment; the parser treats it as a
    // comment and hides it. This is the single most important line in the file.
    pattern: /\/\*!/,
    reason:
      "MySQL version comments (/*!...*/) are executed by the server but hidden from the parser",
  },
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
];

/** Upper bound on submitted SQL. Nothing legitimate here is near this. */
const MAX_SQL_LENGTH = 100_000;

/**
 * Walk `sql` once, tracking string/identifier literals, and report comments
 * found OUTSIDE them along with a copy whose literal contents are blanked.
 *
 * Both outputs are load-bearing:
 *
 *  - **Comments must be refused.** MySQL treats a comment as a token separator,
 *    so `INTO/**\/OUTFILE` is `INTO OUTFILE` to the server — while `\s` in the
 *    RAW_DENY patterns never matches it, and node-sql-parser then drops the
 *    clause entirely, leaving a clean-looking `select`. That is the same
 *    parser-differential as `/*!`, reachable through a second door, and it
 *    defeats every token-adjacency rule at once. Agent-supplied SQL has no need
 *    of comments, so refusing them kills the whole class rather than playing
 *    whack-a-mole with each pattern.
 *  - **Literals must be blanked before RAW_DENY runs**, or `WHERE note =
 *    'sleep(1)'` is refused for containing the text of a banned function. The
 *    rules care about SQL syntax, not about string data.
 *
 * Handles MySQL's `''`/`""` doubling and backslash escapes. Errs toward
 * reporting a comment: an unterminated literal leaves us unsure where code ends,
 * which is exactly when refusing is right.
 */
export function scanSql(sql: string): { readonly hasComment: boolean; readonly blanked: string } {
  const out: string[] = [];
  let hasComment = false;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];

    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out.push(quote);
      i += 1;
      let closed = false;
      while (i < sql.length) {
        const c = sql[i];
        if (c === "\\" && quote !== "`") {
          // Backslash escapes the next char inside strings (not identifiers).
          i += 2;
          continue;
        }
        if (c === quote) {
          if (sql[i + 1] === quote) {
            // Doubled quote is a literal quote, not a terminator.
            i += 2;
            continue;
          }
          out.push(quote);
          i += 1;
          closed = true;
          break;
        }
        // Literal content is blanked so RAW_DENY cannot match string data.
        i += 1;
      }
      if (!closed) return { hasComment: true, blanked: out.join("") };
      continue;
    }

    if (ch === "/" && sql[i + 1] === "*") {
      hasComment = true;
      break;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      hasComment = true;
      break;
    }
    if (ch === "#") {
      hasComment = true;
      break;
    }

    out.push(ch ?? "");
    i += 1;
  }

  return { hasComment, blanked: out.join("") };
}

/** Connection-name prefixes we recognise. Fixed in code: a config-driven list
 * would let a typo widen access. Anything else is refused outright. */
const ENV_PREFIXES: readonly { readonly prefix: string; readonly env: Env }[] = [
  { prefix: "dev-", env: "dev" },
  { prefix: "test-", env: "test" },
  { prefix: "prod-", env: "prod" },
];

/**
 * Resolve a connection name to its environment, or `undefined` if it carries no
 * recognised prefix. Case-sensitive on purpose: `Dev-x` is not `dev-x`, and
 * silently accepting either invites a config that reads as safer than it is.
 */
export function envOf(name: string): Env | undefined {
  for (const { prefix, env } of ENV_PREFIXES) {
    if (name.startsWith(prefix)) return env;
  }
  return undefined;
}

/** True when a host string looks like production, whatever the name claims. */
export function hostLooksProd(host: string): boolean {
  return /prod|prd|live/i.test(host);
}

/** Case-insensitive glob match supporting a trailing/leading `*` wildcard. */
function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

/**
 * One node-sql-parser table-list entry, classified.
 *
 * `none` and `unparseable` are deliberately distinct: conflating them is what
 * makes a fail-open. `none` means the statement genuinely names no table and is
 * safe to skip; `unparseable` means we could not tell what is being read, which
 * every caller must treat as a refusal.
 */
export type TableRef =
  | { readonly kind: "ref"; readonly db: string | null; readonly table: string }
  | { readonly kind: "none" }
  | { readonly kind: "unparseable" };

/** Classify one node-sql-parser table-list entry (`"{type}::{db}::{table}"`). */
export function parseTableRef(entry: string): TableRef {
  // Split on only the first two delimiters: the table name itself may contain
  // "::" (`SELECT * FROM \`a::b\`` yields "select::null::a::b"), and a plain
  // split("::") would see four parts and give up on a real table reference.
  const first = entry.indexOf("::");
  if (first === -1) return { kind: "unparseable" };
  const second = entry.indexOf("::", first + 2);
  if (second === -1) return { kind: "unparseable" };
  const db = entry.slice(first + 2, second);
  const table = entry.slice(second + 2);
  // `SHOW TABLES` yields "show::null::null": a statement with no table, which
  // is different from an entry we failed to understand.
  if (table === "" || table === "null") return { kind: "none" };
  return { kind: "ref", db: db === "null" ? null : db, table };
}

/** The subset of a parsed statement this gate reasons about. */
export type ParsedStatement = {
  /** Statement types, one per parsed statement. */
  readonly types: readonly (string | null | undefined)[];
  /** node-sql-parser `tableList` entries, verbatim. */
  readonly tableList: readonly string[];
  /** Number of CTEs on the (single) statement; 0 when absent. */
  readonly cteCount: number;
  /**
   * The submitted SQL, comment-free and with literal contents blanked.
   *
   * Needed because the AST does not always reveal the schema being touched:
   * `SHOW CREATE TABLE mysql.user` parses with an EMPTY tableList, so
   * `checkSchemas` sees nothing to check. This is the only way to catch the
   * qualifier on those statements.
   */
  readonly blanked: string;
};

/**
 * Schema qualifier named by a SHOW/DESCRIBE statement, if any.
 *
 * node-sql-parser reports `tableList: []` for every SHOW variant — even
 * `SHOW CREATE TABLE otherorg.patients` — so the qualifier must be recovered
 * from the text. Safe to regex here only because `blanked` is already
 * comment-free and literal-free (see `scanSql`); on raw text,
 * `SHOW CREATE TABLE mysql/**\/./**\/user` would evade it.
 */
export function showQualifier(blanked: string): string | undefined {
  const match = /\b(?:from|in|table|view)\s+`?([A-Za-z0-9_$]+)`?\s*\./i.exec(blanked);
  return match?.[1];
}

/**
 * Refuse any schema-qualified reference naming a database outside `ctx.schemas`.
 *
 * Matching is case-insensitive: MySQL database-name case sensitivity depends on
 * the server's filesystem, and treating `CDPHP` and `cdphp` as different here
 * would only ever fail open.
 */
export function checkSchemas(tableList: readonly string[], ctx: GateContext): Verdict {
  for (const entry of tableList) {
    const ref = parseTableRef(entry);
    if (ref.kind === "none") continue;
    if (ref.kind === "unparseable") {
      return { ok: false, reason: `could not determine the schema of table reference '${entry}'` };
    }
    if (ref.db === null) continue;
    const db = ref.db;
    const permitted = ctx.schemas.some((s) => s.toLowerCase() === db.toLowerCase());
    if (!permitted) {
      return {
        ok: false,
        reason:
          `schema '${db}' is not permitted on this connection (allowed: ${ctx.schemas.join(", ") || "none"}). ` +
          `Add it to the connection's 'schemas' in mysql.json if this is intended.`,
      };
    }
  }
  return { ok: true };
}

/**
 * Decide whether one already-parsed statement may run.
 *
 * Split from `checkSql` so the parser dependency stays at the edge and every
 * rule here is testable as a pure function over plain data.
 */
export function checkParsed(parsed: ParsedStatement, ctx: GateContext, policy: Policy): Verdict {
  const { types, tableList, cteCount } = parsed;
  const { env } = ctx;

  // A bare version comment parses to zero statements; `every()` would pass
  // vacuously on an empty array. Refuse explicitly.
  if (types.length === 0) {
    return { ok: false, reason: "no statement found (empty or comment-only input)" };
  }
  if (types.length > 1) {
    return {
      ok: false,
      reason: `only one statement per query is permitted (found ${types.length})`,
    };
  }

  const type = types[0];
  if (type === null || type === undefined || type === "") {
    return { ok: false, reason: "statement type could not be determined" };
  }
  // Destructive-write semantic guard: a specific refusal for UPDATE/DELETE
  // before the generic type check below. Never permits a write (see the guard).
  const destructive = destructiveGuard(type, parsed.blanked);
  if (destructive !== undefined) return destructive;
  if (!ALLOWED_TYPES.has(type)) {
    return {
      ok: false,
      reason: `statement type '${type}' is not permitted (read-only: SELECT/SHOW/DESCRIBE/EXPLAIN)`,
    };
  }

  // Schema qualifiers are checked on EVERY environment, before any policy.
  // An unqualified reference resolves to the connection's own schema and is
  // fine; a qualified one must name a permitted schema. Without this, an
  // allowlisted table name would grant access to the same-named table in any
  // other database on the host — another org's data on prod, or `mysql.user`
  // on an otherwise-open dev connection.
  const schemaVerdict = checkSchemas(tableList, ctx);
  if (!schemaVerdict.ok) return schemaVerdict;

  // SHOW/DESCRIBE carry their qualifier only in the text (tableList is empty),
  // so the check above cannot see it. prod refuses these outright further down;
  // this is what stops `SHOW CREATE TABLE mysql.user` on an open dev connection.
  if (type === "show" || type === "desc") {
    const qualifier = showQualifier(parsed.blanked);
    if (
      qualifier !== undefined &&
      !ctx.schemas.some((s) => s.toLowerCase() === qualifier.toLowerCase())
    ) {
      return {
        ok: false,
        reason: `schema '${qualifier}' is not permitted on this connection (allowed: ${ctx.schemas.join(", ") || "none"})`,
      };
    }
  }

  if (policy.kind === "open") {
    for (const entry of tableList) {
      const ref = parseTableRef(entry);
      // A statement naming no table (`SHOW TABLES`) is fine to skip. One we
      // could not parse is not: we cannot apply the deny list to a table we
      // failed to identify, so refuse rather than wave it through.
      if (ref.kind === "none") continue;
      if (ref.kind === "unparseable") {
        return { ok: false, reason: `could not determine table from '${entry}'` };
      }
      for (const denied of policy.deny) {
        if (globMatch(denied, ref.table)) {
          return { ok: false, reason: `table '${ref.table}' is denied by config for ${env}` };
        }
      }
    }
    return { ok: true };
  }

  // Allowlist (prod). Deliberately stricter than dev/test.
  if (cteCount > 0) {
    return {
      ok: false,
      reason:
        "CTEs (WITH) are not permitted on prod: the parser cannot distinguish a CTE name from a real table of the same name, so the table allowlist cannot be enforced safely",
    };
  }
  if (type === "show" || type === "desc") {
    return {
      ok: false,
      reason: `'${type}' cannot be table-checked on prod; use op:'schema' with an explicit table instead`,
    };
  }
  if (tableList.length === 0) {
    return {
      ok: false,
      reason: "no table reference found; prod requires an explicit allowlisted table",
    };
  }
  for (const entry of tableList) {
    const ref = parseTableRef(entry);
    if (ref.kind !== "ref") {
      return { ok: false, reason: `could not determine table from '${entry}'` };
    }
    if (!isAllowed(ref.table, policy.allow)) {
      return { ok: false, reason: `table '${ref.table}' is not in the prod allowlist` };
    }
  }
  return { ok: true };
}

/** True when `table` matches any allowlist entry (glob-aware). */
export function isAllowed(table: string, allow: readonly string[]): boolean {
  return allow.some((p) => globMatch(p, table));
}

/** Raw-text refusals. Exported for direct testing. */
export function checkRaw(sql: string): Verdict {
  if (sql.trim() === "") {
    return { ok: false, reason: "empty query" };
  }
  if (sql.length > MAX_SQL_LENGTH) {
    return { ok: false, reason: `query exceeds ${MAX_SQL_LENGTH} characters` };
  }

  // `/*!` first, purely for a more specific error than the blanket comment ban.
  if (/\/\*!/.test(sql)) {
    return {
      ok: false,
      reason:
        "MySQL version comments (/*!...*/) are executed by the server but hidden from the parser",
    };
  }

  const { hasComment, blanked } = scanSql(sql);
  if (hasComment) {
    return {
      ok: false,
      reason:
        "comments are not permitted in submitted SQL: MySQL treats them as token separators " +
        "(INTO/**/OUTFILE reaches the server as INTO OUTFILE) while the parser drops the clause",
    };
  }

  // Run the token rules against the literal-blanked copy: they describe syntax,
  // and matching inside string data would refuse `WHERE note = 'sleep(1)'`.
  for (const { pattern, reason } of RAW_DENY) {
    if (pattern.test(blanked)) return { ok: false, reason };
  }
  return { ok: true };
}

/** Parses SQL into the shape `checkParsed` needs. Supplied by the caller so
 * this module stays free of the parser dependency. Must throw on bad SQL.
 * `blanked` is added by `checkSql`, not by the parser. */
export type ParseFn = (sql: string) => Omit<ParsedStatement, "blanked">;

/**
 * The full gate for one query: raw refusals, then parse, then AST rules.
 * A parse failure is a refusal — never a pass-through.
 */
export function checkSql(sql: string, ctx: GateContext, policy: Policy, parse: ParseFn): Verdict {
  const raw = checkRaw(sql);
  if (!raw.ok) return raw;

  let parsed: Omit<ParsedStatement, "blanked">;
  try {
    parsed = parse(sql);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `could not parse SQL (refused): ${message}` };
  }
  // checkRaw has already established there are no comments, so blanking here
  // only strips literal contents.
  return checkParsed({ ...parsed, blanked: scanSql(sql).blanked }, ctx, policy);
}
