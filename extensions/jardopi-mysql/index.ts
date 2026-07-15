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
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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

/**
 * Menu labels. Exported because the tests select by the exact string the user
 * sees — a test that clicks a label the UI does not render is a test of nothing.
 */
export const ADD = "+ Add connection";
export const PROD_TABLES = "Prod table allowlist";
export const LOCK_ALL = "Lock all prod";
export const DONE = "✓ Done";
export const TEST = "Test connection";
export const TABLES = "List tables";
export const SET_PASSWORD = "Set password";
export const UNLOCK = "Unlock prod for 30 min";
export const LOCK_ONE = "Lock now";
export const REMOVE = "✖ Remove connection";
export const BACK = "← Back";
export const ADD_TABLE = "+ Allow a table";
export const CANCEL = "✖ Cancel";
export const ENV_DEV = "dev — agent reads freely";
export const ENV_TEST = "test — agent reads freely";
export const ENV_PROD = "prod — locked; allowlisted tables only";

/** What the `/mysql` handler needs from ctx. Mirrors jardopi-permissions. */
interface CommandCtx {
  cwd: string;
  hasUI: boolean;
  ui: {
    select: (title: string, options: string[]) => Promise<string | undefined>;
    input: (title: string, placeholder?: string) => Promise<string | undefined>;
    confirm: (title: string, message: string) => Promise<boolean>;
    notify: (message: string, level?: "info" | "warning" | "error") => void;
  };
}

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
    return { error: `'${name}' is not configured. A human can add it from /mysql.` };
  if (env !== "prod" && hostLooksProd(conn.host)) {
    return {
      error: `'${name}' is named ${env} but its host '${conn.host}' looks like production; refusing. Fix the config.`,
    };
  }
  return { env, conn };
}

/** Read config, or notify and return undefined. Invalid config disables everything. */
function loadConfig(c: CommandCtx): Config | undefined {
  try {
    return readConfig();
  } catch (error) {
    c.ui.notify(error instanceof ConfigError ? error.message : String(error), "error");
    return undefined;
  }
}

/** Read-only listing for contexts with no interactive UI. */
function notifyStatus(c: CommandCtx): void {
  let config: Config;
  try {
    config = readConfig();
  } catch (error) {
    c.ui.notify(error instanceof ConfigError ? error.message : String(error), "error");
    return;
  }
  const names = Object.keys(config.connections ?? {});
  if (names.length === 0) {
    c.ui.notify(
      "No MySQL connections configured. Run /mysql with an interactive session to add one.",
      "info",
    );
    return;
  }
  const lines = names.map((n) => {
    const conn = config.connections?.[n];
    return conn === undefined
      ? n
      : `${n}  [${envOf(n) ?? "UNPREFIXED"}]  ${conn.user}@${conn.host}/${conn.schema}`;
  });
  c.ui.notify(`MySQL connections:\n${lines.join("\n")}`, "info");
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
        error:
          `'${name}' is a production connection and is locked. ` +
          `A human must unlock it from /mysql (select the connection → "${UNLOCK}").`,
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
      return {
        error: `no stored password for '${name}'. A human can set one from /mysql (select it → "${SET_PASSWORD}").`,
      };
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
        if (rows.length === 0) return ok("No usable connections. A human can add one from /mysql.");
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
    description: "Manage MySQL connections — add, test, inspect, unlock prod",
    async handler(_args: string, ctx): Promise<void> {
      const c = ctx as unknown as CommandCtx;
      // No interactive UI (ssh, headless, RPC): show state, change nothing.
      // Every mutation below needs a human at a dialog, which is the whole point.
      if (!c.hasUI) {
        notifyStatus(c);
        return;
      }
      await mainMenu(c);
    },
  });

  // --- picker ---------------------------------------------------------------
  //
  // One command, nested menus, native dialogs — the /permissions convention
  // (ctx.ui.select/input rather than a SelectList overlay; see T-089 in
  // docs/extensions-map.md for why that family is deliberately separate).

  /** Is a password stored for this connection? Never throws — a broken store
   * shows as "no password" here and is diagnosed properly on use. */
  async function hasPassword(name: string): Promise<boolean> {
    try {
      return (await store.get(SERVICE, name)) !== undefined;
    } catch {
      return false;
    }
  }

  /** One connection's menu row: name, env, and what is stopping it working. */
  async function connectionLabel(name: string, conn: Connection): Promise<string> {
    const env = envOf(name);
    let state: string;
    if (!(await hasPassword(name))) state = "no password";
    else if (env === "prod") {
      state = grants.has(name)
        ? `unlocked ${Math.round(grants.remainingMs(name) / 60000)}m left`
        : "locked";
    } else state = "ready";
    return `${name}  [${env ?? "UNPREFIXED — refused"}]  ${conn.user}@${conn.host}/${conn.schema}  ${state}`;
  }

  /** Top-level menu: every connection, then the actions that are actually available. */
  async function mainMenu(c: CommandCtx): Promise<void> {
    for (;;) {
      const config = loadConfig(c);
      if (config === undefined) return;
      const entries = Object.entries(config.connections ?? {});
      const rows: string[] = [];
      for (const [name, conn] of entries)
        rows.push(`${rows.length + 1}. ${await connectionLabel(name, conn)}`);

      const unlocked = grants.active();
      const options = [
        ...rows,
        ADD,
        ...(entries.some(([n]) => envOf(n) === "prod") ? [PROD_TABLES] : []),
        ...(unlocked.length > 0 ? [LOCK_ALL] : []),
        DONE,
      ];
      const title =
        entries.length === 0
          ? "MySQL — no connections yet"
          : `MySQL — ${entries.length} connection(s)${unlocked.length > 0 ? ` · ${unlocked.length} prod unlocked` : ""}`;

      const choice = await c.ui.select(title, options);
      if (choice === undefined || choice === DONE) return;
      if (choice === ADD) {
        await addFlow(c, config);
        continue;
      }
      if (choice === LOCK_ALL) {
        grants.clear();
        c.ui.notify("All prod grants revoked.", "info");
        continue;
      }
      if (choice === PROD_TABLES) {
        await prodTablesFlow(c, config);
        continue;
      }
      const index = /^(\d+)\. /.exec(choice)?.[1];
      const entry = index === undefined ? undefined : entries[Number(index) - 1];
      if (entry !== undefined) await connectionMenu(c, entry[0]);
    }
  }

  /** One connection: the actions that make sense for its env and current state. */
  async function connectionMenu(c: CommandCtx, name: string): Promise<void> {
    for (;;) {
      const config = loadConfig(c);
      if (config === undefined) return;
      const conn = getConnection(config, name);
      if (conn === undefined) return; // removed under us
      const env = envOf(name);

      const options = [
        TEST,
        TABLES,
        SET_PASSWORD,
        ...(env === "prod" ? (grants.has(name) ? [LOCK_ONE] : [UNLOCK]) : []),
        REMOVE,
        BACK,
      ];
      const choice = await c.ui.select(
        `${name} — ${conn.user}@${conn.host}:${conn.port}/${conn.schema}`,
        options,
      );
      if (choice === undefined || choice === BACK) return;

      switch (choice) {
        case TEST: {
          await testFlow(c, name);
          break;
        }
        case TABLES: {
          await tablesFlow(c, name);
          break;
        }
        case SET_PASSWORD: {
          const password = await c.ui.input(`Password for ${name} (typed visibly)`, "");
          if (password === undefined || password === "") {
            c.ui.notify("Cancelled.", "info");
            break;
          }
          try {
            await store.set(SERVICE, name, password);
            c.ui.notify(`Password stored for ${name}.`, "info");
          } catch (error) {
            c.ui.notify(error instanceof Error ? error.message : String(error), "error");
          }
          break;
        }
        case UNLOCK: {
          await unlockFlow(c, config, name);
          break;
        }
        case LOCK_ONE: {
          grants.clear();
          c.ui.notify(`'${name}' locked.`, "info");
          break;
        }
        case REMOVE: {
          const sure = await c.ui.confirm(
            "Remove connection",
            `Delete '${name}' and its stored password?`,
          );
          if (!sure) {
            c.ui.notify("Cancelled.", "info");
            break;
          }
          const connections = { ...config.connections };
          delete connections[name];
          writeConfig({ ...config, connections });
          try {
            await store.delete(SERVICE, name);
          } catch {
            c.ui.notify(
              `Removed '${name}' from config, but its stored password could not be deleted.`,
              "warning",
            );
            return;
          }
          c.ui.notify(`Removed '${name}'.`, "info");
          return;
        }
        default:
          return;
      }
    }
  }

  /**
   * Add wizard. Asks for the environment FIRST and composes the name as
   * `<env>-<org>`, so the mandatory prefix is structural rather than something
   * you can typo into a permanent refusal.
   */
  async function addFlow(c: CommandCtx, config: Config): Promise<void> {
    const envChoice = await c.ui.select("Add connection — environment?", [
      ENV_DEV,
      ENV_TEST,
      ENV_PROD,
      CANCEL,
    ]);
    if (envChoice === undefined || envChoice === CANCEL) return;
    const env: Env = envChoice === ENV_DEV ? "dev" : envChoice === ENV_TEST ? "test" : "prod";

    const org = await c.ui.input(`Organisation (name becomes "${env}-<org>")`, "cdphp");
    if (org === undefined || org.trim() === "") return c.ui.notify("Cancelled.", "info");
    const name = `${env}-${org.trim()}`;
    if (getConnection(config, name) !== undefined) {
      return c.ui.notify(`'${name}' already exists. Remove it first to re-add.`, "error");
    }

    const host = await c.ui.input(`Host for ${name}`, "db.example.com");
    if (host === undefined || host.trim() === "") return c.ui.notify("Cancelled.", "info");

    const portRaw = await c.ui.input(`Port for ${name}`, "3306");
    const port = Number.parseInt(
      portRaw === undefined || portRaw.trim() === "" ? "3306" : portRaw,
      10,
    );
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return c.ui.notify("Invalid port.", "error");

    const user = await c.ui.input(`User for ${name}`, "readonly");
    if (user === undefined || user.trim() === "") return c.ui.notify("Cancelled.", "info");

    const schema = await c.ui.input(`Schema (database) for ${name}`, org.trim());
    if (schema === undefined || schema.trim() === "") return c.ui.notify("Cancelled.", "info");

    // Pi's input dialog has no masked mode, so this is typed in the clear.
    const password = await c.ui.input(`Password for ${name} (typed visibly)`, "");
    if (password === undefined || password === "") return c.ui.notify("Cancelled.", "info");

    // A dev/test connection pointing at a prod host would be refused at query
    // time; say so now rather than after it is saved.
    if (env !== "prod" && hostLooksProd(host)) {
      const proceed = await c.ui.confirm(
        "Host looks like production",
        `'${name}' is a ${env} connection but '${host}' looks like a production host.\n` +
          `Queries to it will be REFUSED. Save anyway?`,
      );
      if (!proceed) return c.ui.notify("Cancelled.", "info");
    }

    const confirmed = await c.ui.confirm(
      "Save connection?",
      `${name}\n  ${user}@${host}:${port}/${schema.trim()}\n\n` +
        (env === "prod"
          ? "Production: stays locked until you unlock it, and only allowlisted tables are readable."
          : "dev/test: the agent may read this freely."),
    );
    if (!confirmed) return c.ui.notify("Cancelled — nothing saved.", "info");

    try {
      await store.set(SERVICE, name, password);
    } catch (error) {
      return c.ui.notify(error instanceof Error ? error.message : String(error), "error");
    }
    writeConfig({
      ...config,
      connections: {
        ...config.connections,
        [name]: { host: host.trim(), port, user: user.trim(), schema: schema.trim() },
      },
    });
    c.ui.notify(`Saved '${name}'. Password stored in the credential store.`, "info");

    if (await c.ui.confirm("Test it now?", `Connect to ${name} and run SELECT 1?`))
      await testFlow(c, name);
  }

  /** Connect and run SELECT 1, reporting failures in the caller's own terms. */
  async function testFlow(c: CommandCtx, name: string): Promise<void> {
    const prepared = await prepare(name);
    if ("error" in prepared) return c.ui.notify(prepared.error, "error");
    try {
      await runner(prepared.conn, prepared.password, "SELECT 1", {});
      c.ui.notify(`'${name}' OK.`, "info");
    } catch (error) {
      c.ui.notify(
        `'${name}' failed: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  /** List the connection's tables, marking which the agent may actually read. */
  async function tablesFlow(c: CommandCtx, name: string): Promise<void> {
    const prepared = await prepare(name);
    if ("error" in prepared) return c.ui.notify(prepared.error, "error");
    let names: string[];
    try {
      const result = await runner(prepared.conn, prepared.password, "SHOW TABLES", {});
      names = result.rows
        .map((r) => (typeof r === "object" && r !== null ? Object.values(r)[0] : undefined))
        .filter((v): v is string => typeof v === "string");
    } catch (error) {
      return c.ui.notify(
        `Could not list tables: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
    if (names.length === 0) return c.ui.notify(`'${name}' has no tables.`, "info");
    const policy = prepared.policy;
    if (policy.kind === "open") {
      return c.ui.notify(
        `${name} — ${names.length} table(s), all readable:\n${names.join("\n")}`,
        "info",
      );
    }
    const lines = names.map(
      (t) => `${isAllowed(t, policy.allow) ? "✓ allowed" : "✗ blocked"}  ${t}`,
    );
    c.ui.notify(`${name} — allowlist status:\n${lines.join("\n")}`, "info");
  }

  /**
   * Prod unlock. The confirm is the second gate: the model cannot answer a UI
   * dialog, and it cannot reach this command at all (handlers run in
   * AgentSession.prompt(), the human-input path).
   */
  async function unlockFlow(c: CommandCtx, config: Config, name: string): Promise<void> {
    const policy = policyFor(config, name, "prod");
    const count = policy.kind === "allowlist" ? policy.allow.length : 0;
    if (count === 0) {
      return c.ui.notify(
        `'${name}' has no allowlisted tables, so every query would be refused.\n` +
          `Add tables via "${PROD_TABLES}" on the main menu first.`,
        "error",
      );
    }
    const sure = await c.ui.confirm(
      "Unlock production?",
      `Grant the agent read-only access to '${name}' for 30 minutes.\n` +
        `${count} allowlisted table(s). This data may include PII/PHI, and rows the agent reads are sent to the model.\n` +
        `Continue?`,
    );
    if (!sure) return c.ui.notify("Cancelled — prod stays locked.", "info");
    grants.grant(name);
    c.ui.notify(`'${name}' unlocked for 30 minutes.`, "warning");
  }

  /** Curate the shared prod table allowlist. Everything starts blocked. */
  async function prodTablesFlow(c: CommandCtx, config: Config): Promise<void> {
    for (;;) {
      const current = config.prod?.tables ?? [];
      const options = [
        ...current.map((t, i) => `${i + 1}. ${t}`),
        ADD_TABLE,
        ...(current.length > 0 ? [] : []),
        BACK,
      ];
      const choice = await c.ui.select(
        current.length === 0
          ? "Prod allowlist — EMPTY (every prod query is refused)"
          : `Prod allowlist — ${current.length} table(s), shared by every prod-* connection`,
        options,
      );
      if (choice === undefined || choice === BACK) return;
      if (choice === ADD_TABLE) {
        const table = await c.ui.input("Table to allow (globs like ref_* are fine)", "orders");
        if (table === undefined || table.trim() === "") continue;
        const next = { ...config, prod: { ...config.prod, tables: [...current, table.trim()] } };
        writeConfig(next);
        config = next;
        continue;
      }
      const index = /^(\d+)\. /.exec(choice)?.[1];
      if (index === undefined) continue;
      const table = current[Number(index) - 1];
      if (table === undefined) continue;
      if (
        await c.ui.confirm("Remove from allowlist?", `Block '${table}' on every prod connection?`)
      ) {
        const next = {
          ...config,
          prod: { ...config.prod, tables: current.filter((t) => t !== table) },
        };
        writeConfig(next);
        config = next;
      }
    }
  }
}
