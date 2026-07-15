/**
 * jardopi-mysql — read-only MySQL access for the agent (L2: one tool).
 *
 * dev/test are usable freely; prod is refused unless the human has unlocked one
 * connection, in-session, with a TTL. The tool can never unlock, widen, or
 * configure anything — every mutation lives behind `/mysql`, whose handlers run
 * in `AgentSession.prompt()` (the path for text a human submits) and are
 * therefore unreachable by the model.
 *
 * Read-only rests on five independent layers; see gate.ts and db.ts for the
 * details and for why none of them is redundant. The DB users are read-write and
 * a SELECT-only user is not obtainable, so these layers are the only boundary
 * that exists — permanently.
 */
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { audit } from "./audit.ts";
import type { Config, Connection } from "./config.ts";
import {
  ConfigError,
  getConnection,
  policyFor,
  readConfig,
  schemasFor,
  writeConfig,
} from "./config.ts";
import type { CredentialStore } from "./credentials.ts";
import { CredentialStoreUnavailableError, keyringStore } from "./credentials.ts";
import type { QueryOptions, Runner } from "./db.ts";
import { liveRunner } from "./db.ts";
import type { Env, GateContext, ParseFn, ParsedStatement, Policy } from "./gate.ts";
import { checkSql, envOf, hostLooksProd, isAllowed } from "./gate.ts";

/** Credential-store service name. Also the keyring "service" for every entry. */
const SERVICE = "jardopi-mysql";

/** How long a prod unlock lasts. Short on purpose. */
const UNLOCK_TTL_MS = 30 * 60 * 1000;

/** Injection points, so tests never open a socket or touch the real keyring. */
export type Deps = {
  readonly store?: CredentialStore | undefined;
  readonly runner?: Runner | undefined;
  readonly now?: (() => number) | undefined;
};

type ParserModule = {
  Parser: new () => {
    parse(sql: string, opt: { database: string }): { ast: unknown; tableList?: string[] };
  };
};

let cachedParse: ParseFn | undefined;

/**
 * Load node-sql-parser lazily (L7) and adapt it to the gate's plain-data shape.
 * The package is CommonJS, so the constructor may arrive under `default`.
 */
async function getParse(): Promise<ParseFn> {
  if (cachedParse !== undefined) return cachedParse;
  const mod = (await import("node-sql-parser")) as unknown as ParserModule & {
    default?: ParserModule;
  };
  const ParserCtor = mod.Parser ?? mod.default?.Parser;
  if (ParserCtor === undefined) throw new Error("node-sql-parser: Parser constructor not found");
  const parser = new ParserCtor();
  cachedParse = (sql: string): Omit<ParsedStatement, "blanked"> => {
    const result = parser.parse(sql, { database: "mysql" });
    const ast: unknown = result.ast;
    const statements: unknown[] = Array.isArray(ast) ? ast : [ast];
    const types = statements.map((s): string | null => {
      if (typeof s !== "object" || s === null || !("type" in s)) return null;
      const t = (s as { type: unknown }).type;
      return typeof t === "string" ? t : null;
    });
    let cteCount = 0;
    if (!Array.isArray(ast) && typeof ast === "object" && ast !== null && "with" in ast) {
      const withClause = (ast as { with: unknown }).with;
      if (Array.isArray(withClause)) cteCount = withClause.length;
    }
    return { types, tableList: result.tableList ?? [], cteCount };
  };
  return cachedParse;
}

/** Escape a MySQL identifier for safe interpolation into SHOW/DESCRIBE. */
export function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

/** A table name we are willing to interpolate. Anything else is refused. */
export function isPlainIdent(name: string): boolean {
  return /^[A-Za-z0-9_$]+$/.test(name);
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  details: unknown;
  isError?: boolean;
};

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

/** Session-scoped prod grants. In memory only: a persisted grant could outlive
 * the session and silently re-authorise a later one. */
class Grants {
  private readonly granted = new Map<string, number>();
  constructor(private readonly now: () => number) {}

  grant(conn: string): number {
    const expires = this.now() + UNLOCK_TTL_MS;
    this.granted.set(conn, expires);
    return expires;
  }

  has(conn: string): boolean {
    const expires = this.granted.get(conn);
    if (expires === undefined) return false;
    if (this.now() >= expires) {
      this.granted.delete(conn);
      return false;
    }
    return true;
  }

  remainingMs(conn: string): number {
    const expires = this.granted.get(conn);
    if (expires === undefined) return 0;
    return Math.max(0, expires - this.now());
  }

  clear(): void {
    this.granted.clear();
  }

  active(): string[] {
    return [...this.granted.keys()].filter((c) => this.has(c));
  }
}

/** Resolve a connection to (env, config entry), refusing anything unrecognised. */
function resolve(
  config: Config,
  name: string,
): { readonly env: Env; readonly conn: Connection } | { readonly error: string } {
  const env = envOf(name);
  if (env === undefined) {
    return {
      error: `'${name}' has no recognised environment prefix; connections must be named dev-*, test-* or prod-*`,
    };
  }
  const conn = getConnection(config, name);
  if (conn === undefined)
    return { error: `'${name}' is not configured (add it with /mysql add ${name})` };
  if (env !== "prod" && hostLooksProd(conn.host)) {
    return {
      error: `'${name}' is named ${env} but its host '${conn.host}' looks like production; refusing. Fix the config.`,
    };
  }
  return { env, conn };
}

export default function jardopiMysql(pi: ExtensionAPI, deps: Deps = {}): void {
  const store = deps.store ?? keyringStore();
  const runner = deps.runner ?? liveRunner;
  const now = deps.now ?? ((): number => Date.now());
  const grants = new Grants(now);

  /** Everything the query path needs, or a refusal. Shared by `query`/`schema`. */
  async function prepare(name: string): Promise<
    | {
        readonly env: Env;
        readonly conn: Connection;
        readonly policy: Policy;
        readonly password: string;
        readonly gate: GateContext;
      }
    | {
        readonly error: string;
      }
  > {
    let config: Config;
    try {
      config = readConfig();
    } catch (error) {
      if (error instanceof ConfigError)
        return { error: `${error.message} (refusing all connections)` };
      throw error;
    }
    const resolved = resolve(config, name);
    if ("error" in resolved) return { error: resolved.error };
    const { env, conn } = resolved;

    if (env === "prod" && !grants.has(name)) {
      return {
        error: `'${name}' is a production connection and is locked. A human must run: /mysql unlock ${name}`,
      };
    }

    let password: string | undefined;
    try {
      password = await store.get(SERVICE, name);
    } catch (error) {
      if (error instanceof CredentialStoreUnavailableError) return { error: error.message };
      throw error;
    }
    if (password === undefined) {
      return { error: `no stored password for '${name}' (set one with /mysql add ${name})` };
    }
    return {
      env,
      conn,
      policy: policyFor(config, name, env),
      password,
      gate: { env, schemas: schemasFor(conn) },
    };
  }

  /**
   * Run gated SQL.
   *
   * `policyOverride` exists for exactly one caller: `op:'schema'` on prod, which
   * has already checked its table against the allowlist by hand and then builds
   * the SQL itself from a validated identifier. Without it, the gate's
   * "DESCRIBE cannot be table-checked on prod" rule — which is correct for
   * agent-supplied SQL — would refuse our own already-checked query.
   *
   * It must NEVER be passed for SQL that originated from the model.
   */
  async function runGated(
    name: string,
    sql: string,
    op: string,
    options: QueryOptions,
    policyOverride?: Policy,
  ): Promise<ToolResult> {
    const prepared = await prepare(name);
    if ("error" in prepared) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: prepared.error });
      return fail(prepared.error);
    }
    const { conn, password, gate } = prepared;
    const policy = policyOverride ?? prepared.policy;

    const parse = await getParse();
    const verdict = checkSql(sql, gate, policy, parse);
    if (!verdict.ok) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: verdict.reason });
      return fail(`Refused: ${verdict.reason}`);
    }

    try {
      const result = await runner(conn, password, sql, options);
      audit({ conn: name, op, sql, verdict: "allow", rows: result.rows.length, ms: result.ms });
      const body = JSON.stringify(
        { fields: result.fields, rowCount: result.rows.length, rows: result.rows },
        null,
        2,
      );
      return ok(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      audit({ conn: name, op, sql, verdict: "error", reason: message });
      return fail(`Query failed: ${message}`);
    }
  }

  pi.registerTool({
    name: "mysql",
    label: "MySQL (read-only)",
    description:
      "Run read-only SQL against configured MySQL connections. Only SELECT/SHOW/DESCRIBE/EXPLAIN are permitted; " +
      "writes and DDL are refused. dev-* and test-* connections are available; prod-* connections are refused " +
      "unless a human has unlocked them. Use op:'connections' to see what is available.",
    parameters: Type.Object({
      op: Type.Union([Type.Literal("connections"), Type.Literal("schema"), Type.Literal("query")], {
        description:
          "connections: list available. schema: list tables or describe one. query: run read-only SQL.",
      }),
      conn: Type.Optional(Type.String({ description: "Connection name, e.g. 'dev-cdphp'." })),
      table: Type.Optional(
        Type.String({ description: "Table name for op:'schema'. Omit to list tables." }),
      ),
      sql: Type.Optional(Type.String({ description: "Read-only SQL for op:'query'." })),
      rowLimit: Type.Optional(
        Type.Integer({ description: "Max rows (default 1000, hard cap 10000)." }),
      ),
      timeoutMs: Type.Optional(
        Type.Integer({ description: "Query timeout ms (default 30000, hard cap 120000)." }),
      ),
    }),
    async execute(_toolCallId, params): Promise<ToolResult> {
      const { op, conn: name, table, sql, rowLimit, timeoutMs } = params;
      const options: QueryOptions = { rowLimit, timeoutMs };

      if (op === "connections") {
        let config: Config;
        try {
          config = readConfig();
        } catch (error) {
          return fail(error instanceof ConfigError ? error.message : String(error));
        }
        const rows = Object.entries(config.connections ?? {})
          .map(([n, c]) => ({ name: n, env: envOf(n), host: c.host, schema: c.schema }))
          .filter((r) => r.env !== undefined)
          // Prod is not advertised unless it is currently unlocked.
          .filter((r) => r.env !== "prod" || grants.has(r.name));
        if (rows.length === 0)
          return ok("No usable connections. A human can add one with /mysql add <dev-name>.");
        return ok(JSON.stringify(rows, null, 2));
      }

      if (name === undefined || name === "") return fail("'conn' is required");

      if (op === "schema") {
        if (table === undefined || table === "") {
          const prepared = await prepare(name);
          if ("error" in prepared) return fail(prepared.error);
          // On prod, listing every table would enumerate exactly the names the
          // allowlist exists to keep out of reach. Report what may be touched
          // instead of what exists.
          if (prepared.policy.kind === "allowlist") {
            return ok(JSON.stringify({ allowlistedTables: prepared.policy.allow }, null, 2));
          }
          return runGated(name, "SHOW TABLES", "schema", options);
        }
        // The table is validated directly rather than parsed out of a DESCRIBE:
        // the parser reports no table for DESCRIBE, so there would be nothing to
        // check against the prod allowlist.
        if (!isPlainIdent(table)) return fail(`'${table}' is not a valid table name`);
        const prepared = await prepare(name);
        if ("error" in prepared) return fail(prepared.error);
        if (prepared.policy.kind === "allowlist" && !isAllowed(table, prepared.policy.allow)) {
          const reason = `table '${table}' is not in the prod allowlist`;
          audit({ conn: name, op: "schema", sql: `DESCRIBE ${table}`, verdict: "refuse", reason });
          return fail(`Refused: ${reason}`);
        }
        // The table is allowlisted and the identifier is validated, so this SQL
        // is ours rather than the model's — see runGated's policyOverride note.
        const checked: Policy = { kind: "open", deny: [] };
        return runGated(name, `DESCRIBE ${quoteIdent(table)}`, "schema", options, checked);
      }

      if (sql === undefined || sql === "") return fail("'sql' is required for op:'query'");
      return runGated(name, sql, "query", options);
    },
  });

  pi.registerCommand("mysql", {
    description:
      "Manage MySQL connections: add | list | remove | test | status | unlock | lock | tables",
    async handler(args: string, ctx: { ui: ExtensionUIContext }): Promise<void> {
      const parts = args
        .trim()
        .split(/\s+/)
        .filter((p) => p !== "");
      const sub = parts[0] ?? "status";
      const arg = parts[1];
      const ui = ctx.ui;

      const loadConfig = (): Config | undefined => {
        try {
          return readConfig();
        } catch (error) {
          ui.notify(error instanceof ConfigError ? error.message : String(error), "error");
          return undefined;
        }
      };

      switch (sub) {
        case "add": {
          if (arg === undefined)
            return ui.notify("Usage: /mysql add <dev-name|test-name|prod-name>", "error");
          const env = envOf(arg);
          if (env === undefined) {
            return ui.notify(`'${arg}' needs a dev-, test- or prod- prefix. Refusing.`, "error");
          }
          const config = loadConfig();
          if (config === undefined) return;
          const host = await ui.input(`Host for ${arg}`, "db.example.com");
          if (host === undefined || host === "") return ui.notify("Cancelled.", "info");
          const portRaw = await ui.input(`Port for ${arg}`, "3306");
          const port = Number.parseInt(
            portRaw === undefined || portRaw === "" ? "3306" : portRaw,
            10,
          );
          if (!Number.isInteger(port) || port < 1 || port > 65535)
            return ui.notify("Invalid port.", "error");
          const user = await ui.input(`User for ${arg}`, "readonly");
          if (user === undefined || user === "") return ui.notify("Cancelled.", "info");
          const schema = await ui.input(
            `Schema (database) for ${arg}`,
            arg.replace(/^(dev|test|prod)-/, ""),
          );
          if (schema === undefined || schema === "") return ui.notify("Cancelled.", "info");
          // Pi's input dialog has no masked mode, so this is typed in the clear.
          const password = await ui.input(`Password for ${arg} (typed visibly)`, "");
          if (password === undefined || password === "") return ui.notify("Cancelled.", "info");
          if (env !== "prod" && hostLooksProd(host)) {
            const proceed = await ui.confirm(
              "Host looks like production",
              `'${arg}' is a ${env} connection but '${host}' looks like a production host. Queries to it will be refused. Save anyway?`,
            );
            if (!proceed) return ui.notify("Cancelled.", "info");
          }
          try {
            await store.set(SERVICE, arg, password);
          } catch (error) {
            return ui.notify(error instanceof Error ? error.message : String(error), "error");
          }
          const connections = { ...config.connections, [arg]: { host, port, user, schema } };
          writeConfig({ ...config, connections });
          return ui.notify(
            `Saved '${arg}'. Password stored in the credential store; test it with /mysql test ${arg}`,
            "info",
          );
        }

        case "list": {
          const config = loadConfig();
          if (config === undefined) return;
          const names = Object.keys(config.connections ?? {});
          if (names.length === 0)
            return ui.notify(
              "No connections configured. Add one with /mysql add dev-<org>",
              "info",
            );
          const lines: string[] = [];
          for (const n of names) {
            const c = config.connections?.[n];
            if (c === undefined) continue;
            let hasPassword = false;
            try {
              hasPassword = (await store.get(SERVICE, n)) !== undefined;
            } catch {
              hasPassword = false;
            }
            const env = envOf(n) ?? "UNPREFIXED (refused)";
            lines.push(
              `${n}  [${env}]  ${c.user}@${c.host}:${c.port}/${c.schema}  ${hasPassword ? "✓ password" : "✗ no password"}`,
            );
          }
          return ui.notify(lines.join("\n"), "info");
        }

        case "remove": {
          if (arg === undefined) return ui.notify("Usage: /mysql remove <name>", "error");
          const config = loadConfig();
          if (config === undefined) return;
          if (getConnection(config, arg) === undefined)
            return ui.notify(`'${arg}' is not configured.`, "error");
          const sure = await ui.confirm(
            "Remove connection",
            `Delete '${arg}' and its stored password?`,
          );
          if (!sure) return ui.notify("Cancelled.", "info");
          const connections = { ...config.connections };
          delete connections[arg];
          writeConfig({ ...config, connections });
          try {
            await store.delete(SERVICE, arg);
          } catch (error) {
            return ui.notify(
              `Config updated, but the credential could not be removed: ${String(error)}`,
              "warning",
            );
          }
          return ui.notify(`Removed '${arg}'.`, "info");
        }

        case "test": {
          if (arg === undefined) return ui.notify("Usage: /mysql test <name>", "error");
          const prepared = await prepare(arg);
          if ("error" in prepared) return ui.notify(prepared.error, "error");
          try {
            await runner(prepared.conn, prepared.password, "SELECT 1", {});
            return ui.notify(`'${arg}' OK.`, "info");
          } catch (error) {
            return ui.notify(
              `'${arg}' failed: ${error instanceof Error ? error.message : String(error)}`,
              "error",
            );
          }
        }

        case "unlock": {
          if (arg === undefined) return ui.notify("Usage: /mysql unlock <prod-name>", "error");
          if (envOf(arg) !== "prod")
            return ui.notify(`'${arg}' is not a prod connection; nothing to unlock.`, "info");
          const config = loadConfig();
          if (config === undefined) return;
          if (getConnection(config, arg) === undefined)
            return ui.notify(`'${arg}' is not configured.`, "error");
          const allow = policyFor(config, arg, "prod");
          const count = allow.kind === "allowlist" ? allow.allow.length : 0;
          if (count === 0) {
            return ui.notify(
              `'${arg}' has no allowlisted tables, so every query would be refused. Run /mysql tables ${arg} --scaffold first.`,
              "error",
            );
          }
          const sure = await ui.confirm(
            "Unlock production?",
            `Grant the agent read-only access to '${arg}' for 30 minutes.\n` +
              `${count} allowlisted table(s). This data may include PII/PHI, and rows the agent reads are sent to the model.\n` +
              `Continue?`,
          );
          if (!sure) return ui.notify("Cancelled — prod stays locked.", "info");
          grants.grant(arg);
          return ui.notify(
            `'${arg}' unlocked for 30 minutes. /mysql lock revokes it now.`,
            "warning",
          );
        }

        case "lock": {
          grants.clear();
          return ui.notify("All prod grants revoked.", "info");
        }

        case "tables": {
          if (arg === undefined)
            return ui.notify("Usage: /mysql tables <prod-name> [--scaffold]", "error");
          const config = loadConfig();
          if (config === undefined) return;
          const prepared = await prepare(arg);
          if ("error" in prepared) return ui.notify(prepared.error, "error");
          let names: string[];
          try {
            const result = await runner(prepared.conn, prepared.password, "SHOW TABLES", {});
            names = result.rows
              .map((r) => (typeof r === "object" && r !== null ? Object.values(r)[0] : undefined))
              .filter((v): v is string => typeof v === "string");
          } catch (error) {
            return ui.notify(
              `Could not list tables: ${error instanceof Error ? error.message : String(error)}`,
              "error",
            );
          }
          if (parts.includes("--scaffold")) {
            // Everything starts blocked: forgetting to edit this means less
            // access, never more.
            const next: Config = { ...config, prod: { ...config.prod, tables: [] } };
            writeConfig(next);
            return ui.notify(
              `Wrote an empty prod.tables allowlist to the config.\n` +
                `${names.length} table(s) exist on '${arg}'; all are currently BLOCKED.\n` +
                `Opt tables in by editing prod.tables:\n${names.map((n) => `  "${n}",`).join("\n")}`,
              "info",
            );
          }
          const policy = policyFor(config, arg, "prod");
          const allow = policy.kind === "allowlist" ? policy.allow : [];
          const lines = names.map(
            (n) => `${isAllowed(n, allow) ? "✓ allowed" : "✗ blocked"}  ${n}`,
          );
          return ui.notify(lines.join("\n"), "info");
        }

        case "status":
        default: {
          const config = loadConfig();
          if (config === undefined) return;
          const names = Object.keys(config.connections ?? {});
          const active = grants.active();
          const lines = [
            `connections: ${names.length}`,
            `usable now:  ${
              names.filter((n) => {
                const e = envOf(n);
                return e === "dev" || e === "test" || (e === "prod" && grants.has(n));
              }).length
            }`,
            active.length === 0
              ? "prod unlocks: none"
              : `prod unlocks: ${active.map((c) => `${c} (${Math.round(grants.remainingMs(c) / 60000)}m left)`).join(", ")}`,
          ];
          return ui.notify(lines.join("\n"), "info");
        }
      }
    },
  });
}
