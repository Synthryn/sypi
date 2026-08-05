/**
 * Statement types that write rows. They are already refused by the dialect's
 * read-only type set — this tool is read-only, permanently — but they are the
 * SQL analogue of the destructive shell commands the bash guard warns on, so
 * {@link destructiveGuard} catches them one step earlier to turn the generic
 * "type not permitted" into a specific, legible refusal.
 */
const DESTRUCTIVE_TYPES = new Set(["update", "delete"]);
/**
 * A message/UX layer, NOT a permission: the type check already refuses every
 * write regardless, this only makes the refusal say why, loudest for the
 * classic footgun of a missing WHERE clause.
 */
export function destructiveGuard(type, blanked, dialect) {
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
    reason: `${verb} is a write and is refused on this read-only tool (only ${dialect.readOnlySummary} run here).`,
  };
}
/** Upper bound on submitted SQL. Nothing legitimate here is near this. */
const MAX_SQL_LENGTH = 100_000;
/**
 * Comments must be refused: MySQL treats a comment as a token separator, so
 * `INTO/**\/OUTFILE` still reaches the server as `INTO OUTFILE`. Literals are
 * blanked first so string data can't trigger a pattern meant for SQL syntax.
 */
export function scanSql(sql) {
  const out = [];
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
const ENV_PREFIXES = [
  { prefix: "dev-", env: "dev" },
  { prefix: "test-", env: "test" },
  { prefix: "prod-", env: "prod" },
];
/**
 * Resolve a connection name to its environment, or `undefined` if it carries no
 * recognised prefix. Case-sensitive on purpose: `Dev-x` is not `dev-x`, and
 * silently accepting either invites a config that reads as safer than it is.
 */
export function envOf(name) {
  for (const { prefix, env } of ENV_PREFIXES) {
    if (name.startsWith(prefix)) return env;
  }
  return undefined;
}
/** True when a host string looks like production, whatever the name claims. */
export function hostLooksProd(host) {
  return /prod|prd|live/i.test(host);
}
/** Case-insensitive glob match supporting a trailing/leading `*` wildcard. */
function globMatch(pattern, value) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}
/** Classify one node-sql-parser table-list entry (`"{type}::{db}::{table}"`). */
export function parseTableRef(entry) {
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
/** The statement kind node-sql-parser prefixes onto a tableList entry. */
export function entryStatement(entry) {
  const first = entry.indexOf("::");
  if (first === -1) return undefined;
  return entry.slice(0, first).toLowerCase();
}
/**
 * Every table reference carries the statement that touches it, and the
 * top-level type is not always that statement. A Postgres data-modifying CTE
 * (`WITH d AS (UPDATE t SET x=1 RETURNING *) SELECT * FROM d`) reports its type
 * as `select`; the write appears only as an `update` prefix on one table-list
 * entry. Checking the prefixes is what makes the type check cover the whole
 * statement rather than just its outermost layer.
 */
export function checkEntryStatements(tableList, dialect) {
  for (const entry of tableList) {
    const statement = entryStatement(entry);
    if (statement === undefined) {
      return {
        ok: false,
        reason: `could not determine the statement of table reference '${entry}'`,
      };
    }
    if (!dialect.readOnlyTypes.has(statement)) {
      return {
        ok: false,
        reason:
          `table reference '${entry}' is touched by a '${statement}', which is not permitted ` +
          `(read-only: ${dialect.readOnlySummary})`,
      };
    }
  }
  return { ok: true };
}
/**
 * node-sql-parser reports `tableList: []` for every SHOW variant, so the
 * qualifier must be recovered from the text. Safe to regex only because
 * `blanked` is already comment-free and literal-free (see `scanSql`).
 */
export function showQualifier(blanked) {
  const match = /\b(?:from|in|table|view)\s+`?([A-Za-z0-9_$]+)`?\s*\./i.exec(blanked);
  return match?.[1];
}
/**
 * Matching is case-insensitive: MySQL database-name case sensitivity depends
 * on the server's filesystem, and treating `ACME` and `acme` as different
 * here would only ever fail open.
 */
export function checkSchemas(tableList, ctx) {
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
 * Split from `checkSql` so the parser dependency stays at the edge and every
 * rule here is testable as a pure function over plain data.
 */
export function checkParsed(parsed, ctx, policy) {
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
  const destructive = destructiveGuard(type, parsed.blanked, ctx.dialect);
  if (destructive !== undefined) return destructive;
  if (!ctx.dialect.readOnlyTypes.has(type)) {
    return {
      ok: false,
      reason: `statement type '${type}' is not permitted (read-only: ${ctx.dialect.readOnlySummary})`,
    };
  }
  // The top-level type only describes the outermost statement; a write nested
  // in a CTE shows up solely as a table-list prefix. Checked on every
  // environment, since an open policy would otherwise let it through.
  const entryVerdict = checkEntryStatements(tableList, ctx.dialect);
  if (!entryVerdict.ok) return entryVerdict;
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
  if (ctx.dialect.textQualifierTypes.has(type)) {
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
  if (ctx.dialect.textQualifierTypes.has(type)) {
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
export function isAllowed(table, allow) {
  return allow.some((p) => globMatch(p, table));
}
/** Raw-text refusals. Exported for direct testing. */
export function checkRaw(sql, dialect) {
  if (sql.trim() === "") {
    return { ok: false, reason: "empty query" };
  }
  if (sql.length > MAX_SQL_LENGTH) {
    return { ok: false, reason: `query exceeds ${MAX_SQL_LENGTH} characters` };
  }
  // Before the comment scan, purely so these get their specific reason rather
  // than the blanket comment ban.
  for (const { pattern, reason } of dialect.preScanDeny) {
    if (pattern.test(sql)) return { ok: false, reason };
  }
  const { hasComment, blanked } = scanSql(sql);
  if (hasComment) {
    return {
      ok: false,
      reason:
        "comments are not permitted in submitted SQL: the server treats them as token separators " +
        "(INTO/**/OUTFILE reaches the server as INTO OUTFILE) while the parser drops the clause",
    };
  }
  // Run the token rules against the literal-blanked copy: they describe syntax,
  // and matching inside string data would refuse `WHERE note = 'sleep(1)'`.
  for (const { pattern, reason } of dialect.tokenDeny) {
    if (pattern.test(blanked)) return { ok: false, reason };
  }
  return { ok: true };
}
/**
 * The full gate for one query: raw refusals, then parse, then AST rules.
 * A parse failure is a refusal — never a pass-through.
 */
export function checkSql(sql, ctx, policy, parse) {
  const raw = checkRaw(sql, ctx.dialect);
  if (!raw.ok) return raw;
  let parsed;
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
